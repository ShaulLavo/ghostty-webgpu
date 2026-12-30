# Troubleshooting

Find your symptom, check the cause, apply the fix. Each entry names the source that backs it.

## The terminal is blank or has no rows

**Cause.** The host element has no size. The fitter returns no grid when the host's content box is zero wide or zero tall, after padding and scrollbar width (`src/dom/fit.ts`). A flex child often reports zero height.

**Fix.** Give the host a height and width before you call `open()`. In a flex layout, add `min-height: 0` to the child so its parent sets the size.

```html
<div id="terminal" style="height: 20rem; width: 100%"></div>
```

## The browser fails to load a `.wasm` file

Open the failing URL in the network panel. Check the response body as well as the status. A missing file may return the app's HTML with HTTP 200. Serve Wasm as `application/wasm` for streaming compilation. A valid binary can still load through the byte fallback with a different MIME type.

Check the [build output and asset paths](use-in-your-app.md#ship-the-wasm-files). If the worker fails, check its module and imported chunks for 404s, HTML responses and incorrect JavaScript MIME types. Use files from the same package version. Check the browser console for Content Security Policy errors. The browser may only report an opaque worker startup event to the page.

## You do not know which renderer is running

**Cause.** `Terminal.create()` picks a renderer for the browser and falls through on failure. WebGPU needs a hardware adapter, and desktop Linux tries WebGL2 first.

**Fix.** Read `terminal.diagnostics.rendererBackend` after `open()`. It is `'webgpu'`, `'webgl2'`, `'canvas2d'`, or `'dom'`. To change the choice, read [the renderer order](concepts.md#four-renderers-and-the-order-they-are-tried) and the [renderers guide](https://ghostty.shaulavo.dev/docs/guides/renderers/).

## Typing shows nothing

**Cause.** The terminal does not echo. `onData` emits an event whose `bytes` a PTY expects, and a shell echoes them back. With no PTY, nothing writes the keys to the screen. The terminal also needs focus.

**Fix.** Call `terminal.focus()` after `open()`. Send `onData` event bytes to your PTY and `write()` its output back. For a quick local check, write the bytes back yourself, as the [first-terminal tutorial](https://ghostty.shaulavo.dev/docs/start/quick-start/) does.

## A ZWJ emoji takes four or eight cells

**Cause.** Grapheme clustering is terminal mode 2027, and it is off by default. In that state Ghostty counts each codepoint of a ZWJ sequence.

**Fix.** Have the program write `\x1b[?2027h` to turn it on. `\x1b[?2027l` restores the default. See [ZWJ emoji and grapheme widths](integration.md#zwj-emoji-and-grapheme-widths).

## A program's clipboard write does nothing

**Cause.** The terminal denies OSC 52 clipboard writes unless the host sets a policy. OSC 52 reads receive no reply.

**Fix.** Pass a `clipboardWrite` policy to `Terminal.create()`. The policy returns a result such as `'denied'`, or a decision with a `completion` promise (`src/dom/clipboard.ts`). The [options reference](https://ghostty.shaulavo.dev/docs/reference/options/) lists it.

## Scrollback keeps fewer rows than `scrollbackLimit`

**Cause.** Ghostty prunes whole pages, not single rows. The retained count can fall below the limit. Small values, including zero, can keep more rows than set, because the budget always allows one standard page.

**Fix.** Read the real count with `lineCount()` instead of assuming the limit. The rules are in [scrollback retention](api.md#scrollback-retention).

## Drawing on `terminal.canvas` disappears

**Cause.** The renderer owns `terminal.canvas` and its 2D context. Drawing into it is unsupported, and the next frame overwrites it.

**Fix.** Draw overlays on a separate canvas or DOM element placed over the terminal. See [canvas and link cursors](api.md#canvas-and-link-cursors).

## Firefox stops drawing for ten seconds

**Cause.** A fault in Firefox 124 to 161, which includes 153 ESR. When a worker terminal closes right after it drew a frame, Firefox can wait 10 seconds for a canvas that is already gone. It draws nothing in any window meanwhile, and a second late frame adds another 10 seconds. A worker terminal that opens in that time appears only afterwards.

**Fix.** Update to Firefox 162 or later, which repaired it in bugs [2093088](https://bugzilla.mozilla.org/show_bug.cgi?id=2093088) and [2093090](https://bugzilla.mozilla.org/show_bug.cgi?id=2093090). Firefox 153 ESR has no repair yet.

## Still stuck

Search the [issues](https://github.com/ShaulLavo/fregat/issues). When you file one, include the version from `package.json`, the browser, `terminal.diagnostics.rendererBackend`, and a minimal reproduction.
