import type { Color } from "@earendil-works/pi-tui";
import type { ThemeColor } from "@earendil-works/pi-coding-agent";

/** Map footer fields to standard roles from the active Pi theme. */
export const footerTokens = {
	footerPath: "dim",
	footerBranch: "mdLink",
	footerSession: "muted",
	footerInput: "dim",
	footerOutput: "dim",
	footerCacheRead: "dim",
	footerCacheWrite: "dim",
	footerCacheHit: "dim",
	footerCost: "dim",
	footerContext: "muted",
	footerContextNormal: "success",
	footerContextWarning: "warning",
	footerContextCritical: "error",
	footerProvider: "dim",
	footerModel: "accent",
	footerThinking: "muted",
} as const satisfies Record<string, ThemeColor>;

export type FooterRole = keyof typeof footerTokens;

// One sequence across both left-hand rows. Missing fields retain their slots.
const leftFields = [
	"footerPath", "footerBranch", "footerSession", "footerInput", "footerOutput",
	"footerCacheRead", "footerCacheWrite", "footerCacheHit", "footerCost", "footerContext",
] as const satisfies readonly FooterRole[];

const goldenAngle = 180 * (3 - Math.sqrt(5));

export const hueOffsets: Partial<Record<FooterRole, number>> = Object.fromEntries(
	leftFields.map((role, index) => [role, (index * goldenAngle) % 360]),
);

export function rotateFooterColor(
	math: Pick<typeof import("@earendil-works/pi-tui"), "colorToOklch" | "oklchColor">,
	base: Color, degrees: number,
): Color {
	const { l, c, h } = math.colorToOklch(base);
	if (!degrees || c < 0.015 || !Number.isFinite(h)) return base;
	return math.oklchColor(l, c, (h + degrees) % 360);
}
