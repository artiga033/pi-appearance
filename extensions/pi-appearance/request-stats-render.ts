import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Color, type Component, colorToOklch, oklchColor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { computeCacheHitPercent, formatModelKey, type RequestStatsData } from "./request-stats-metrics.ts";

export type StatsSlot =
	| "model"
	| "tps"
	| "ttft"
	| "duration"
	| "stall"
	| "input"
	| "output"
	| "cacheRead"
	| "cacheWrite"
	| "cacheHit"
	| "cost"
	| "failures"
	| "kind";

export type StatsFieldRole = "status" | StatsSlot;

// Fixed global slot sequence: omitted fields keep their hue slots so each metric keeps one color across all rows.
// Append new slots at the end to preserve existing hues.
export const STATS_COLOR_SLOTS: readonly StatsSlot[] = [
	"model",
	"tps",
	"ttft",
	"duration",
	"stall",
	"input",
	"output",
	"cacheRead",
	"cacheWrite",
	"cacheHit",
	"cost",
	"failures",
	"kind",
] as const;

const GOLDEN_ANGLE = 180 * (3 - Math.sqrt(5));
const MIN_TINT_CHROMA = 0.032;
const MAX_DERIVED_CHROMA = 0.045;
const DEFAULT_BASE_HUE = 260;
const LINE_PREFIX = "╰─ ";
const LINE_PREFIX_WIDTH = visibleWidth(LINE_PREFIX);

export const statsHueOffsets: Record<StatsSlot, number> = Object.fromEntries(
	STATS_COLOR_SLOTS.map((slot, index) => [slot, (index * GOLDEN_ANGLE) % 360]),
) as Record<StatsSlot, number>;

type ColorMath = Pick<typeof import("@earendil-works/pi-tui"), "colorToOklch" | "oklchColor">;

export function deriveStatsSlotColor(
	math: ColorMath,
	dim: Color,
	muted: Color | undefined,
	degrees: number,
): Color {
	const base = math.colorToOklch(dim);
	const mutedOklch = muted ? math.colorToOklch(muted) : undefined;
	const chroma =
		base.c >= MIN_TINT_CHROMA
			? base.c
			: mutedOklch && mutedOklch.c >= 0.015
				? Math.min(MAX_DERIVED_CHROMA, Math.max(MIN_TINT_CHROMA, mutedOklch.c * 0.48))
				: MIN_TINT_CHROMA;
	const baseHue = Number.isFinite(base.h)
		? base.h
		: mutedOklch && Number.isFinite(mutedOklch.h)
			? mutedOklch.h
			: DEFAULT_BASE_HUE;
	return math.oklchColor(base.l, chroma, (baseHue + degrees) % 360);
}

const supportsColorMath = typeof colorToOklch === "function" && typeof oklchColor === "function";

export function formatTokenCount(count: number): string {
	if (count < 1_000) return String(Math.round(count));
	let value: number;
	let suffix: string;
	if (count >= 1_000_000_000) {
		value = count / 1_000_000_000;
		suffix = "B";
	} else if (count >= 1_000_000) {
		value = count / 1_000_000;
		suffix = "M";
	} else {
		value = count / 1_000;
		suffix = "k";
	}
	if (value >= 100) return `${Math.round(value)}${suffix}`;
	const formatted = value.toFixed(1);
	return `${formatted.endsWith(".0") ? formatted.slice(0, -2) : formatted}${suffix}`;
}

export function formatDurationMs(ms: number): string {
	if (ms < 100) return `${Math.max(0, Math.round(ms))}ms`;
	const totalSeconds = ms / 1000;
	if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;

	const seconds = Math.round(totalSeconds);
	const units = [
		{ label: "d", size: 86_400 },
		{ label: "h", size: 3_600 },
		{ label: "m", size: 60 },
		{ label: "s", size: 1 },
	] as const;

	const parts: string[] = [];
	let remaining = seconds;
	for (const unit of units) {
		if (remaining >= unit.size) {
			const value = Math.floor(remaining / unit.size);
			parts.push(`${value}${unit.label}`);
			remaining %= unit.size;
		}
		if (parts.length === 2) break;
	}
	return parts.join(" ");
}

export function formatRequestCost(cost: number): string {
	if (cost >= 1) return `$${cost.toFixed(2)}`;
	if (cost >= 0.01) return `$${cost.toFixed(3)}`;
	if (cost >= 0.0001) return `$${cost.toFixed(4)}`;
	return "<$0.0001";
}

