# Status and limits

ghostty-webgpu is pre-1.0 and experimental. Feature status describes the source checkout. See the [changelog](../CHANGELOG.md) for what shipped in each release.

## Stability

- Breaking changes ship in patch releases. The [changelog](../CHANGELOG.md) marks them "Breaking".
- [Install from npm](use-in-your-app.md). Check the current version with `npm view ghostty-webgpu version`. The checkout can include changes awaiting release.

## Entry points

- `ghostty-webgpu` runs in the browser and exports `Terminal`, `TerminalSession`, `GhosttyTerminal`, and `GhosttyRuntime`.
- `ghostty-webgpu/core` exports only the headless runtime, terminal, and session classes. Its runtime module graph contains no DOM or renderer modules.
- `ghostty-webgpu/worker` runs in the browser and puts the emulator and GPU renderer in a dedicated worker.

`GhosttyRuntime` and `GhosttyTerminal` use no DOM globals. The core tests run under plain Node (`bun run test:unit`). `package.json` declares `engines.node` as `>=20`, and the Node-run scripts (`node --test` and the benchmark verifier) use that range.

## Browser support

CI runs the browser suite in Chromium, Firefox and WebKit. The [packed setup examples](use-in-your-app.md) run in Chromium. These checks do not cover iPhone Safari.

WebGPU needs a secure context and a hardware adapter. Without one, the terminal falls through to WebGL2, Canvas 2D, then the DOM. [Concepts](concepts.md#four-renderers-and-the-order-they-are-tried) shows the order.

## Feature status

- WebGPU, WebGL2, DOM renderers: implemented. Compared with xterm.js in [benchmarks](benchmarks.md) on one Mac.
- Canvas 2D `canvas2d-fill-text`: implemented. This is the Canvas default.
- Canvas 2D `canvas2d-pixels`: experimental. Correctness tests exist. Visual calibration and performance qualification are pending.
- Worker entry: WebGPU and WebGL2 rendering, host-side link providers, and keyboard link discovery are implemented. No Canvas modes. Hotkeys are main-entry only.
- Accessibility: opt-in text mirror and live region (`accessibility: {}`). No screen-reader audit yet.
- Clipboard: OSC 52 writes are denied unless the host sets a `clipboardWrite` policy. OSC 52 reads get no reply.
- Main-thread and worker terminals search retained output. [Find in terminal output](../site/src/content/docs/docs/guides/find.mdx) covers the search commands, events and a copyable find bar.
- Sixel and Kitty images remain unsupported.
- Ligatures: opt-in `ligatures` option; see [optional ligatures](api.md#optional-ligatures).
- VT conformance: 167 of 169 selected cases pass. Full conformance is not claimed. See [correctness](correctness.md).

## Evidence limits

- Benchmarks come from one Apple M1 MacBook, two balanced pairs per row, with an uncalibrated observer. They carry no significance test. [benchmarks.md](benchmarks.md) lists what they do not show.
- The report makes no memory claim. A fair comparison needs a fresh whole-browser session.
- Correctness covers 132 selected esctest2 methods and 37 local cases. It is not the full suite.

## Platform notes for contributors

Rebuilding `ghostty-vt.wasm` needs the Zig version in the pinned Ghostty build.zig.zon. See [development](development.md).
