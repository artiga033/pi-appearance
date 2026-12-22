import { isAbsolute, relative, sep } from "node:path";
import * as agent from "@earendil-works/pi-coding-agent";
import type { ExtensionContext, ReadonlyFooterDataProvider } from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import { type FooterRole, footerTokens, hueOffsets, rotateFooterColor } from "./footer-colors.ts";
import { colorNativeFooter, decorateFooterRender, firstForeground, relocateUsageStatus } from "./footer-render.ts";

type NativeFooter = {
	footerData?: ReadonlyFooterDataProvider;
	session?: {
		state?: { model?: { id: string; provider: string; reasoning?: boolean }; thinkingLevel?: string };
		routedModel?: { model?: { id: string }; thinkingLevel?: string };
	};
};
type NativeRender = (this: NativeFooter, width: number) => readonly string[];

function displayDirectory(cwd: string): string {
	const home = process.env.HOME || process.env.USERPROFILE;
	if (!home) return cwd;
	const fromHome = relative(home, cwd);
	if (fromHome === "") return "~";
	if (!isAbsolute(fromHome) && fromHome !== ".." && !fromHome.startsWith(`..${sep}`)) return `~${sep}${fromHome}`;
	return cwd;
}

/** Decorate Pi's own rendering so content, padding, truncation and new native fields stay intact. */
export function installFooter(ctx: ExtensionContext): () => void {
	const prototype = agent.FooterComponent?.prototype as unknown as { render?: NativeRender } | undefined;
	const palettes = new WeakMap<object, Map<FooterRole, string | undefined>>();
	return decorateFooterRender<NativeFooter>(prototype, (lines, footer) => {
		const theme = ctx.ui.theme;
		const colors = palettes.get(theme.colors) ?? new Map<FooterRole, string | undefined>();
		if (theme.colors) palettes.set(theme.colors, colors);
		const foreground = (role: FooterRole): string | undefined => {
			if (colors.has(role)) return colors.get(role);
			const offset = hueOffsets[role];
			const styled = offset !== undefined && theme.colors?.muted && typeof theme.style === "function"
				&& typeof tui.colorToOklch === "function" && typeof tui.oklchColor === "function"
				? theme.style("x", { fg: rotateFooterColor(tui, theme.colors.muted, offset) })
				: theme.fg(footerTokens[role], "x");
			const color = firstForeground(styled);
			colors.set(role, color);
			return color;
		};
		const state = footer.session?.state;
		const model = state?.model ?? ctx.model;
		const thinking = state?.model?.reasoning ? state.thinkingLevel || "off" : undefined;
		const routed = footer.session?.routedModel;
		return colorNativeFooter(lines, {
			cwd: displayDirectory(ctx.sessionManager.getCwd()),
			branch: footer.footerData?.getGitBranch() ?? undefined,
			session: ctx.sessionManager.getSessionName(),
			model: model?.id || "no-model",
			provider: model?.provider,
			thinking: thinking === "off" ? "thinking off" : thinking,
			routed: routed?.model?.id ? { model: routed.model.id, thinking: routed.thinkingLevel } : undefined,
			contextPercent: ctx.getContextUsage()?.percent ?? undefined,
		}, foreground);
	}, () => displayDirectory(ctx.sessionManager.getCwd()), (lines, footer, width) => {
		const model = footer.session?.state?.model ?? ctx.model;
		return relocateUsageStatus(lines, {
			width,
			provider: model?.provider,
			statuses: footer.footerData?.getExtensionStatuses(),
			ellipsis: ctx.ui.theme.fg("dim", "..."),
		});
	});
}
