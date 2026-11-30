const resetForeground = "\x1b[39m";
const resetBackground = "\x1b[49m";

type InlineTheme = { bold(text: string): string; code(text: string): string };
type InlineRender = (this: MarkdownInternals, ...args: unknown[]) => string;
type WrapCell = (this: MarkdownInternals, text: string, width: number, stylePrefix?: string) => string[];
type MarkdownInternals = { theme?: InlineTheme; renderInlineTokens?: InlineRender; wrapCellText?: WrapCell; invalidate?: () => void };

export type InlineAppearance = { strongForeground?: string; code?: InlineTheme["code"]; surfaceBackground?: string };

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
	const wrapCell = block.wrapCellText;
	if (typeof wrapCell === "function") {
		block.wrapCellText = function (text, width, stylePrefix = "") {
			// Pi appends this prefix to each wrapped fragment *after* computing continuation styles,
			// before adding cell padding/borders. Its native fragment reset omits background.
			const style = text.includes(resetBackground) ? appearance() : undefined;
			const prefix = style?.code ? (style.surfaceBackground ?? resetBackground) + stylePrefix : stylePrefix;
			return wrapCell.call(this, text, width, prefix);
		};
	}
	block.invalidate?.();
	return true;
}

type MessageInternals = {
	render?: (this: MessageInternals, width: number) => readonly string[];
	markdownSlots?: { kind?: string; markdown?: object }[];
	children?: object[];
	contentBox?: { children?: object[] };
	box?: { children?: object[] };
	customComponent?: object;
};

function installMessageInline(
	prototype: unknown, appearance: () => InlineAppearance | undefined,
	blocks: (message: MessageInternals) => Iterable<object>,
): () => void {
	if (!prototype || typeof prototype !== "object") return () => {};
	const target = prototype as MessageInternals;
	const original = target.render;
	if (typeof original !== "function") return () => {};

	const ownRender = Object.hasOwn(target, "render");
	const seen = new WeakSet<object>();
	let enabled = true;
	const getAppearance = () => enabled ? appearance() : undefined;
	const render: typeof original = function (width) {
		for (const block of blocks(this)) {
			if (block && typeof block === "object" && !seen.has(block) && wrapMarkdownInline(block, getAppearance)) {
				seen.add(block);
			}
		}
		return original.call(this, width);
	};
	target.render = render;
	return () => {
		enabled = false;
		if (target.render !== render) return;
		if (ownRender) target.render = original;
		else delete target.render;
	};
}

export function installAssistantInline(prototype: unknown, appearance: () => InlineAppearance | undefined): () => void {
	return installMessageInline(prototype, appearance, function* (message) {
		if (!Array.isArray(message.markdownSlots)) return;
		for (const slot of message.markdownSlots) {
			if ((slot?.kind === "text" || slot?.kind === "thinking") && slot.markdown) yield slot.markdown;
		}
	});
}

function codeOnly(appearance: () => InlineAppearance | undefined) {
	return () => {
		const style = appearance();
		return style?.code ? { code: style.code, surfaceBackground: style.surfaceBackground } : undefined;
	};
}

export function installCustomInline(prototype: unknown, appearance: () => InlineAppearance | undefined): () => void {
	return installMessageInline(prototype, codeOnly(appearance), message => {
		// Only Pi's attached default box. Never walk a third-party renderer's component tree.
		const box = message.box;
		return !message.customComponent && box && message.children?.includes(box) && Array.isArray(box.children)
			? box.children : [];
	});
}

export function installSummaryInline(prototype: unknown, appearance: () => InlineAppearance | undefined): () => void {
	return installMessageInline(prototype, codeOnly(appearance), function* (message) {
		// Box -> [MouseRegion ->] content Container -> Text/Spacer/Markdown.
		if (!Array.isArray(message.children)) return;
		for (const wrapper of message.children) {
			const node = wrapper as { child?: { children?: object[] }; children?: object[] };
			const children = node?.child?.children ?? node?.children;
			if (Array.isArray(children)) yield* children;
		}
	});
}

export function installUserInline(prototype: unknown, appearance: () => InlineAppearance | undefined): () => void {
	// User messages own a Markdown child, directly or inside a content box on older Pi versions.
	return installMessageInline(prototype, codeOnly(appearance), message => {
		const children = message.contentBox?.children ?? message.children;
		return Array.isArray(children) ? children : [];
	});
}
