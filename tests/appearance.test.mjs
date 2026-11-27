import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { installAssistantInline, installCustomInline, installSummaryInline, installUserInline, wrapMarkdownInline } from "../extensions/pi-appearance/inline-markdown.ts";
import { deriveMarkdownColors } from "../extensions/pi-appearance/markdown-colors.ts";

import { hueOffsets, rotateFooterColor } from "../extensions/pi-appearance/footer-colors.ts";

const resetFg = "\x1b[39m";
const resetBg = "\x1b[49m";
const strongFg = "\x1b[38;2;223;214;254m";
const codeBg = "\x1b[48;2;66;59;85m";
const codeFg = "\x1b[38;2;195;176;250m";
const linkFg = "\x1b[38;2;116;181;250m";
const bold = (text) => `\x1b[1m${text}\x1b[22m`;
const sharedTheme = { bold, code: (text) => `original-code:${text}` };
const appearance = { strongForeground: strongFg, code: (text) => codeFg + codeBg + text + resetBg + resetFg };

function markdownFixture() {
	return {
		theme: sharedTheme,
		renderInlineTokens(tokens) {
			return tokens.map((token) => {
				if (typeof token === "string") return token;
				if ("code" in token) return this.theme.code(token.code);
				return this.theme.bold(this.renderInlineTokens(token.strong));
			}).join("");
		},
		render() {
			return this.theme.bold("heading") + this.renderInlineTokens(["plain ", { code: "standalone" }, " ", { strong: ["before ", { code: "code" }, " after ", `${linkFg}link${resetFg}`, " end"] }, " tail"]);
		},
	};
}

test("inline code uses a local background, nested strong resumes its color, and prose is unchanged", () => {
	const md = markdownFixture();
	assert.ok(wrapMarkdownInline(md, () => appearance));
	const standalone = `${codeFg}${codeBg}standalone${resetBg}${resetFg}`;
	const nested = `${codeFg}${codeBg}code${resetBg}${strongFg}`;
	assert.equal(md.render(), bold("heading") + `plain ${standalone} ` + strongFg + bold(`before ${nested} after ${linkFg}link${strongFg} end`) + resetFg + " tail");
	assert.equal(md.theme, sharedTheme);
});

test("assistant hook affects text slots only and can be disabled", () => {
	const proto = {
		render() { return this.markdownSlots?.map(({ markdown }) => markdown.render()) ?? ["fallback"]; },
	};
	const original = proto.render;
	let active = true;
	const uninstall = installAssistantInline(proto, () => active ? appearance : undefined);
	const assistant = Object.assign(Object.create(proto), {
		markdownSlots: [
			{ kind: "text", markdown: markdownFixture() },
			{ kind: "thinking", markdown: markdownFixture() },
		],
	});
	assert.ok(assistant.render(80)[0].includes(strongFg));
	assert.ok(assistant.render(80)[0].includes(codeBg));
	assert.ok(!assistant.render(80)[1].includes(strongFg));
	assert.ok(!assistant.render(80)[1].includes(codeBg));
	assert.deepEqual(proto.render(80), ["fallback"]);
	active = false;
	assert.ok(!assistant.render(80)[0].includes(strongFg));
	assert.ok(!assistant.render(80)[0].includes(codeBg));
	active = true;
	uninstall();
	assert.equal(proto.render, original);
	assert.ok(!assistant.render(80)[0].includes(strongFg));
});

test("sent user messages style inline code only, including after a layout rebuild", () => {
	const original = function () { return [(this.contentBox ?? this).children[0].render()]; };
	const proto = { render: original };
	const restore = installUserInline(proto, () => appearance);
	const user = Object.assign(Object.create(proto), { children: [markdownFixture()] });
	for (const boxed of [false, true]) {
		if (boxed) user.contentBox = { children: [markdownFixture()] };
		const [line] = user.render(80);
		assert.ok(line.includes(codeBg + "standalone"));
		assert.ok(!line.includes(strongFg));
		assert.equal(user.render(80)[0], line);
	}
	restore();
	assert.equal(proto.render, original);
	assert.ok(!user.render(80)[0].includes(codeBg));
});