export function formatCacheHit(percent: number): string {
	if (percent >= 10) return `CH${Math.round(percent)}%`;
	const formatted = percent.toFixed(1);
	return `CH${formatted.endsWith(".0") ? formatted.slice(0, -2) : formatted}%`;
}

type FieldGroup = "meta" | "usage" | "retry";

interface StatsSegment {
	role: StatsFieldRole;
	text: string;
	group: FieldGroup;
	/** Higher priority stays longer when trimming to fit narrow widths. */
	priority: number;
}

export function buildStatsSegments(data: RequestStatsData, selectedModelKey?: string): StatsSegment[] {
	const segments: StatsSegment[] = [];

	if (data.outcome === "error") {
		const label = data.httpStatus !== undefined ? `error ${data.httpStatus}` : "error";
		segments.push({ role: "status", text: label, group: "meta", priority: 130 });
	} else if (data.outcome === "aborted") {
		segments.push({ role: "status", text: "aborted", group: "meta", priority: 130 });
	} else if (data.outcome === "length") {
		segments.push({ role: "status", text: "length", group: "meta", priority: 125 });
	}

	const isCompact = data.kind === "compact";
	if (isCompact) {
		segments.push({
			role: "kind",
			text: data.fromExtension ? "compact (ext)" : "compact",
			group: "meta",
			priority: 125,
		});
	}

	const requestModelKey = formatModelKey(data.provider, data.model);
	if (requestModelKey && requestModelKey !== selectedModelKey) {
		segments.push({ role: "model", text: requestModelKey, group: "meta", priority: 90 });
	}

	const hasOutput = data.tokens.output > 0;
	if (data.tps !== null) {
		segments.push({ role: "tps", text: `${data.tps.toFixed(1)} tok/s`, group: "meta", priority: 120 });
	} else if (!isCompact && (hasOutput || data.outcome === "completed" || data.outcome === "length")) {
		segments.push({ role: "tps", text: "— tok/s", group: "meta", priority: 120 });
	}

	if (data.ttftMs !== null) {
		segments.push({ role: "ttft", text: `TTFT ${formatDurationMs(data.ttftMs)}`, group: "meta", priority: 60 });
	}

	segments.push({ role: "duration", text: formatDurationMs(data.durationMs), group: "meta", priority: 110 });

	if (data.stallCount > 0 && data.stallMs > 0) {
		segments.push({
			role: "stall",
			text: `stall ${formatDurationMs(data.stallMs)}×${data.stallCount}`,
			group: "meta",
			priority: 50,
		});
	}

	if (data.tokens.input > 0) {
		segments.push({ role: "input", text: `↑${formatTokenCount(data.tokens.input)}`, group: "usage", priority: 70 });
	}
	if (data.tokens.output > 0) {
		segments.push({ role: "output", text: `↓${formatTokenCount(data.tokens.output)}`, group: "usage", priority: 80 });
	}
	if (data.tokens.cacheRead > 0) {
		segments.push({ role: "cacheRead", text: `R${formatTokenCount(data.tokens.cacheRead)}`, group: "usage", priority: 30 });
	}
	if (data.tokens.cacheWrite > 0) {
		segments.push({ role: "cacheWrite", text: `W${formatTokenCount(data.tokens.cacheWrite)}`, group: "usage", priority: 20 });
	}
	const hitPct = computeCacheHitPercent(data.tokens);
	if (hitPct !== null) {
		segments.push({ role: "cacheHit", text: formatCacheHit(hitPct), group: "usage", priority: 40 });
	}
	if (data.cost !== null && Number.isFinite(data.cost) && data.cost > 0) {
		segments.push({ role: "cost", text: formatRequestCost(data.cost), group: "usage", priority: 65 });
	}

	if (data.httpFailures > 0) {
		segments.push({ role: "failures", text: `${data.httpFailures}✗`, group: "retry", priority: 100 });
	}

	return segments;
}

function separatorBetween(prev: StatsSegment, next: StatsSegment): string {
	return prev.group === "usage" && next.group === "usage" ? " " : " · ";
}

function measureSegments(segments: readonly StatsSegment[]): number {
	let total = 0;
	for (let i = 0; i < segments.length; i++) {
		if (i > 0) total += visibleWidth(separatorBetween(segments[i - 1], segments[i]));
		total += visibleWidth(segments[i].text);
	}
	return total;
}

