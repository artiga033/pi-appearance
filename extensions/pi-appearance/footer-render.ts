import { sep } from "node:path";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { FooterRole } from "./footer-colors.ts";

// Keep native terminal controls verbatim; only add foreground SGR around recognized text.
const ansi = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[\x20-\x2F]*[\x30-\x7E])/g;
const resetForeground = "\x1b[39m";

type Span = { start: number; end: number; role: FooterRole };
type FooterLabels = {
	cwd: string;
	branch?: string;
	session?: string;
	model: string;
	provider?: string;
	thinking?: string;
	routed?: { model: string; thinking?: string };
	contextPercent?: number;
};
type Foreground = (role: FooterRole) => string | undefined;
type Render<T> = (this: T, width: number) => readonly string[];

function foregroundInSgr(sequence: string, current?: string): string | undefined {
	if (!/^\x1b\[[\d;:]*m$/.test(sequence)) return current;
	const params = sequence.slice(2, -1).split(";");
	for (let i = 0; i < params.length; i++) {
		const param = params[i];
		if (param.startsWith("38:")) current = `\x1b[${param}m`;
		const code = Number(param);
		if (code === 0 || code === 39) current = resetForeground;
		else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) current = `\x1b[${code}m`;
		else if (code === 38 || code === 48 || code === 58) {
			const count = params[i + 1] === "2" ? 4 : params[i + 1] === "5" ? 2 : 0;
			if (count && i + count < params.length) {
				if (code === 38) current = `\x1b[${params.slice(i, i + count + 1).join(";")}m`;
				i += count;
			}
		}
	}
	return current;
}

/** Extract foreground only, keeping the native line's bold/faint/underline attributes intact. */
export function firstForeground(styled: string): string | undefined {
	for (const match of styled.matchAll(ansi)) {
		const color = foregroundInSgr(match[0]);
		if (color !== undefined) return color;
	}
}

export function plainFooterLine(line: string): string {
	return line.replace(ansi, "");
}

function* positionedControls(line: string): Generator<{ control: string; offset: number }> {
	let controlWidth = 0;
	for (const match of line.matchAll(ansi)) {
		yield { control: match[0], offset: match.index - controlWidth };
		controlWidth += match[0].length;
	}
}

