import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Color } from "@earendil-works/pi-tui";
import {
	type AssistantMessageLike,
	type AssistantUsageLike,
	buildCompactionStatsData,
	formatModelKey,
	isRequestStatsData,
	REQUEST_STATS_ENTRY_TYPE,
	RequestAccumulator,
	type RequestOutcome,
	type RequestStatsData,
} from "./request-stats-metrics.ts";
import { RequestStatsLineComponent, type StatsSlot } from "./request-stats-render.ts";

interface PendingCommit {
	request: RequestAccumulator;
	endMs: number;
	fallbackMessage: AssistantMessageLike;
}

function modelRefFromContext(ctx?: ExtensionContext): { provider: string; model: string } | undefined {
	const model = ctx?.model;
	if (!model?.provider || !model?.id) return undefined;
	return { provider: model.provider, model: model.id };
}

/**
 * Locate the just-persisted assistant message at the tail of the active branch so
 * later-loaded `message_end` transformers (e.g. billing overrides) are reflected.
 */
function findPersistedAssistantMessage(
	ctx: ExtensionContext | undefined,
	fallback: AssistantMessageLike,
): AssistantMessageLike {
	const branch = ctx?.sessionManager?.getBranch?.();
	if (!branch || branch.length === 0) return fallback;
	const expectedTs = (fallback as { timestamp?: unknown }).timestamp;

	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type === "custom" && entry.customType === REQUEST_STATS_ENTRY_TYPE) break;
		if (entry.type !== "message") continue;
		const msg = entry.message as AssistantMessageLike & { timestamp?: unknown };
		if (msg.role === "user") break;
		if (msg.role === "assistant") {
			if (typeof expectedTs === "number" && typeof msg.timestamp === "number" && msg.timestamp !== expectedTs) {
				break;
			}
			return msg;
		}
	}
	return fallback;
}