export function selectFittingSegments(segments: readonly StatsSegment[], maxWidth: number): StatsSegment[] {
	if (maxWidth <= 0 || segments.length === 0) return [];
	if (measureSegments(segments) <= maxWidth) return [...segments];

	const byPriority = segments
		.map((segment, index) => ({ segment, index }))
		.sort((a, b) => b.segment.priority - a.segment.priority || a.index - b.index);

	const selected = new Set<number>();
	for (const { index } of byPriority) {
		selected.add(index);
		const candidate = segments.filter((_, i) => selected.has(i));
		if (measureSegments(candidate) > maxWidth) {
			selected.delete(index);
		}
	}

	if (selected.size === 0) {
		return [byPriority[0].segment];
	}
	return segments.filter((_, i) => selected.has(i));
}

type PaletteCache = WeakMap<object, Map<StatsSlot, Color>>;

function createSlotPainter(theme: Theme, cache: PaletteCache): (slot: StatsSlot, text: string) => string {
	if (!supportsColorMath || typeof theme.style !== "function" || !theme.colors?.dim) {
		return (_slot, text) => theme.fg("dim", text);
	}
	const tokens = theme.colors;
	let slotColors = cache.get(tokens);
	if (!slotColors) {
		slotColors = new Map<StatsSlot, Color>();
		cache.set(tokens, slotColors);
	}
	return (slot, text) => {
		let color = slotColors!.get(slot);
		if (!color) {
			color = deriveStatsSlotColor(
				{ colorToOklch, oklchColor },
				tokens.dim,
				tokens.muted,
				statsHueOffsets[slot],
			);
			slotColors!.set(slot, color);
		}
		return theme.style(text, { fg: color });
	};
}

export function formatStatsLine(
	data: RequestStatsData,
	theme: Theme,
	options: {
		width: number;
		outputPad?: number;
		selectedModelKey?: string;
		paletteCache?: PaletteCache;
	},
): string {
	const pad = Math.max(0, options.outputPad ?? 1);
	const innerWidth = Math.max(0, options.width - pad * 2);
	if (innerWidth === 0) return "";

	const showPrefix = innerWidth > LINE_PREFIX_WIDTH + 4;
	const contentWidth = showPrefix ? innerWidth - LINE_PREFIX_WIDTH : innerWidth;

	const allSegments = buildStatsSegments(data, options.selectedModelKey);
	const fitted = selectFittingSegments(allSegments, contentWidth);
	if (fitted.length === 0) return "";

	const paintSlot = createSlotPainter(theme, options.paletteCache ?? new WeakMap());
	const paintStatus = (text: string) => theme.fg(data.outcome === "error" ? "error" : "warning", text);
	const dot = theme.fg("dim", " · ");

	let rendered = "";
	for (let i = 0; i < fitted.length; i++) {
		const seg = fitted[i];
		if (i > 0) {
			rendered += separatorBetween(fitted[i - 1], seg) === " " ? " " : dot;
		}
		rendered += seg.role === "status" ? paintStatus(seg.text) : paintSlot(seg.role, seg.text);
	}

	const ellipsis = theme.fg("dim", "…");
	const clipped = truncateToWidth(rendered, contentWidth, ellipsis);
	const line = showPrefix ? `${theme.fg("muted", LINE_PREFIX)}${clipped}` : clipped;
	return pad > 0 ? `${" ".repeat(pad)}${line}` : line;
}

export class RequestStatsLineComponent implements Component {
	private cachedWidth?: number;
	private cachedTheme?: Theme;
	private cachedModelKey?: string;
	private cachedLines?: string[];

	constructor(
		private readonly data: RequestStatsData,
		private readonly getTheme: () => Theme,
		private readonly getSelectedModelKey: () => string | undefined,
		private readonly outputPad: number,
		private readonly paletteCache: PaletteCache,
	) {}

	render(width: number): string[] {
		const theme = this.getTheme();
		const selectedModelKey = this.getSelectedModelKey();
		if (
			this.cachedLines
			&& this.cachedWidth === width
			&& this.cachedTheme === theme
			&& this.cachedModelKey === selectedModelKey
		) {
			return this.cachedLines;
		}

		const line = formatStatsLine(this.data, theme, {
			width,
			outputPad: this.outputPad,
			selectedModelKey,
			paletteCache: this.paletteCache,
		});
		this.cachedWidth = width;
		this.cachedTheme = theme;
		this.cachedModelKey = selectedModelKey;
		this.cachedLines = [line];
		return this.cachedLines;
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedTheme = undefined;
		this.cachedModelKey = undefined;
		this.cachedLines = undefined;
	}
}
