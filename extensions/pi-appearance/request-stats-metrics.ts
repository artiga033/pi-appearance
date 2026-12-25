export const REQUEST_STATS_ENTRY_TYPE = "pi-appearance:request-stats";

export type RequestStatsKind = "request" | "compact";

export type RequestOutcome = "completed" | "length" | "aborted" | "error";

export interface RequestTokens {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

export interface RequestStatsData {
	v: 1;
	kind?: RequestStatsKind;
	fromExtension?: boolean;
	provider?: string;
	model?: string;
	outcome: RequestOutcome;
	httpStatus?: number;
	httpAttempts: number;
	httpFailures: number;
	durationMs: number;
	ttftMs: number | null;
	tps: number | null;
	stallMs: number;
	stallCount: number;
	tokens: RequestTokens;
	cost: number | null;
	timestamp: number;
}

export interface ModelRef {
	provider: string;
	model: string;
}

export interface AssistantUsageLike {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cost?: { total?: number };
}

export interface AssistantMessageLike {
	role?: string;
	provider?: string;
	model?: string;
	stopReason?: string;
	errorMessage?: string;
	usage?: AssistantUsageLike;
}

export const STALL_THRESHOLD_MS = 500;
export const MIN_STREAM_UPDATES = 6;
export const MIN_INTER_CHUNK_MS = 1;
export const MIN_GENERATION_MS = 200;
export const STALL_DOMINANCE_RATIO = 0.85;
export const MAX_PLAUSIBLE_TPS = 10_000;

const TOKEN_DELTA_TYPES = new Set(["text_delta", "thinking_delta", "toolcall_delta"]);

export function isTokenDeltaEventType(eventType: string | undefined): boolean {
	return eventType === undefined || TOKEN_DELTA_TYPES.has(eventType);
}

export function formatModelKey(provider?: string, model?: string): string | undefined {
	if (!provider && !model) return undefined;
	if (!provider) return model;
	if (!model) return provider;
	return `${provider}/${model}`;
}

export function extractErrorHttpStatus(errorMessage?: string): number | undefined {
	if (!errorMessage) return undefined;
	const match = /^\s*([45]\d{2})(?:\b|:)/.exec(errorMessage);
	return match ? Number(match[1]) : undefined;
}

export function mapStopReasonToOutcome(stopReason?: string): RequestOutcome {
	switch (stopReason) {
		case "length":
			return "length";
		case "aborted":
			return "aborted";
		case "error":
			return "error";
		default:
			return "completed";
	}
}

export interface TpsInput {
	outputTokens: number;
	streamUpdateCount: number;
	streamMs: number | null;
	generationMs: number;
	stallMs: number;
}

/**
 * Compute generation speed (tokens/sec), excluding TTFT and inference stalls.
 * Returns null when the timing window is too short, bursty, or implausible.
 */
export function computeTps(input: TpsInput): number | null {
	const { outputTokens, streamUpdateCount, streamMs, generationMs, stallMs } = input;
	if (!Number.isFinite(outputTokens) || outputTokens <= 0) return null;

	let tps: number | null = null;
	const intervals = streamUpdateCount - 1;
	const avgInterChunkGap = streamMs !== null && intervals > 0 ? streamMs / intervals : 0;

	if (
		streamMs !== null
		&& streamUpdateCount >= MIN_STREAM_UPDATES
		&& avgInterChunkGap >= MIN_INTER_CHUNK_MS
		&& stallMs < streamMs
		&& streamMs - stallMs >= MIN_GENERATION_MS
		&& stallMs < streamMs - stallMs
	) {
		const effectiveStreamMs = streamMs - stallMs;
		tps = Math.round((outputTokens / (effectiveStreamMs / 1000)) * 10) / 10;
	} else if (streamUpdateCount >= 3 && generationMs >= MIN_GENERATION_MS) {
		let effectiveGenMs = generationMs - stallMs;
		const stallsDominate = effectiveGenMs < MIN_GENERATION_MS || stallMs > generationMs * STALL_DOMINANCE_RATIO;
		if (stallsDominate) {
			effectiveGenMs = Math.max(generationMs - stallMs / 2, MIN_GENERATION_MS);
		} else {
			effectiveGenMs = Math.max(effectiveGenMs, MIN_GENERATION_MS);
		}
		tps = Math.round((outputTokens / (effectiveGenMs / 1000)) * 10) / 10;
	}

	if (tps === null || !Number.isFinite(tps) || tps <= 0 || tps > MAX_PLAUSIBLE_TPS) {
		return null;
	}
	return tps;
}

export function computeCacheHitPercent(tokens: RequestTokens): number | null {
	if (tokens.cacheRead <= 0) return null;
	const promptTotal = tokens.input + tokens.cacheRead + tokens.cacheWrite;
	if (promptTotal <= 0) return null;
	const pct = (tokens.cacheRead / promptTotal) * 100;
	return Number.isFinite(pct) && pct > 0 ? pct : null;
}

function nonNegativeNumber(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export class RequestAccumulator {
	readonly startMs: number;
	sawProviderRequest: boolean;
	sawAssistantStart = false;
	provider?: string;
	model?: string;
	httpAttempts = 0;
	httpFailures = 0;
	lastErrorStatus?: number;

	private assistantStartMs: number | null = null;
	private firstTokenMs: number | null = null;
	private firstStreamUpdateMs: number | null = null;
	private lastStreamUpdateMs: number | null = null;
	private lastUpdateMs: number | null = null;
	private streamUpdateCount = 0;
	private stallMs = 0;
	private stallCount = 0;
	private inStall = false;

	constructor(startMs: number, options?: { sawProviderRequest?: boolean; fallbackModel?: ModelRef }) {
		this.startMs = startMs;
		this.sawProviderRequest = options?.sawProviderRequest ?? false;
		if (options?.fallbackModel) {
			this.provider = options.fallbackModel.provider;
			this.model = options.fallbackModel.model;
		}
	}

	hasProviderActivity(): boolean {
		return this.sawProviderRequest || this.httpAttempts > 0 || this.sawAssistantStart;
	}

	recordModel(provider?: string, model?: string): void {
		if (provider) this.provider = provider;
		if (model) this.model = model;
	}

	recordHttpResponse(status: number): void {
		this.httpAttempts++;
		if (status >= 400 || status < 200) {
			this.httpFailures++;
			this.lastErrorStatus = status;
		}
	}

	recordAssistantStart(now: number, provider?: string, model?: string): void {
		this.sawAssistantStart = true;
		if (this.assistantStartMs === null) {
			this.assistantStartMs = now;
		}
		this.lastUpdateMs = now;
		this.inStall = false;
		this.recordModel(provider, model);
	}

	recordStreamUpdate(now: number, eventType?: string): void {
		if (!isTokenDeltaEventType(eventType)) return;

		if (this.firstTokenMs === null) {
			this.firstTokenMs = now;
			this.firstStreamUpdateMs = now;
			this.lastStreamUpdateMs = now;
			this.lastUpdateMs = now;
			this.streamUpdateCount = 1;
			this.inStall = false;
			return;
		}

		const gap = this.lastUpdateMs !== null ? now - this.lastUpdateMs : 0;
		if (gap >= STALL_THRESHOLD_MS) {
			if (!this.inStall) {
				this.stallCount++;
			}
			this.inStall = true;
			this.stallMs += gap;
		} else {
			this.inStall = false;
		}

		this.streamUpdateCount++;
		this.lastStreamUpdateMs = now;
		this.lastUpdateMs = now;
	}

	finalize(
		now: number,
		options?: {
			message?: AssistantMessageLike;
			outcome?: RequestOutcome;
			timestamp?: number;
		},
	): RequestStatsData {
		const message = options?.message;
		const provider = message?.provider || this.provider;
		const model = message?.model || this.model;
		const outcome = options?.outcome ?? (message ? mapStopReasonToOutcome(message.stopReason) : "error");

		const tokens: RequestTokens = {
			input: nonNegativeNumber(message?.usage?.input),
			output: nonNegativeNumber(message?.usage?.output),
			cacheRead: nonNegativeNumber(message?.usage?.cacheRead),
			cacheWrite: nonNegativeNumber(message?.usage?.cacheWrite),
		};

		const rawCost = message?.usage?.cost?.total;
		const cost = typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost > 0 ? rawCost : null;

		const durationMs = Math.max(0, Math.round(now - this.startMs));
		const ttftMs = this.firstTokenMs !== null ? Math.max(0, Math.round(this.firstTokenMs - this.startMs)) : null;
		const streamMs =
			this.firstStreamUpdateMs !== null && this.lastStreamUpdateMs !== null
				? Math.max(0, this.lastStreamUpdateMs - this.firstStreamUpdateMs)
				: null;
		const generationMs = this.assistantStartMs !== null ? Math.max(0, now - this.assistantStartMs) : 0;

		const tps =
			this.firstTokenMs !== null
				? computeTps({
					outputTokens: tokens.output,
					streamUpdateCount: this.streamUpdateCount,
					streamMs,
					generationMs,
					stallMs: this.stallMs,
				})
				: null;

		const httpStatus =
			outcome === "error"
				? this.lastErrorStatus ?? extractErrorHttpStatus(message?.errorMessage)
				: undefined;

		return {
			v: 1,
			...(provider ? { provider } : {}),
			...(model ? { model } : {}),
			outcome,
			...(httpStatus !== undefined ? { httpStatus } : {}),
			httpAttempts: this.httpAttempts,
			httpFailures: this.httpFailures,
			durationMs,
			ttftMs,
			tps,
			stallMs: Math.round(this.stallMs),
			stallCount: this.stallCount,
			tokens,
			cost,
			timestamp: options?.timestamp ?? Date.now(),
		};
	}
}

export interface CompactionStatsInput {
	durationMs: number;
	fromExtension: boolean;
	outcome: RequestOutcome;
	provider?: string;
	model?: string;
	usage?: AssistantUsageLike;
	errorMessage?: string;
	timestamp?: number;
}

export function buildCompactionStatsData(input: CompactionStatsInput): RequestStatsData {
	const tokens: RequestTokens = {
		input: nonNegativeNumber(input.usage?.input),
		output: nonNegativeNumber(input.usage?.output),
		cacheRead: nonNegativeNumber(input.usage?.cacheRead),
		cacheWrite: nonNegativeNumber(input.usage?.cacheWrite),
	};
	const rawCost = input.usage?.cost?.total;
	const cost = typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost > 0 ? rawCost : null;
	const cleanedError = input.errorMessage?.replace(/^\s*compaction failed:\s*/i, "");
	const httpStatus = input.outcome === "error" ? extractErrorHttpStatus(cleanedError) : undefined;

	return {
		v: 1,
		kind: "compact",
		fromExtension: input.fromExtension,
		...(input.provider ? { provider: input.provider } : {}),
		...(input.model ? { model: input.model } : {}),
		outcome: input.outcome,
		...(httpStatus !== undefined ? { httpStatus } : {}),
		httpAttempts: 0,
		httpFailures: 0,
		durationMs: Math.max(0, Math.round(input.durationMs)),
		ttftMs: null,
		tps: null,
		stallMs: 0,
		stallCount: 0,
		tokens,
		cost,
		timestamp: input.timestamp ?? Date.now(),
	};
}

export function isRequestStatsData(value: unknown): value is RequestStatsData {
	if (!value || typeof value !== "object") return false;
	const data = value as Record<string, unknown>;
	if (data.v !== 1) return false;
	if (data.kind !== undefined && data.kind !== "request" && data.kind !== "compact") {
		return false;
	}
	if (data.fromExtension !== undefined && typeof data.fromExtension !== "boolean") {
		return false;
	}
	if (data.outcome !== "completed" && data.outcome !== "length" && data.outcome !== "aborted" && data.outcome !== "error") {
		return false;
	}
	if (typeof data.durationMs !== "number" || !Number.isFinite(data.durationMs)) return false;
	if (typeof data.httpAttempts !== "number" || typeof data.httpFailures !== "number") return false;
	if (!data.tokens || typeof data.tokens !== "object") return false;
	return true;
}
