const resetForeground = "\x1b[39m";

type InlineTheme = { bold(text: string): string; code(text: string): string };
type InlineRender = (this: MarkdownInternals, ...args: unknown[]) => string;
type MarkdownInternals = { theme?: InlineTheme; renderInlineTokens?: InlineRender; invalidate?: () => void };

export type InlineAppearance = { strongForeground?: string; code?: InlineTheme["code"] };

/** Keep nested code/link foregrounds; resume the strong color when they reset it. */
function tint(text: string, foreground: string): string {
	return foreground + text.replaceAll(resetForeground, foreground) + resetForeground;
}

export function wrapMarkdownInline(markdown: unknown, appearance: () => InlineAppearance | undefined): boolean {
	if (!markdown || typeof markdown !== "object") return false;
	const block = markdown as MarkdownInternals;
	const original = block.renderInlineTokens;
	if (typeof original !== "function" || typeof block.theme?.bold !== "function" || typeof block.theme.code !== "function") return false;

	let renderingInline = false;
	block.renderInlineTokens = function (...args) {
		const style = renderingInline ? undefined : appearance();
		const baseTheme = this.theme;
		if (!style || !baseTheme) return original.apply(this, args);

		// Only inline tokens use these overrides. Fenced code and heading/table chrome keep Pi's styles.
		// Use a copy, since other Markdown blocks can share the same theme object.
		const { strongForeground, code } = style;
		this.theme = {
			...baseTheme,
			bold: strongForeground ? (text) => tint(baseTheme.bold(text), strongForeground) : baseTheme.bold,
			code: code ?? baseTheme.code,
		};
		renderingInline = true;
		try {
			return original.apply(this, args);
		} finally {
			renderingInline = false;
			this.theme = baseTheme;
		}
	};
	block.invalidate?.();
	return true;
}

type AssistantRender = (this: AssistantInternals, width: number) => readonly string[];
type AssistantInternals = {
	render?: AssistantRender;
	markdownSlots?: { kind?: string; markdown?: object }[];
};

/** Pi private seam: detect the current slot layout and leave unknown versions alone. */
export function installAssistantInline(prototype: unknown, appearance: () => InlineAppearance | undefined): () => void {
	if (!prototype || typeof prototype !== "object") return () => {};
	const target = prototype as AssistantInternals;
	const original = target.render;
	if (typeof original !== "function") return () => {};

	const seen = new WeakSet<object>();
	let enabled = true;
	const getAppearance = () => enabled ? appearance() : undefined;
	const render: AssistantRender = function (width) {
		if (Array.isArray(this.markdownSlots)) {
			for (const slot of this.markdownSlots) {
				const block = slot?.kind === "text" ? slot.markdown : undefined;
				if (block && typeof block === "object" && !seen.has(block) && wrapMarkdownInline(block, getAppearance)) {
					seen.add(block);
				}
			}
		}
		return original.call(this, width);
	};
	target.render = render;
	return () => {
		enabled = false;
		if (target.render === render) target.render = original;
	};
}
