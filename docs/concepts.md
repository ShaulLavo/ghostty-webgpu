# How ghostty-webgpu works

This page explains where terminal state lives, how a frame reaches the screen, and why the library has four renderers. It is background, not a procedure. For tasks, use the [guides](https://ghostty.shaulavo.dev/docs/).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture.dark.svg">
  <img alt="Bytes from a shell or app pass through the Terminal host into libghostty-vt. Its state feeds the Canvas 2D and DOM renderers directly, and feeds a Zig frame builder that drives the WebGPU and WebGL2 renderers." src="assets/architecture.light.svg">
</picture>

Read the diagram left to right. Only the purple boxes know what the terminal contains. Everything else asks them.

## One terminal state

Ghostty's `libghostty-vt` parses the byte stream and owns the active screen, cursor, modes, and scrollback. The library compiles it to WebAssembly from an official upstream revision without patches. [ADR 001](adr/001-unpatched-pinned-ghostty-core.md) records why. `ghostty-vt.provenance.json` records the revision, compiler, and build recipe.

Four classes expose that state at different depths.

- `GhosttyRuntime` (browser or Node): loads the wasm core.
- `GhosttyTerminal` (browser or Node): headless reads and writes of one terminal.
- `TerminalSession` (browser or Node): the native session model, with selection and events.
- `Terminal` (the page, or a page host around a worker): the DOM host, with fitting, focus, input, links, and a renderer.

Selection, `readLines`, accessibility text, and every renderer read the same native state. That is why a resize or a renderer switch never loses the screen. Import the three headless classes from `ghostty-webgpu/core` when the consumer must not load any DOM or renderer modules.

## From bytes to pixels

`write()` changes emulator state at once. Painting is separate and follows a scheduler. The core records damage, the rows and cells that changed, and the renderer uses it to decide what to repaint.

- **WebGPU and WebGL2** use a frame builder written in Zig and shipped as `bridge.wasm`. It keeps persistent cell and glyph records for the whole viewport. JavaScript rasterizes any glyph the browser font has not drawn yet, then uploads only the changed byte ranges. Both GPU backends reuse physical rows on full-viewport scrolls and move them on screen through shader row offsets. WebGPU disables this reuse when the glyph buffer needs multiple draw batches.
- **Canvas 2D and the DOM** read rows straight from the core and repaint changed rows with their own reuse strategies.

A resize, font change, palette change, or lost GPU resource can need a full repaint. `onFrame` reports accepted row changes. Identical GPU records can reuse the current image without another submission.

Two reads answer different questions. `readLines` reads live native state, which can be ahead of the screen. `visibleLines` reads the last accepted displayed viewport, which is what the user sees. See [damage tracking](https://ghostty.shaulavo.dev/docs/concepts/damage-tracking/) for observers.

## Four renderers and the order they are tried

One renderer cannot cover every browser. WebGPU and WebGL2 draw on the GPU, Canvas 2D needs neither, and the DOM works anywhere text does. `Terminal.create()` tries them in order and falls to the next on a capability failure.

```mermaid
flowchart TD
  start["Terminal.open()"] --> mode{"rendererMode?"}
  mode -- "canvas2d-*" --> explicit["CanvasTerminalRenderer"]
  mode -- "auto / webgpu / webgl2" --> pres{"presentation?"}
  pres -- "frame (default)" --> cfirst["Canvas2D first paint"]
  cfirst -- "GPU starts asynchronously" --> gpu{"rendererMode?"}
  pres -- "immediate" --> gpu
  gpu -- "webgpu" --> forcedgpu["WebGPU (any adapter)"]
  gpu -- "webgl2" --> forcedgl["WebGL2"]
  gpu -- "auto" --> linux{"Desktop Linux, or<br/>presentation: immediate?"}
  linux -- yes --> webgl1["WebGL2"]
  webgl1 -- unavailable --> webgpu1["Hardware WebGPU"]
  linux -- no --> webgpu2["Hardware WebGPU"]
  webgpu2 -- unavailable --> webgl2["WebGL2"]
  forcedgpu -- unavailable --> canvas["CanvasTerminalRenderer"]
  forcedgl -- unavailable --> canvas
  webgpu1 -- unavailable --> canvas
  webgl2 -- unavailable --> canvas
  canvas -- unavailable --> dom["DomTerminalRenderer"]
```

Automatic selection skips software WebGPU adapters. `backend` is an option of the worker entry only, and an explicit `backend: 'webgpu'` there accepts any adapter. The main entry has no `backend` option. It takes `rendererMode` or a `rendererFactory`. After a lost WebGL context, the main entry follows the remaining order. The order lives in `src/render/shared/backend-order.ts` and `src/render/shared/selector.ts`. Desktop Linux tries WebGL2 first because it measured lower CPU work there ([changelog 0.3.22](https://github.com/ShaulLavo/fregat/blob/main/packages/ghostty-webgpu/CHANGELOG.md)).

In the main entry, frame presentation can begin on Canvas 2D while the GPU starts. If the pixel
compositor cannot be loaded, those first frames are drawn with `fillText`. The terminal swaps in the GPU canvas after its first draw. A forced GPU mode uses the
same handoff and keeps Canvas if the named renderer is unavailable.

The GPU start waits until the browser reports the terminal on screen. A terminal opened in a
hidden, clipped, zero-size or detached element stays on Canvas and creates no GPU context or
device. After it is shown, the next Canvas paint has the current text and the GPU starts after
that. `prepareSurface()` finishes the picture under a cover, before the terminal is revealed.
Hiding the page or releasing the surface before the start holds it back in the same way. A GPU
renderer that has already started is kept while the terminal is hidden.

WebGL2 startup hands all four shaders to the browser together and waits for them without
stopping the page. Reading a result early would stop it until that shader had compiled. If
the browser has not reported an end after five seconds, or its fence fails, the terminal
reads the result directly, so the wait always ends. Canvas keeps drawing during the wait,
and the first GPU frame takes over the font, theme, size, selection and cursor of that
moment. If the terminal or its document closes, or it moves to another document, loses its
context or fails to compile a shader meanwhile, the unfinished context is given back. An
`open()` that is still waiting rejects with an `AbortError` when its document closes.

## The worker entry

`ghostty-webgpu/worker` puts the wasm core, the frame builder, and a GPU renderer in a dedicated worker. The DOM host stays on the page and owns focus, pointer input, and layout. Operations that need the worker's answer return promises. The worker supports WebGPU and WebGL2. It has no Canvas modes. Link providers run on the page against owned native row snapshots, including keyboard link discovery. The page keeps a text copy of the displayed rows; the worker sends only the rows whose characters changed, as text plus one blank bit per cell, and the page builds per-cell strings only when a reader asks for them. See [status](status.md) and the [worker guide](https://ghostty.shaulavo.dev/docs/guides/workers/).

## Where to go next

- [API behavior reference](api.md) for the exact rules of frames, scrollback, geometry, and extensions.
- [Status and limits](status.md) for what is solid and what is not.
- [Terminal comparison benchmarks](benchmarks.md) for the CPU numbers.
