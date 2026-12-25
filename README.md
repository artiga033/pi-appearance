# pi-appearance

My personally preferred Pi appearance.

The extension styles chat Markdown, adds color to the native footer, and renders a one-line per-request stats row after each provider request. It works with the active theme. The package also includes an optional dark theme, `artiga-2027v0-dark`, with lavender accents and light yellow-green secondary text. Normal text and unboxed chat areas inherit the terminal defaults. User messages, custom messages, and tool panels use the background colors from [Pi’s built-in dark theme](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/modes/interactive/theme/dark.json).

## Install from Git

```sh
pi install git:github.com/artiga033/pi-appearance
```

Use `pi install -l git:github.com/artiga033/pi-appearance` to install only for the current project. Installing makes the theme available without selecting it. To use it, choose `artiga-2027v0-dark` in `/settings`; otherwise the extension uses your existing theme.

## Markdown

Inline code in sent user messages, assistant replies (including visible thinking blocks), expanded branch and compaction summaries, and default custom messages uses colors derived from the active theme. User and custom messages use their respective text and background colors. Third-party message renderers keep their own styles. Assistant replies and thinking blocks also get a derived bold text color. The input editor is unchanged. Inline code gets a tinted background; plain text and fenced code blocks are unchanged.

## Footer

Pi renders the footer first. The first line abbreviates parent directory names to their first character, keeping the last directory in full (for example, `~/dev/projects/sample` becomes `~/d/p/sample`). Paths already truncated by Pi are left alone. The extension adds foreground colors to recognized fields and checks that the text, spacing, and original terminal controls remain intact. Unknown fields and extension status lines are preserved.

When `pi-usage` sets its selected-provider status (for example `xiaomi:¥5.39`) and the footer shows the same provider in parentheses (for example `(xiaomi) mimo-v2.6-pro`), the value is moved into the provider label (`(xiaomi:¥5.39) mimo-v2.6-pro`) and `pi-usage` is removed from the third status line. Other extensions' status entries continue to render on the third line; the move is skipped when the footer layout does not leave enough room.

| Field | Color |
| --- | --- |
| Path, branch, session | Active `muted` rotated by 0°, one golden angle (~137.5°), and two golden angles (~275.0°), respectively. |
| Provider | `dim` |
| Model, thinking level | `accent`, `muted`, respectively |
| Input, output, cache reads, writes, hit rate, cost, and context capacity | Continue the first row’s golden-angle sequence, starting with input at +52.5°. Missing fields keep their slots; near-neutral base colors remain neutral. |
| Context usage percentage | `success` up to 70%, `warning` above 70%, `error` above 90%. Unknown usage is not marked as success. |

These thresholds affect display only, not automatic compaction. The extension does not read theme files or require custom theme variables.

## Request stats

Each provider request persists a custom session entry (`pi-appearance:request-stats`) and renders a single unboxed stats line immediately after the request’s assistant output (before tool results). Requests that fail, hit rate limits, or abort without producing an assistant message also record a row. Compaction runs also append a row directly after the compaction block, labeled `compact` (built-in) or `compact (ext)` (extension-provided), showing wall-clock duration, token/cache usage, and cost while omitting streaming-only metrics (`tok/s`, `TTFT`, `stall`). Entries never enter LLM context, survive session resume and `/tree` branch switches, and are carried in session exports.

Fields follow Pi’s footer notation:

- **Status** (`error`, `error 429`, `aborted`, `length`): shown only for non-normal outcomes, highlighted with `error` or `warning`.
- **Model** (`provider/model`): dynamically shown only when it differs from the currently selected model.
- **Timing & speed**: generation TPS (excluding TTFT and inference stalls; `— tok/s` when too short or bursty to time reliably), TTFT, total wall-clock duration, and stalls (`stall <duration>×<count>`).
- **Usage & cost**: `↑` input, `↓` output, `R` cache read, `W` cache write, `CH` cache hit rate, and the single-request cost (omitted for unpriced models).
- **HTTP failures**: failed HTTP attempt count (`<n>✗`), omitted when zero.

Field colors rotate from the active `dim` color in OKLCH by the golden angle across fixed field slots (gently tinted when `dim` is near-neutral), so omitted fields never shift the colors of remaining fields. Each line is prefixed with `╰─ ` in `muted`, aligns with Pi’s `outputPad`, and trims lower-priority fields on narrow terminals to stay strictly on one line.

## Local development

From the repository root, load either resource independently:

```sh
# Extension only, with the active theme
pi --no-session -e ./extensions/pi-appearance/index.ts

# Theme only, with native rendering
pi --no-session --theme ./themes/artiga-2027v0-dark.json --use-theme artiga-2027v0-dark
```

The bundled theme requires a Pi version that supports OKLCH. The extension uses internal TUI hooks for message styling and footer decoration; if a hook is unavailable, that component keeps its native rendering.
