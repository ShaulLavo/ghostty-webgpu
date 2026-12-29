<p align="center">
  <img src="https://raw.githubusercontent.com/ShaulLavo/ghostty-webgpu/main/site/public/favicon.svg" width="96" alt="ghostty-webgpu ghost mark" />
</p>
<h1 align="center">ghostty-webgpu</h1>
<p align="center">Ghostty's unpatched terminal core in the browser.</p>
<p align="center">
  <a href="https://github.com/ShaulLavo/ghostty-webgpu/actions/workflows/ci.yml"><img src="https://github.com/ShaulLavo/ghostty-webgpu/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/ghostty-webgpu"><img src="https://img.shields.io/npm/v/ghostty-webgpu" alt="npm version" /></a>
  <a href="https://github.com/ShaulLavo/ghostty-webgpu/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
</p>
<p align="center">
  <a href="https://ghostty.shaulavo.dev/">Live site and demo</a> ·
  <a href="https://ghostty.shaulavo.dev/docs/">Docs</a> ·
  <a href="https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/benchmarks.md">Benchmarks</a> ·
  <a href="https://www.npmjs.com/package/ghostty-webgpu">npm</a>
</p>

[![ghostty-webgpu rendering the ghost demo in a window with Ghost, Matrix and Shell tabs](https://raw.githubusercontent.com/ShaulLavo/ghostty-webgpu/main/docs/images/terminal.webp)](https://ghostty.shaulavo.dev/)

`ghostty-webgpu` compiles Ghostty's unpatched `libghostty-vt` to WebAssembly and pairs it with a Zig frame builder and four browser renderers. GitHub Actions tracks upstream Ghostty weekly, rebuilds `ghostty-vt.wasm` and `bridge.wasm` with Zig 0.17.0, and checks the full test suite before opening a sync PR.

```sh
bun add ghostty-webgpu
```

```ts
import { Terminal } from 'ghostty-webgpu'

const terminal = await Terminal.create()
await terminal.open(document.getElementById('terminal')!)
terminal.onData(({ bytes }) => terminal.write(bytes))
terminal.write('hello from ghostty\r\n')
```

- **One native terminal state.** Upstream `libghostty-vt` owns escape parsing, Unicode cell widths, line wrapping, reflow, selection text, and scrollback. Every renderer reads that same state.
- **Four renderers with automatic fallback.** Canvas 2D paints the first frame immediately while WebGPU or WebGL2 warms up, then swaps in place without flashing. When neither GPU API is available, the terminal falls back to Canvas 2D or DOM.
- **Per-cell damage from Zig.** `bridge.wasm` maintains persistent cell and glyph buffers and reports only dirty byte ranges to WebGPU and WebGL2. An idle screen submits zero GPU work.
- **Worker and pooled execution.** Import `ghostty-webgpu/worker` to run parsing, frame building, and GPU rendering on `OffscreenCanvas`, either one worker per terminal or shared across a `TerminalWorkerPool`.
- **Bytes in, labeled bytes out.** `write()` accepts `Uint8Array` or UTF-8 strings, and `onData()` emits `{ bytes, origin }`. A binary WebSocket PTY needs no string conversion, and callers can separate user keystrokes from terminal replies.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ShaulLavo/ghostty-webgpu/main/docs/assets/architecture.dark.svg">
  <img alt="Bytes from a shell or app pass through the Terminal host into libghostty-vt. Its state feeds the Canvas 2D and DOM renderers directly, and feeds a Zig frame builder that drives the WebGPU and WebGL2 renderers." src="https://raw.githubusercontent.com/ShaulLavo/ghostty-webgpu/main/docs/assets/architecture.light.svg">
</picture>

_Bytes flow through one WebAssembly core. Canvas 2D and DOM read rows directly. WebGPU and WebGL2 receive only changed byte ranges from the Zig frame builder._

## Performance

Measured on 2026-11-24 against xterm.js 6.0.0 with its WebGL addon 0.19.0, ghostty-web 0.4.0, Wraith 0.6.1, and Restty 0.3.0 in headed Chromium 153 on a Linux desktop with an RTX 3060 Ti and an Apple M1 MacBook on AC power. Each machine runs 17 workloads at 1 and 16 terminals for 34 cells per host, verifying identical final screen text across libraries.

| Metric                           | ghostty-webgpu                 | vs. xterm.js 6.0, ghostty-web 0.4, Wraith 0.6.1, Restty 0.3                   |
| -------------------------------- | ------------------------------ | ----------------------------------------------------------------------------- |
| Linux PC CPU (34 cells)          | 26 wins, 5 even, 3 losses      | Median 0.71x whole-browser CPU vs. best competitor                            |
| M1 Mac CPU (34 cells)            | 24 wins, 9 even, 1 loss        | Median 0.77x whole-browser CPU vs. best competitor                            |
| M1 Mac CPU energy (34 cells)     | 20 wins, 4 even, 10 losses     | Median 0.81x vs. best competitor; Wraith leads full-screen redraws            |
| Download size (Brotli + font)    | 269.2 KiB (main, auto backend) | Smaller: xterm.js 84.1, ghostty-web 146.1; larger: Restty 559.3, Wraith 879.0 |
| Cold load (PC / Mac unthrottled) | 80 ms / 101 ms                 | Fast 4G: 823 ms / 861 ms; ghostty-web leads unthrottled (41 / 61 ms)          |

Our strongest leads show up under multi-terminal load and partial updates: `rolling-unicode-logs` at 16 terminals runs at 0.47x PC and 0.50x Mac CPU, `sparse-edits` at 16 terminals runs at 0.45x PC and 0.60x Mac, `repeated-ascii` runs at 0.20x PC and 0.35x Mac, and `write-queue-overload` at 16 terminals runs at 0.40x PC and 0.51x Mac while ghostty-web 0.4.0 crashes.

Competitors still win in specific areas. xterm.js at 84.1 KiB and ghostty-web at 146.1 KiB download less code and paint earlier on Fast 4G than our 269.2 KiB main bundle. Wraith uses less Mac CPU energy on several full-screen redraws such as `opentui-plasma` and `ntcharts-heatmap`, and acknowledges heavy 16-terminal writes faster on Linux because it runs one worker per terminal instead of sharing a 4-worker pool. On 1-terminal `glyph-churn` on Linux, Restty WebGL2 uses less CPU because our rasterizer still draws each unseen glyph twice to detect color glyphs.

<details>
<summary>Benchmark setup and verification</summary>

- **Data and method:** [2026-11-24 results.json](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/benchmarks/2026-11-24/results.json), [method notes](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/benchmarks/2026-11-24/README.md), and the [full benchmark report](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/benchmarks.md).
- **Margins:** Repetition-to-repetition CPU spread was 4% median and 8% at p75, so ratios between 0.90 and 1.10 count as even.
- **Check tables locally:** `node docs/benchmarks/mac-m1-2026-10-10/report.mjs --check` verifies both `docs/benchmarks.md` and the table above against the committed JSON datasets.

</details>

### Correctness

The [2026-10-08 run](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/correctness.md) checks 132 selected `esctest2` methods and 37 local Unicode, grapheme, and byte-delivery cases in headless Chromium 153:

- `ghostty-webgpu` 0.3.20: 167 passed, 2 failed.
- `ghostty-web` 0.4.0: 161 passed, 8 failed.
- `xterm.js` 6.0.0: 126 passed, 43 failed.

Both `ghostty-webgpu` failures reproduce in the pinned upstream Ghostty core. See [versions and reproduction commands](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/correctness.md#reproduce).

## Entry points and guides

- **Main terminal:** `ghostty-webgpu` exports `Terminal`, `TerminalSession`, `GhosttyTerminal`, and `GhosttyRuntime`. Start with [Quick start](https://ghostty.shaulavo.dev/docs/start/quick-start/) or [Connect a real shell](https://ghostty.shaulavo.dev/docs/start/real-shell/).
- **Worker execution:** `ghostty-webgpu/worker` exports worker `Terminal` and `TerminalWorkerPool`. Read [Run in a worker](https://ghostty.shaulavo.dev/docs/guides/workers/).
- **Headless core:** `ghostty-webgpu/core` runs `libghostty-vt` in Node, Bun, or browsers with zero DOM imports.
- [Find in terminal output](https://ghostty.shaulavo.dev/docs/guides/find/) with `ghostty-webgpu/find` or build your own controls with `terminal.search()`.
- **Extensions:** `ghostty-webgpu/hotkeys` attaches Ghostty keybindings via `@shaulavo/hotkeys`.
- **Migrations and tuning:** [From xterm.js](https://ghostty.shaulavo.dev/docs/start/xterm/), [From ghostty-web](https://ghostty.shaulavo.dev/docs/start/ghostty-web/), [Renderers and fallbacks](https://ghostty.shaulavo.dev/docs/guides/renderers/), [Fonts](https://ghostty.shaulavo.dev/docs/guides/fonts/), [Themes](https://ghostty.shaulavo.dev/docs/guides/themes/), [Scrollback](https://ghostty.shaulavo.dev/docs/guides/scrollback/), [Options](https://ghostty.shaulavo.dev/docs/reference/options/), and [Troubleshooting](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/troubleshooting.md).

## How it works

`libghostty-vt` runs inside `ghostty-vt.wasm` and owns the screen, cursor, modes, selection coordinates, and scrollback. The TypeScript `Terminal` host handles container fitting, focus, pointer and keyboard input, OSC 8 links, and URL detection. For WebGPU and WebGL2, the Zig frame builder in `bridge.wasm` tracks dirty rows and emits only changed cell and glyph ranges. Canvas 2D and DOM read rows straight from the core. Read [concepts](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/concepts.md) for the full pipeline and fallback order.

## Status

Pre-1.0 and actively moving. Breaking changes ship in patch releases and are marked in the [changelog](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/CHANGELOG.md).

- **Published on npm:** `ghostty-webgpu@0.3.36` ships built JS, TypeScript declarations, and checked-in `.wasm` files with npm provenance.
- **Tested across browser engines:** CI runs the browser suite in Chromium, Firefox, and WebKit via Playwright.
- **Shipped features:** DEC mode 2026 synchronized output, mode 2027 grapheme clustering, opt-in GSUB ligatures, lazy Unicode 13.0 BiDi, OSC 8 links, URL detection, and an opt-in screen-reader text mirror.
- **Open gaps:** Sixel and Kitty graphics protocols and a formal screen-reader audit remain open work. `canvas2d-pixels` mode remains experimental. See [status and limits](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/status.md).

## Credits, contributing, license

Built on [Ghostty](https://ghostty.org/) and inspired by [ghostty-web](https://github.com/coder/ghostty-web). Not affiliated with the Ghostty project. See [development notes](development.md) to build and test locally.

[MIT license](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/LICENSE). [Third-party notices](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/THIRD_PARTY_NOTICES.md) cover the bundled Ghostty code.
