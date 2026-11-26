import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sep } from "node:path";
import { footerTokens } from "../extensions/pi-appearance/footer-colors.ts";
import { compactDirectory, colorNativeFooter, decorateFooterRender, firstForeground, plainFooterLine } from "../extensions/pi-appearance/footer-render.ts";

test("footer roles use standard theme tokens", () => {
	assert.equal(footerTokens.footerPath, "dim");
	assert.equal(footerTokens.footerProvider, "dim");
	assert.equal(footerTokens.footerModel, "accent");
	assert.equal(footerTokens.footerThinking, "muted");
	assert.equal(footerTokens.footerContextNormal, "success");
	assert.equal(footerTokens.footerContextWarning, "warning");
	assert.equal(footerTokens.footerContextCritical, "error");
});

test("bundled theme provides the native roles without extension-specific vars", () => {
	const theme = JSON.parse(readFileSync(new URL("../themes/artiga-2027v0-dark.json", import.meta.url), "utf8"));
	for (const token of Object.values(footerTokens)) assert.ok(Object.hasOwn(theme.colors, token));
	assert.ok(Object.keys(theme.vars).every(key => !key.startsWith("footer")));
});

test("fish-style display preserves roots, dot prefixes, graphemes and the leaf", () => {
	assert.equal(compactDirectory("~/dev/personal/pi-extensions/pi-appearance", "/"), "~/d/p/p/pi-appearance");
	assert.equal(compactDirectory("/.config/e\u0301xample/project/", "/"), "/.c/e\u0301/project/");
	assert.equal(compactDirectory("C:\\Users\\demo\\project", "\\"), "C:\\U\\d\\project");
});

test("only a complete first-row path changes, leaving controls and other rows intact", () => {
	const cwd = ["~", "dev", "projects", "sample"].join(sep);
	const proto = { render: () => [esc(2) + cwd + reset + " (main)", cwd] };
	decorateFooterRender(proto, lines => lines, () => cwd);
	assert.deepEqual(proto.render(80), [esc(2) + ["~", "d", "p", "sample"].join(sep) + reset + " (main)", cwd]);
});

const esc = (sgr) => `\x1b[${sgr}m`;
const dim = esc("38;5;244");
const reset = esc(39);
const labels = {
	cwd: "~/demo 📦", branch: "main", session: "Session (one)", model: "router", provider: "provider",
	thinking: "medium", routed: { model: "actual-model", thinking: "high" },
};
const colors = {
	footerBranch: esc(36), footerSession: esc(37), footerCost: esc(97), footerModel: esc(35), footerProvider: esc(34),
	footerThinking: esc(94), footerInput: esc(96), footerOutput: esc(93), footerCacheRead: esc(32), footerCacheWrite: esc(34), footerCacheHit: esc(90), footerContext: esc(37), footerContextNormal: esc(32), footerContextWarning: esc(33), footerContextCritical: esc(31),
};
const getForeground = (role) => colors[role];

test("native footer retains every visible field, ANSI flag, status and row while adding color", () => {
	const stock = [
		`${dim}~/demo 📦 (main) • Session (one)${reset}`,
		`${dim}↑1.0k ↓15 R700 W20 CH40.0% $0.000 (sub) ${esc(91)}95.3%/272k (auto)${reset} • ${esc(1)}xp${esc(22)}  NEW${reset}${dim}      (provider) router • medium → actual-model • high • future-state${reset}`,
		`${esc(32)}CI ✓${reset}`,
		"another native row we don't know about",
	];
	const calls = [];
	const original = function (width) { calls.push([this, width]); return stock; };
	const prototype = { render: original };
	const instance = Object.create(prototype);
	const restore = decorateFooterRender(prototype, (lines) => colorNativeFooter(lines, labels, getForeground));
	const colored = instance.render(92);
	assert.deepEqual(calls, [[instance, 92]]);
	assert.notEqual(colored, stock);
	assert.deepEqual(colored.map(plainFooterLine), stock.map(plainFooterLine));
	assert.deepEqual(colored.slice(2), stock.slice(2));
	assert.ok(colored[0].includes(`${colors.footerBranch}(main)${dim}`));
	for (const [role, value] of Object.entries({ footerInput: "↑1.0k", footerOutput: "↓15", footerCacheRead: "R700", footerCacheWrite: "W20", footerCacheHit: "CH40.0%" })) {
		assert.ok(colored[1].includes(colors[role] + value));
	}
	assert.ok(colored[1].includes(`${colors.footerCost}$0.000 (sub)${dim}`));
	assert.ok(colored[1].includes(`${colors.footerContextCritical}95.3%${esc(91)}${colors.footerContext}/272k (auto)${esc(91)}`));
	assert.ok(colored[1].includes(`${esc(1)}xp${esc(22)}`));
	assert.ok(colored[1].includes(`${colors.footerProvider}(provider)${dim}`));
	assert.ok(colored[1].includes(`${colors.footerModel}actual-model${dim}`));
	assert.ok(colored[1].includes(`${colors.footerThinking}• high${dim} • future-state${reset}`));
	restore();
	assert.equal(instance.render, original);
	assert.equal(instance.render(92), stock);
});