test("default custom messages use code styling without touching third-party renderers", () => {
	const proto = { render() { return [this.customComponent?.render() ?? this.box.children[1].render()]; } };
	const box = { children: [{}, markdownFixture()] };
	const msg = Object.assign(Object.create(proto), { box, children: [box] });
	const restore = installCustomInline(proto, () => appearance);
	assert.ok(msg.render()[0].includes(codeBg));
	const thirdParty = markdownFixture();
	msg.customComponent = thirdParty;
	msg.children = [thirdParty];
	assert.ok(!msg.render()[0].includes(codeBg));
	restore();
});

test("summary expansion styles newly created Markdown inside native containers only", () => {
	const base = { render() { const n = this.children[0]; return [(n.child ?? n).children[0].render()]; } };
	const proto = Object.create(base);
	const msg = Object.assign(Object.create(proto), { children: [{ child: { children: [{ render: () => "collapsed" }] } }] });
	const restore = installSummaryInline(proto, () => appearance);
	assert.deepEqual(msg.render(), ["collapsed"]);
	for (const wrapped of [false, true]) {
		const content = { children: [markdownFixture()] };
		msg.children = [wrapped ? { child: content } : content];
		const [line] = msg.render();
		assert.ok(line.includes(codeBg) && !line.includes(strongFg));
	}
	restore();
	assert.ok(!Object.hasOwn(proto, "render"));
	assert.ok(!msg.render()[0].includes(codeBg));
});

const theme = JSON.parse(readFileSync(new URL("../themes/artiga-2027v0-dark.json", import.meta.url), "utf8"));

// A contrast fixture, not a background imposed by the theme.
const referenceBg = "#192038";
const roleColor = role => theme.vars[theme.colors[role]] ?? theme.colors[role];

test("normal text inherits the terminal foreground", () => {
	for (const key of ["text", "userMessageText", "customMessageText", "toolTitle", "mdCodeBlock"]) {
		assert.equal(theme.colors[key], "");
	}
	assert.equal(roleColor("error"), "#FF8899");
	for (const key of Object.keys(theme.vars)) {
		assert.ok(Object.values(theme.colors).filter(v => v === key).length >= 2, key);
	}
});

test("boxed message and tool backgrounds match Pi's dark theme", () => {
	for (const [role, expected] of Object.entries({
		userMessageBg: "okhsl(233 41% 24%)", customMessageBg: "okhsl(295 42% 24%)",
		toolPendingBg: "okhsl(229 5% 24%)", toolSuccessBg: "okhsl(158 46% 25%)", toolErrorBg: "okhsl(19 54% 25%)",
	})) assert.equal(roleColor(role), expected, role);
});

function oklch(l, c, h) {
	return { l, c, h };
}

function oklchToLinearSrgb({ l: L, c, h }) {
	const radians = h * Math.PI / 180;
	const a = c * Math.cos(radians);
	const b = c * Math.sin(radians);
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
	return [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
	];
}

function rgbLinear({ r, g, b }) {
	return [r, g, b].map((channel) => {
		const value = channel / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	});
}

const math = {
	colorToOklch: (color) => color,
	oklchColor: oklch,
	rgbColor: (r, g, b) => ({ r, g, b }),
	colorToRgb(color) {
		if ("r" in color) return color;
		const rgb = oklchToLinearSrgb(color);
		assert.ok(rgb.every((channel) => channel >= 0 && channel <= 1), "Fixture must stay in sRGB");
		const [r, g, b] = rgb.map((value) => 255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055));
		return { r, g, b };
	},
};

function parseOklch(value) {
	const match = /^oklch\(([\d.]+)% ([\d.]+) ([\d.]+)\)$/.exec(value);
	assert.ok(match, `Unsupported color: ${value}`);
	const [, lightness, chroma, hue] = match.map(Number);
	return oklch(lightness / 100, chroma, hue);
}

function luminance(value) {
	let color = value;
	if (typeof value === "string") {
		if (/^#[\da-f]{6}$/i.test(value)) {
			color = math.rgbColor(...value.slice(1).match(/../g).map((pair) => Number.parseInt(pair, 16)));
		} else {
			color = parseOklch(value);
		}
	}
	const [r, g, b] = rgbLinear(math.colorToRgb(color));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg, bg) {
	return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
}