function isForegroundOnlyChange(native: string, colored: string): boolean {
	if (native === colored) return true;
	if (plainFooterLine(native) !== plainFooterLine(colored)) return false;
	const controls = positionedControls(native);
	let expected = controls.next();
	for (const { control, offset } of positionedControls(colored)) {
		if (!expected.done && control === expected.value.control && offset === expected.value.offset) {
			expected = controls.next();
		} else if (foregroundInSgr(control) !== control) {
			return false;
		}
	}
	return expected.done === true;
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

export function compactDirectory(cwd: string, separator: string = sep): string {
	const parts = cwd.split(separator);
	const last = parts.findLastIndex(part => part !== "");
	const unc = separator === "\\" && cwd.startsWith("\\\\");
	return parts.map((part, i) => {
		if (!part || i >= last || (unc && i <= 3) || part === "~" || /^\\.{1,2}$/.test(part)
			|| (separator === "\\" && i === 0 && /^[A-Za-z]:$/.test(part))) return part;
		const dot = part.startsWith(".") ? "." : "";
		return dot + (graphemes.segment(part.slice(dot.length))[Symbol.iterator]().next().value?.segment ?? "");
	}).join(separator);
}

function shortenLocation(line: string, cwd: string): string {
	const plain = plainFooterLine(line);
	if (!cwd || !plain.startsWith(cwd) || (plain.length !== cwd.length && plain[cwd.length] !== " ")) return line;
	// Only touch a contiguous path at visible offset zero. Never rewrite a control payload.
	let raw = 0;
	for (const match of line.matchAll(ansi)) {
		if (match.index !== raw) break;
		raw += match[0].length;
	}
	if (!line.startsWith(cwd, raw) || plainFooterLine(cwd) !== cwd) return line;
	return line.slice(0, raw) + compactDirectory(cwd) + line.slice(raw + cwd.length);
}

/** Native render remains the source of truth, even if decoration fails or a later Pi changes its layout. */
export function decorateFooterRender<T>(
	prototype: { render?: Render<T> } | undefined,
	decorate: (lines: readonly string[], footer: T) => readonly string[],
	getDirectory?: () => string,
	layout?: (lines: readonly string[], footer: T, width: number) => readonly string[],
): () => void {
	const original = prototype?.render;
	if (!prototype || typeof original !== "function") return () => {};
	const render: Render<T> = function (width) {
		const native = original.call(this, width);
		try {
			const input = Object.freeze([...native]);
			const colored = decorate(input, this);
			if (colored !== input && (colored.length !== native.length
				|| !native.every((line, i) => typeof colored[i] === "string" && isForegroundOnlyChange(line, colored[i])))) return native;
			let result = colored === input ? native : colored;
			if (getDirectory && result.length) {
				const first = shortenLocation(result[0], getDirectory());
				if (first !== result[0]) result = [first, ...result.slice(1)];
			}
			return layout ? layout(result, this, width) : result;
		} catch {
			return native;
		}
	};
	prototype.render = render;
	return () => {
		if (prototype.render === render) prototype.render = original;
	};
}

function paintSpans(line: string, spans: Span[], foreground: Foreground): string {
	const ranges = spans.sort((a, b) => a.start - b.start).flatMap((span) => {
		const color = foreground(span.role);
		return color ? [{ ...span, color }] : [];
	});
	if (!ranges.length || ranges.some((range, i) => i > 0 && range.start < ranges[i - 1].end)) return line;
	let result = "", raw = 0, offset = 0, index = 0;
	let base = resetForeground;
	let active = false;

	function appendText(text: string) {
		const end = offset + text.length;
		const initial = offset;
		while (offset < end) {
			const range = ranges[index];
			if (!range || range.start >= end) {
				result += text.slice(offset - initial);
				offset = end;
				break;
			}
			if (!active) {
				result += text.slice(offset - initial, range.start - initial) + range.color;
				offset = range.start;
				active = true;
			}
			const stop = Math.min(end, range.end);
			result += text.slice(offset - initial, stop - initial);
			offset = stop;
			if (offset === range.end) {
				result += base;
				active = false;
				index++;
			}
		}
	}

	for (const match of line.matchAll(ansi)) {
		appendText(line.slice(raw, match.index));
		result += match[0];
		const changed = foregroundInSgr(match[0]);
		if (changed !== undefined) {
			base = changed;
			if (active) result += ranges[index].color;
		}
		raw = match.index + match[0].length;
	}
	appendText(line.slice(raw));
	return result;
}

function locationSpans(line: string, labels: FooterLabels): Span[] {
	if (!labels.cwd) return [];
	if (!line.startsWith(labels.cwd)) {
		const prefix = line.replace(/(?:\.\.\.|…)$/, "");
		return prefix && prefix !== line && labels.cwd.startsWith(prefix)
			? [{ start: 0, end: line.length, role: "footerPath" }]
			: [];
	}
	const spans: Span[] = [{ start: 0, end: labels.cwd.length, role: "footerPath" }];
	let cursor = labels.cwd.length;
	if (labels.branch && line.startsWith(` (${labels.branch})`, cursor)) {
		spans.push({ start: cursor + 1, end: cursor + labels.branch.length + 3, role: "footerBranch" });
		cursor += labels.branch.length + 3;
	}
	if (labels.session && line.startsWith(` • ${labels.session}`, cursor)) {
		spans.push({ start: cursor + 1, end: cursor + labels.session.length + 3, role: "footerSession" });
	}
	return spans;
}

function statsSpans(line: string, labels: FooterLabels): Span[] {
	const spans: Span[] = [];
	let statsEnd = line.length;
	const provider = labels.provider ? `(${labels.provider})` : "";
	for (const gap of line.matchAll(/ {2,}(?=\S)/g)) {
		const start = gap.index + gap[0].length;
		const hasProvider = provider && line.startsWith(`${provider} `, start);
		const modelStart = hasProvider ? start + provider.length + 1 : start;
		const tail = line.slice(modelStart);
		if (!tail || !(tail === labels.model || tail.startsWith(`${labels.model} `) || labels.model.startsWith(tail))) continue;
		statsEnd = gap.index;
		if (hasProvider) spans.push({ start, end: start + provider.length, role: "footerProvider" });
		const modelEnd = Math.min(line.length, modelStart + labels.model.length);
		spans.push({ start: modelStart, end: modelEnd, role: "footerModel" });
		const hasLabel = (value: string, offset: number) => line.startsWith(value, offset)
			&& (line.length === offset + value.length || line[offset + value.length] === " ");
		const addThinking = (value: string | undefined, offset: number) => {
			if (!value || !hasLabel(` • ${value}`, offset)) return offset;
			const end = offset + 3 + value.length;
			spans.push({ start: offset + 1, end, role: "footerThinking" });
			return end;
		};
		const afterModel = addThinking(labels.thinking, modelEnd);
		if (labels.routed && hasLabel(` → ${labels.routed.model}`, afterModel)) {
			const routedStart = afterModel + 3;
			const routedEnd = routedStart + labels.routed.model.length;
			spans.push({ start: routedStart, end: routedEnd, role: "footerModel" });
			addThinking(labels.routed.thinking, routedEnd);
		}
		break;
	}

	const stats = line.slice(0, statsEnd);
	for (const match of stats.matchAll(/(^| )((?:[↑↓RW]\d+(?:\.\d+)?[kM]?|CH\d+(?:\.\d+)?%))(?= |$)/g)) {
		spans.push({ start: match.index + match[1].length, end: match.index + match[0].length, role: match[2][0] === "↑" ? "footerInput" : match[2][0] === "↓" ? "footerOutput"
			: match[2][0] === "R" ? "footerCacheRead" : match[2][0] === "W" ? "footerCacheWrite" : "footerCacheHit" });
	}
	for (const match of stats.matchAll(/(^| )(\$\d+(?:\.\d+)?(?: \(sub\))?)(?= |$)/g)) {
		spans.push({ start: match.index + match[1].length, end: match.index + match[0].length, role: "footerCost" });
	}
	const context = /(^| )(\?|\d+(?:\.\d+)?%)(\/(?:\?|\d+(?:\.\d+)?[kM]?)(?: \(auto\))?)/.exec(stats);
	if (context) {
		const start = context.index + context[1].length;
		const end = start + context[2].length;
		const percent = context[2] === "?" ? NaN
			: typeof labels.contextPercent === "number" && Number.isFinite(labels.contextPercent)
				? labels.contextPercent : Number.parseFloat(context[2]);
		spans.push({ start, end, role: percent > 90 ? "footerContextCritical" : percent > 70 ? "footerContextWarning"
			: Number.isFinite(percent) ? "footerContextNormal" : "footerContext" });
		spans.push({ start: end, end: context.index + context[0].length, role: "footerContext" });
	}
	return spans.filter(({ start, end }) => start < end);
}

/** Reuse all native lines, including unseen fields, statuses, truncation and padding. */
export function colorNativeFooter(lines: readonly string[], labels: FooterLabels, foreground: Foreground): readonly string[] {
	if (lines.length < 2) return lines;
	const first = paintSpans(lines[0], locationSpans(plainFooterLine(lines[0]), labels), foreground);
	const second = paintSpans(lines[1], statsSpans(plainFooterLine(lines[1]), labels), foreground);
	return first === lines[0] && second === lines[1] ? lines : [first, second, ...lines.slice(2)];
}

function sanitizeStatusText(text: string): string {
	return text.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
}

function renderStatusLine(statuses: ReadonlyMap<string, string>, width: number, ellipsis: string): string {
	const sortedStatuses = Array.from(statuses.entries())
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([, text]) => sanitizeStatusText(text));
	return truncateToWidth(sortedStatuses.join(" "), width, ellipsis);
}

