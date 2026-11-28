import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Color, OklchChannels } from "@earendil-works/pi-tui";

export function createInlineCodeStyle(
	theme: Pick<Theme, "style" | "getBgAnsi">,
	colors: { fg: Color; bg: Color },
	panel?: "userMessageBg" | "customMessageBg",
): (text: string) => string {
	// SGR 49 selects the terminal default, not the enclosing panel. Reopen the
	// panel after the chip so subsequent prose and Pi's line padding inherit it.
	const resume = panel ? theme.getBgAnsi(panel) : "";
	return (text) => theme.style(text, colors) + resume;
}

type ColorMath = Pick<typeof import("@earendil-works/pi-tui"), "colorToOklch" | "colorToRgb" | "oklchColor" | "rgbColor">;

function linearSrgb(channel: number): number {
	const value = channel / 255;
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance({ r, g, b }: { r: number; g: number; b: number }): number {
	return 0.2126 * linearSrgb(r) + 0.7152 * linearSrgb(g) + 0.0722 * linearSrgb(b);
}

function contrast(a: number, b: number): number {
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function deriveMarkdownColors(
	math: ColorMath,
	appearance: "dark" | "light",
	text: Color,
	panel: Color,
): { strong: Color; code: { fg: Color; bg: Color } } {
	const direction = appearance === "dark" ? 1 : -1;
	const ink = math.colorToOklch(text);
	const surface = math.colorToOklch(panel);
	const clampL = (l: number) => Math.max(0, Math.min(1, l));
	const color = ({ l, c, h }: OklchChannels) => math.oklchColor(clampL(l), c, h);

	const strong = color({ ...ink, l: ink.l + 0.065 * direction, c: ink.c * 0.575 });
	const bg = color({
		l: surface.l + 0.07 * direction,
		c: Math.min(0.06, Math.max(surface.c * 0.6, ink.c * 0.47)),
		h: ink.c >= 0.015 ? ink.h : surface.h,
	});
	const preferred = color({ ...ink, l: ink.l - 0.03 * direction, c: ink.c * 1.1 });
	const luminance = (value: Color) => relativeLuminance(math.colorToRgb(value));
	const background = luminance(bg);
	const contrastOnSurface = (value: Color) => contrast(luminance(value), background);

	// Keep the theme tint where possible. Custom/low-contrast themes can fall back
	// to whichever of black and white has higher contrast against the chip.
	const fg = contrastOnSurface(preferred) >= 4.5 ? preferred
		: contrastOnSurface(text) >= 4.5 ? text
		: contrast(0, background) >= contrast(1, background) ? math.rgbColor(0, 0, 0) : math.rgbColor(255, 255, 255);
	return { strong, code: { fg, bg } };
}