test("accent, muted and dim meet WCAG AAA on the reference background", (t) => {
	for (const role of ["accent", "muted", "dim"]) {
		const ratio = contrastRatio(luminance(roleColor(role)), luminance(referenceBg));
		t.diagnostic(`${role}: ${ratio.toFixed(2)}:1`);
		assert.ok(ratio >= 7, role);
	}
});

test("the footer model reads brighter than its thinking level", () => {
	const model = luminance(roleColor("accent"));
	const level = luminance(roleColor("muted"));
	assert.ok(model > level && contrastRatio(model, level) >= 1.2);
});

test("left footer colors rotate continuously across both rows", () => {
	const roles = ["footerPath", "footerBranch", "footerSession", "footerInput", "footerOutput",
		"footerCacheRead", "footerCacheWrite", "footerCacheHit", "footerCost", "footerContext"];
	assert.equal(hueOffsets.footerPath, 0);
	for (const [index, role] of roles.entries()) {
		const expected = (index * 137.50776405) % 360;
		assert.ok(Math.abs(hueOffsets[role] - expected) < 1e-6, role);
	}
});

test("rotated footer colors retain L/C and meet AA on the reference background", (t) => {
	const accent = parseOklch(roleColor("accent"));
	const muted = parseOklch(roleColor("muted"));
	// Preserve the reference hues of #CCBBFF and #DDFFBB without coupling their lightness.
	assert.ok(Math.abs(accent.h - 295.718044) < 0.01);
	assert.ok(Math.abs(muted.h - 129.640228) < 0.01);
	assert.ok(accent.c > muted.c && accent.c - muted.c < 0.02);
	const ratios = Object.values(hueOffsets).map(offset => {
		const color = rotateFooterColor(math, muted, offset);
		assert.deepEqual(color, oklch(muted.l, muted.c, (muted.h + offset) % 360));
		const [r,g,b] = oklchToLinearSrgb(color).map(v => Math.max(0, Math.min(1, v)));
		return contrastRatio(0.2126*r + 0.7152*g + 0.0722*b, luminance(referenceBg));
	});
	assert.ok(Math.min(...ratios) >= 4.5);
	t.diagnostic(`Minimum (clipped sRGB): ${Math.min(...ratios).toFixed(2)}:1`);
	const gray = oklch(0.6, 0, 0);
	assert.equal(rotateFooterColor(math, gray, 90), gray);
});

test("derived dark palette preserves the reference tint and meets WCAG AA", (t) => {
	const ink = oklch(0.82976, 0.09556, 295.7); // #CCBBFF
	const panel = oklch(0.30, 0.0468, 270.4);
	const { strong, code } = deriveMarkdownColors(math, "dark", ink, panel);
	const surface = luminance(code.bg);
	const textContrast = contrastRatio(luminance(code.fg), surface);
	const surfaceContrast = contrastRatio(luminance(referenceBg), surface);
	t.diagnostic(`Text: ${textContrast.toFixed(2)}:1; tint against terminal: ${surfaceContrast.toFixed(2)}:1`);
	assert.ok(strong.l > ink.l && code.fg.l < ink.l);
	assert.equal(code.bg.h, ink.h);
	assert.ok(textContrast >= 4.5);
	assert.ok(surfaceContrast >= 1.4 && surfaceContrast <= 1.65);
});

test("derived colors follow a light theme, including a readable fallback for low contrast", () => {
	const ink = oklch(0.30, 0.025, 230);
	const panel = oklch(0.98, 0.005, 230);
	const { strong, code } = deriveMarkdownColors(math, "light", ink, panel);
	assert.ok(strong.l < ink.l && code.bg.l < panel.l);
	assert.equal(code.bg.h, ink.h);
	assert.ok(contrastRatio(luminance(code.fg), luminance(code.bg)) >= 4.5);

	const lowContrast = deriveMarkdownColors(math, "light", oklch(0.89, 0, 0), panel).code;
	assert.deepEqual(lowContrast.fg, math.rgbColor(0, 0, 0));
	assert.ok(contrastRatio(luminance(lowContrast.fg), luminance(lowContrast.bg)) >= 4.5);
});

test("code fences meet WCAG AAA on the reference background", () => {
	assert.ok(contrastRatio(luminance(roleColor("mdCodeBlockBorder")), luminance(referenceBg)) >= 7);
});