test("the native adapter rejects any change other than additional foreground controls", () => {
	const stock = [`${dim}~/work${reset}`, `${esc(1)}0.0%/272k${esc(22)}  model`, "status"];
	for (const badDecorator of [
		(lines) => lines.slice(0, 2),
		(lines) => [...lines.slice(0, 2), "changed status"],
		(lines) => [lines[0], plainFooterLine(lines[1]), lines[2]],
		(lines) => [lines[0], `${esc(44)}${lines[1]}`, lines[2]],
		(lines) => [lines[0], lines[1].replace(esc(22), "") + esc(22), lines[2]],
		(lines) => [lines[0], lines[1], ,],
		(lines) => { lines[0] = "changed in place"; return lines; },
		() => { throw new Error("incompatible renderer"); },
	]) {
		const prototype = { render: () => stock };
		decorateFooterRender(prototype, badDecorator);
		assert.equal(prototype.render(20), stock);
	}
});

test("native truncation, compaction marker, and unknown layouts remain as Pi emitted them", () => {
	const narrow = [`${dim}~/demo...${reset}`, `${dim}?/272k (auto)  rou${reset}`];
	assert.deepEqual(colorNativeFooter(narrow, labels, getForeground).map(plainFooterLine), narrow.map(plainFooterLine));
	assert.ok(colorNativeFooter(narrow, labels, getForeground)[1].includes(`${colors.footerModel}rou${dim}`));
	const unknown = [`${dim}native hint${reset}`, "a new footer structure", "status"];
	assert.equal(colorNativeFooter(unknown, labels, getForeground), unknown);
	assert.equal(colorNativeFooter(unknown.slice(0, 1), labels, getForeground)[0], unknown[0]);
});

test("native foreground is restored across mixed controls and context thresholds", () => {
	for (const [percent, role] of [["70.0", "footerContextNormal"], ["70.1", "footerContextWarning"], ["90.0", "footerContextWarning"], ["90.1", "footerContextCritical"]]) {
		const stock = ["hint", `${dim}${percent.slice(0, 2)}${esc("48;2;31;32;33")}${esc("22;91")}${percent.slice(2)}%/272k${reset}`];
		const colored = colorNativeFooter(stock, labels, getForeground);
		assert.deepEqual(colored.map(plainFooterLine), stock.map(plainFooterLine));
		assert.ok(colored[1].includes(`${colors[role]}${percent.slice(0, 2)}`));
		assert.ok(colored[1].includes(`${esc("48;2;31;32;33")}${esc("22;91")}${colors[role]}${percent.slice(2)}%${esc(91)}`));
	}
	const rounded = ["hint", `${dim}90.0%/272k${reset}`];
	assert.ok(colorNativeFooter(rounded, { ...labels, contextPercent: 90.04 }, getForeground)[1]
		.includes(`${colors.footerContextCritical}90.0%`));
	assert.equal(firstForeground(`${esc(2)}${dim}x${esc("22;39")}`), dim);
	assert.equal(firstForeground(`${esc("38;2;204;187;255")}x${reset}`), esc("38;2;204;187;255"));
	assert.equal(firstForeground("x"), undefined);
});
