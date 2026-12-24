import * as agent from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import { installFooter } from "./footer.ts";
import { type InlineAppearance, installAssistantInline, installCustomInline, installSummaryInline, installUserInline } from "./inline-markdown.ts";
import { createInlineCodeStyle, deriveMarkdownColors } from "./markdown-colors.ts";
import { installRequestStats } from "./request-stats.ts";

const resetForeground = "\x1b[39m";

const supportsColorMath = [tui.colorToOklch, tui.colorToRgb, tui.oklchColor, tui.rgbColor].every((fn) => typeof fn === "function");

export default function (pi: agent.ExtensionAPI): void {
	installRequestStats(pi);

	type Surface = "assistant" | "user" | "custom";
	const cache = new WeakMap<agent.Theme["colors"], Partial<Record<Surface, InlineAppearance>>>();
	function inlineAppearance(theme: agent.Theme, surface: Surface): InlineAppearance | undefined {
		if (!supportsColorMath || typeof theme.style !== "function") return;
		const tokens = theme.colors;
		if (!tokens) return;
		const text = surface === "custom" ? tokens.customMessageText : surface === "user" ? tokens.userMessageText : tokens.text;
		const panel = surface === "custom" ? "customMessageBg" : "userMessageBg";
		const bg = tokens[panel];
		if (!text || !bg) return;
		const palette = cache.get(tokens) ?? {};
		const cached = palette[surface];
		if (cached) return cached;
		const colors = deriveMarkdownColors(tui, theme.appearance, text, bg);
		const ansi = theme.style("", { fg: colors.strong });
		const result: InlineAppearance = {
			surfaceBackground: surface === "assistant" ? undefined : theme.getBgAnsi(panel),
			strongForeground: ansi.endsWith(resetForeground) ? ansi.slice(0, -resetForeground.length) : undefined,
			code: createInlineCodeStyle(theme, colors.code, surface === "assistant" ? undefined : panel),
		};
		palette[surface] = result;
		cache.set(tokens, palette);
		return result;
	}

	const cleanups: (() => void)[] = [];
	function uninstall() {
		while (cleanups.length) cleanups.pop()!();
	}
	pi.on("session_start", (_event, ctx) => {
		uninstall();
		if (ctx.mode !== "tui") return;
		cleanups.push(installFooter(ctx));
		if (supportsColorMath) {
			const custom = () => inlineAppearance(ctx.ui.theme, "custom");
			cleanups.push(installAssistantInline(agent.AssistantMessageComponent?.prototype, () => inlineAppearance(ctx.ui.theme, "assistant")));
			cleanups.push(installUserInline(agent.UserMessageComponent?.prototype, () => inlineAppearance(ctx.ui.theme, "user")));
			cleanups.push(installCustomInline(agent.CustomMessageComponent?.prototype, custom));
			cleanups.push(installSummaryInline(agent.BranchSummaryMessageComponent?.prototype, custom));
			cleanups.push(installSummaryInline(agent.CompactionSummaryMessageComponent?.prototype, custom));
		}
	});
	pi.on("session_shutdown", uninstall);
}
