import * as agent from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import { installFooter } from "./footer.ts";
import { type InlineAppearance, installAssistantInline } from "./inline-markdown.ts";
import { deriveMarkdownColors } from "./markdown-colors.ts";

const resetForeground = "\x1b[39m";

const supportsColorMath = [tui.colorToOklch, tui.colorToRgb, tui.oklchColor, tui.rgbColor].every((fn) => typeof fn === "function");

export default function (pi: agent.ExtensionAPI): void {
	const cache = new WeakMap<agent.Theme["colors"], InlineAppearance>();
	function inlineAppearance(theme: agent.Theme): InlineAppearance | undefined {
		if (!supportsColorMath || typeof theme.style !== "function") return;
		const tokens = theme.colors;
		if (!tokens?.text || !tokens.userMessageBg) return;
		const cached = cache.get(tokens);
		if (cached) return cached;
		const colors = deriveMarkdownColors(tui, theme.appearance, tokens.text, tokens.userMessageBg);
		const ansi = theme.style("", { fg: colors.strong });
		const result: InlineAppearance = {
			strongForeground: ansi.endsWith(resetForeground) ? ansi.slice(0, -resetForeground.length) : undefined,
			code: (text) => theme.style(text, colors.code),
		};
		cache.set(tokens, result);
		return result;
	}

	let uninstallMarkdown: (() => void) | undefined;
	let uninstallFooter: (() => void) | undefined;
	function uninstall() {
		uninstallMarkdown?.();
		uninstallFooter?.();
		uninstallMarkdown = undefined;
		uninstallFooter = undefined;
	}
	pi.on("session_start", (_event, ctx) => {
		uninstall();
		if (ctx.mode !== "tui") return;
		uninstallFooter = installFooter(ctx);
		if (supportsColorMath) {
			uninstallMarkdown = installAssistantInline(agent.AssistantMessageComponent?.prototype, () => inlineAppearance(ctx.ui.theme));
		}
	});
	pi.on("session_shutdown", uninstall);
}