export function installRequestStats(pi: ExtensionAPI): void {
	let activeCtx: ExtensionContext | undefined;
	let selectedModelKey: string | undefined;
	let inModelPhase = false;
	let inCompaction = false;
	let compactStartMs: number | null = null;
	let turnStartMs: number | null = null;
	let activeRequest: RequestAccumulator | null = null;
	let pendingCommit: PendingCommit | null = null;
	let pendingCompactStats: RequestStatsData | null = null;
	let pendingCompactTimer: ReturnType<typeof setTimeout> | null = null;

	const paletteCache = new WeakMap<object, Map<StatsSlot, Color>>();
	const mountedComponents = new Set<WeakRef<RequestStatsLineComponent>>();

	const getSelectedModelKey = (): string | undefined => {
		const live = modelRefFromContext(activeCtx);
		return live ? formatModelKey(live.provider, live.model) : selectedModelKey;
	};

	const invalidateMounted = (): void => {
		for (const ref of mountedComponents) {
			const component = ref.deref();
			if (component) {
				component.invalidate();
			} else {
				mountedComponents.delete(ref);
			}
		}
	};

	const updateSelectedModel = (provider?: string, model?: string): void => {
		const next = formatModelKey(provider, model);
		if (next !== selectedModelKey) {
			selectedModelKey = next;
			invalidateMounted();
		}
	};

	const commitPending = (ctx?: ExtensionContext): void => {
		if (!pendingCommit) return;
		const { request, endMs, fallbackMessage } = pendingCommit;
		pendingCommit = null;
		const message = findPersistedAssistantMessage(ctx ?? activeCtx, fallbackMessage);
		const stats = request.finalize(endMs, { message });
		pi.appendEntry<RequestStatsData>(REQUEST_STATS_ENTRY_TYPE, stats);
	};

	const finalizeActiveWithoutMessage = (outcome: RequestOutcome): void => {
		if (!activeRequest) return;
		const request = activeRequest;
		activeRequest = null;
		if (!request.hasProviderActivity()) return;
		const stats = request.finalize(performance.now(), { outcome });
		pi.appendEntry<RequestStatsData>(REQUEST_STATS_ENTRY_TYPE, stats);
	};

	const clearPendingCompact = (): void => {
		if (pendingCompactTimer !== null) {
			clearTimeout(pendingCompactTimer);
			pendingCompactTimer = null;
		}
		pendingCompactStats = null;
	};

	const flushPendingCompact = (): void => {
		if (pendingCompactTimer !== null) {
			clearTimeout(pendingCompactTimer);
			pendingCompactTimer = null;
		}
		if (!pendingCompactStats) return;
		const stats = pendingCompactStats;
		pendingCompactStats = null;
		pi.appendEntry<RequestStatsData>(REQUEST_STATS_ENTRY_TYPE, stats);
	};

	const scheduleCompactionStats = (stats: RequestStatsData, ctx?: ExtensionContext): void => {
		flushPendingCompact();
		// In interactive TUI mode, `session_compact` fires before Pi appends the `[compaction]` block
		// to the live chat container; deferring by a macrotask ensures our row renders below it.
		if (ctx?.mode === "tui" || ctx?.hasUI) {
			pendingCompactStats = stats;
			pendingCompactTimer = setTimeout(flushPendingCompact, 0);
		} else {
			pi.appendEntry<RequestStatsData>(REQUEST_STATS_ENTRY_TYPE, stats);
		}
	};

	const resetTransientState = (): void => {
		clearPendingCompact();
		inModelPhase = false;
		inCompaction = false;
		compactStartMs = null;
		turnStartMs = null;
		activeRequest = null;
		pendingCommit = null;
	};

	const resolveOutputPad = (optionPad?: number): number => {
		if (typeof optionPad === "number" && Number.isFinite(optionPad)) return optionPad;
		const configured = (pi.getSettings?.() as { outputPad?: unknown } | undefined)?.outputPad;
		return typeof configured === "number" && Number.isFinite(configured) ? configured : 1;
	};

	pi.registerEntryRenderer<RequestStatsData>(REQUEST_STATS_ENTRY_TYPE, (entry, options, theme) => {
		const data = entry.data;
		if (!isRequestStatsData(data)) {
			return { render: () => [], invalidate: () => {} };
		}
		const getTheme = (): Theme => (activeCtx?.mode === "tui" ? activeCtx.ui.theme : theme);
		const component = new RequestStatsLineComponent(
			data,
			getTheme,
			getSelectedModelKey,
			resolveOutputPad(options?.outputPad),
			paletteCache,
		);
		mountedComponents.add(new WeakRef(component));
		return component;
	});

	pi.on("session_start", (_event, ctx) => {
		activeCtx = ctx;
		resetTransientState();
		updateSelectedModel(ctx.model?.provider, ctx.model?.id);
	});

	pi.on("session_tree", (_event, ctx) => {
		activeCtx = ctx;
		resetTransientState();
		updateSelectedModel(ctx.model?.provider, ctx.model?.id);
	});

	pi.on("model_select", (event, ctx) => {
		activeCtx = ctx;
		updateSelectedModel(event.model?.provider, event.model?.id);
	});

	pi.on("session_before_compact", (_event, ctx) => {
		activeCtx = ctx;
		flushPendingCompact();
		inCompaction = true;
		compactStartMs = performance.now();
	});

	pi.on("session_compact", (event, ctx) => {
		activeCtx = ctx;
		const startMs = compactStartMs;
		inCompaction = false;
		compactStartMs = null;

		const entry = event.compactionEntry as {
			fromHook?: boolean;
			usage?: AssistantUsageLike;
			provider?: string;
			model?: string;
		} | undefined;
		const modelRef = modelRefFromContext(ctx);
		const stats = buildCompactionStatsData({
			durationMs: startMs !== null ? performance.now() - startMs : 0,
			fromExtension: Boolean(event.fromExtension ?? entry?.fromHook),
			outcome: "completed",
			provider: entry?.provider ?? modelRef?.provider,
			model: entry?.model ?? modelRef?.model,
			usage: entry?.usage,
		});
		scheduleCompactionStats(stats, ctx);
	});

	pi.on("session_compact_failed", (event, ctx) => {
		activeCtx = ctx;
		const startMs = compactStartMs;
		inCompaction = false;
		compactStartMs = null;

		// Ignore pre-flight rejections (e.g. "Nothing to compact") where session_before_compact never ran.
		if (startMs === null) return;

		const modelRef = modelRefFromContext(ctx);
		const stats = buildCompactionStatsData({
			durationMs: performance.now() - startMs,
			fromExtension: Boolean(event.fromExtension),
			outcome: event.aborted ? "aborted" : "error",
			provider: modelRef?.provider,
			model: modelRef?.model,
			errorMessage: event.errorMessage,
		});
		pi.appendEntry<RequestStatsData>(REQUEST_STATS_ENTRY_TYPE, stats);
	});

	pi.on("agent_start", (_event, ctx) => {
		activeCtx = ctx;
		inCompaction = false;
		compactStartMs = null;
		updateSelectedModel(ctx.model?.provider, ctx.model?.id);
	});

	pi.on("turn_start", (_event, ctx) => {
		activeCtx = ctx;
		flushPendingCompact();
		commitPending();
		finalizeActiveWithoutMessage("error");
		inModelPhase = true;
		turnStartMs = performance.now();
	});

	pi.on("before_provider_request", (_event, ctx) => {
		activeCtx = ctx;
		if (!inModelPhase || inCompaction) return;
		flushPendingCompact();
		commitPending();
		if (activeRequest?.hasProviderActivity()) {
			finalizeActiveWithoutMessage("error");
		}
		activeRequest = new RequestAccumulator(performance.now(), {
			sawProviderRequest: true,
			fallbackModel: modelRefFromContext(ctx),
		});
	});

	pi.on("after_provider_response", (event, ctx) => {
		activeCtx = ctx;
		if (!inModelPhase || inCompaction) return;
		if (!activeRequest) {
			activeRequest = new RequestAccumulator(turnStartMs ?? performance.now(), {
				sawProviderRequest: true,
				fallbackModel: modelRefFromContext(ctx),
			});
		}
		if (typeof event.status === "number" && Number.isFinite(event.status)) {
			activeRequest.recordHttpResponse(event.status);
		}
	});

	pi.on("provider_stream_event", (event) => {
		if (!activeRequest) return;
		activeRequest.recordModel(event.provider, event.model);
	});

	pi.on("message_start", (event, ctx) => {
		activeCtx = ctx;
		const message = event.message as AssistantMessageLike | undefined;
		if (message?.role !== "assistant") return;
		const now = performance.now();
		if (!activeRequest) {
			activeRequest = new RequestAccumulator(turnStartMs ?? now, {
				fallbackModel: modelRefFromContext(ctx),
			});
		}
		activeRequest.recordAssistantStart(now, message.provider, message.model);
	});

	pi.on("message_update", (event) => {
		if (!activeRequest) return;
		const message = event.message as AssistantMessageLike | undefined;
		if (message?.role !== "assistant") return;
		const eventType = (event as { assistantMessageEvent?: { type?: string } }).assistantMessageEvent?.type;
		activeRequest.recordStreamUpdate(performance.now(), eventType);
	});

	pi.on("message_end", (event, ctx) => {
		activeCtx = ctx;
		const message = event.message as AssistantMessageLike | undefined;
		if (message?.role !== "assistant") return;
		const now = performance.now();
		const request =
			activeRequest
			?? new RequestAccumulator(turnStartMs ?? now, {
				fallbackModel: modelRefFromContext(ctx),
			});
		activeRequest = null;
		inModelPhase = false;
		pendingCommit = { request, endMs: now, fallbackMessage: message };
	});

	// For turns with tool calls, commit right after Pi persists the assistant message and before tool results.
	pi.on("tool_execution_start", (event, ctx) => {
		activeCtx = ctx;
		if ((event as { parentToolCallId?: string }).parentToolCallId !== undefined) return;
		inModelPhase = false;
		commitPending(ctx);
	});

	pi.on("turn_end", (event, ctx) => {
		activeCtx = ctx;
		commitPending(ctx);
		const outcome = (event as { outcome?: string }).outcome === "aborted" ? "aborted" : "error";
		finalizeActiveWithoutMessage(outcome);
		inModelPhase = false;
		turnStartMs = null;
	});

	pi.on("agent_end", (_event, ctx) => {
		activeCtx = ctx;
		commitPending(ctx);
		// Defer unfinalized activeRequest with no assistant message to agent_settled so we know if it was aborted.
		inModelPhase = false;
		turnStartMs = null;
	});

	pi.on("agent_settled", (event, ctx) => {
		activeCtx = ctx;
		commitPending(ctx);
		finalizeActiveWithoutMessage(event.aborted ? "aborted" : "error");
	});

	pi.on("session_shutdown", () => {
		flushPendingCompact();
		resetTransientState();
		activeCtx = undefined;
		mountedComponents.clear();
	});
}