function mapPlain(line: string): { plain: string; rawAt: number[] } {
	const rawAt: number[] = [];
	let plain = "";
	let cursor = 0;
	const append = (start: number, text: string) => {
		for (let i = 0; i < text.length; i++) {
			rawAt.push(start + i);
			plain += text[i];
		}
	};
	for (const match of line.matchAll(ansi)) {
		append(cursor, line.slice(cursor, match.index));
		cursor = match.index + match[0].length;
	}
	append(cursor, line.slice(cursor));
	return { plain, rawAt };
}

function findRightSideProvider(plain: string, marker: string): number {
	let result = -1;
	for (let from = 0; ;) {
		const found = plain.indexOf(marker, from);
		if (found < 0) return result;
		const before = found >= 2 && plain[found - 1] === " " && plain[found - 2] === " ";
		const after = plain[found + marker.length];
		if (before && (after === " " || after === undefined)) result = found;
		from = found + 1;
	}
}

/** Move pi-usage's single status value into the footer's provider label and drop it from the status line. */
export function relocateUsageStatus(
	lines: readonly string[],
	options: {
		width: number;
		provider?: string;
		statuses?: ReadonlyMap<string, string>;
		ellipsis: string;
		key?: string;
	},
): readonly string[] {
	if (lines.length < 3) return lines;
	const { width, provider, statuses, ellipsis, key = "pi-usage" } = options;
	if (!provider || !statuses || statuses.size === 0) return lines;
	const rawStatus = statuses.get(key);
	if (rawStatus === undefined) return lines;
	const statusText = sanitizeStatusText(plainFooterLine(rawStatus));
	const prefix = `${provider}:`;
	if (!statusText.startsWith(prefix)) return lines;
	const value = statusText.slice(prefix.length);
	if (!value) return lines;

	const second = lines[1];
	const { plain, rawAt } = mapPlain(second);
	const marker = `(${provider})`;
	const parenStart = findRightSideProvider(plain, marker);
	if (parenStart < 0) return lines;
	let padStart = parenStart;
	while (padStart > 0 && plain[padStart - 1] === " ") padStart--;
	const padding = parenStart - padStart;
	const insertion = `:${value}`;
	const addedWidth = visibleWidth(insertion);
	if (!Number.isFinite(addedWidth) || addedWidth <= 0 || padding < addedWidth + 2) return lines;

	const deleteStartPlain = parenStart - addedWidth;
	const deleteRawStart = rawAt[deleteStartPlain];
	const deleteRawEnd = rawAt[parenStart - 1] + 1;
	const closePlain = parenStart + marker.length - 1;
	const insertRaw = rawAt[closePlain];
	if (deleteRawStart === undefined || deleteRawEnd === undefined || insertRaw === undefined) return lines;
	if (second.slice(deleteRawStart, deleteRawEnd) !== " ".repeat(addedWidth) || second[insertRaw] !== ")") return lines;
	const mergedSecond = second.slice(0, deleteRawStart)
		+ second.slice(deleteRawEnd, insertRaw)
		+ insertion
		+ second.slice(insertRaw);

	if (plainFooterLine(renderStatusLine(statuses, width, ellipsis)) !== plainFooterLine(lines[2])) return lines;
	const remaining = new Map(Array.from(statuses.entries()).filter(([statusKey]) => statusKey !== key));
	const result = [...lines];
	result[1] = mergedSecond;
	if (remaining.size === 0) {
		result.splice(2, 1);
	} else {
		result[2] = renderStatusLine(remaining, width, ellipsis);
	}
	return result;
}
