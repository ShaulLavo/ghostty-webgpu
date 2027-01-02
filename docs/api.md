# Terminal API and rendering

This page states the behavior that type signatures do not show: execution modes, frames, scrollback, geometry, and extensions. Signatures are in the [generated API reference](https://ghostty.shaulavo.dev/docs/reference/api/). For PTY wiring, read [browser integration](integration.md).

## execution conventions

`TerminalApi<'sync'>` describes this main-thread entry. `TerminalApi<'async'>` describes the
worker return convention: authoritative operations return promises with the same arguments.
The default `TerminalApi` accepts both conventions for await-style common callers. Host DOM,
subscriptions, focus and displayed text stay synchronous; `open()` and `focusNextLink()` already
return promises in the main entry.

## data events and synchronous replies

`onData(listener)` delivers `{ bytes, origin }`. `bytes` is an owned `Uint8Array` suitable for
forwarding to a PTY. The origin identifies what produced the bytes.

- `input` covers typing, pasting, mouse reports and `sendInput`.
- `reply` covers focus reports and answers to terminal queries such as a device-status request.

A program that enables mode 2031 gets one `reply` each time `setColorScheme()` or `setAppearance()`
changes the color scheme. Setting the same scheme again sends nothing.

On the main thread, `write()` parses synchronously and emits a query reply through `onData` before
that `write()` returns. Observers can therefore reenter terminal operations. Worker calls
return promises, but the worker's native session applies the same origin labels.

Write only `origin: 'input'` back to the terminal, for example in a local echo. Some replies read as
a new query, so a listener that writes every reply back can loop forever and freeze the page.

A main-thread listener can change the state it was told about. When a `selection`, `scroll`,
`resize` or `appearance` listener does so, the listeners and extension handlers after it receive
the new state, not the one that started the round. They also ran once for the nested change.

`key()` encodes a physical key and its action, modifiers, and text in the current terminal mode.
`sendInput()` sends text or bytes, and `paste()` applies the current bracketed paste mode. The
main and worker entries apply queued output before encoding programmatic input.

To make a terminal read-only, pass `inputHooks: { inputDisabled: () => readOnly }` to
`Terminal.create()` on either entry. The terminal checks the predicate on the page, so you can
change `readOnly` without reopening it. While it returns true, typing, IME commits, mouse reports
and paste send no new input. A press already sent can still get its release. Selection, Copy
and local history scrolling keep working. On the alternate screen, scrolling sends no arrow keys.
The touch menu offers only Copy when there is a selection and stays closed otherwise.

While input is disabled, `key()`, `paste()`, `sendInput()` and `sendGeneratedInput()` return
empty bytes except for key releases. If you forward keys with `key()` or `sendGeneratedInput()`,
send a release only for a press you sent to the program. Releases go through while input is
off, so forwarding a release for a blocked press can give the program an unmatched key event.
Output, focus reports and replies to terminal queries still work.

Call `reset()` before starting a different program in the same terminal. Reset discards pending
touch or hotkey clipboard reads and clicks waiting on link resolution. The browser may still
show a permission prompt. A reset sequence from the program (RIS or DECSTR) keeps the same
input target and preserves an in-progress IME composition.

On the main entry, an input owner can save `const current = connection.capture()` on its
`connectInput()` connection. Check `connection.disabled` before reading the clipboard and
`current()` before sending the result. A capture becomes invalid after `reset()`, disconnection
or retirement of the terminal's presentation. Moving focus or pausing input leaves it valid.

In Kitty keyboard mode, keep `code` at the physical position and set `text` to the character
typed. For example, Dvorak Ctrl+C has `code: 'KeyI'` and `text: 'c'`. Ghostty reports C as the
main key and I as the base layout key when requested. Supply `unshiftedText` when the character
alone is ambiguous, such as `'é'` for French Shift+2. Browser input uses the keyboard layout map
when available. If neither the event nor the map identifies the character, the US position is
the fallback. Legacy encoding ignores `unshiftedText`.

When handling a browser key before the terminal sees it, import these functions from `ghostty-webgpu`:

- `terminalKeyCode(event)` returns the code to pass to `key()`. For example, Colemak Backspace on
  Caps Lock gives `Backspace`, and keypad 4 with Num Lock off gives `NumpadLeft`. An empty
  `event.code` stays empty so a soft keyboard can deliver the edit through an input event.
- `keyLetter(event)` returns the uppercase shortcut letter or `undefined`. On Dvorak, V is on
  the period key, so test `keyLetter(event) === 'V'` for paste. It uses the browser's `keyCode`
  and falls back to the physical letter key only for a missing code (0) or composition (229).

An external menu can call `selectAll()`, `selectRange()`, or `selectLines()` in its click handler.
Selection survives the menu click and focus change. A primary click inside the terminal can clear it.

```ts
terminal.onData(({ bytes, origin }) => {
  socket.send(bytes)
  if (origin === 'reply') console.debug('terminal reply or focus report')
})
```

## headless core entry

Import `GhosttyRuntime`, `GhosttyTerminal` and `TerminalSession` from `ghostty-webgpu/core` when
an application needs terminal state without a DOM host. The core entry's runtime module graph
contains no DOM or renderer modules. The package root still exports these classes, but its graph
also includes the DOM terminal and built-in renderers.

```ts
import { GhosttyRuntime } from 'ghostty-webgpu/core'

const runtime = await GhosttyRuntime.create()
const terminal = runtime.createTerminal({ columns: 80, rows: 24 })
terminal.write('headless\r\n')
console.log(terminal.readLines(0, 1))
terminal.dispose()
runtime.dispose()
```

## terminal state snapshots

`serializeState()` on `GhosttyTerminal`, `TerminalSession` or an open main-thread `Terminal` returns
the native terminal state as a `Uint8Array`. It includes both screens and their scrollback, the
cursor and saved cursor, modes and saved modes, the scrolling region, tabstops, charsets,
per-screen Kitty keyboard stacks, colors, default cursor style, scrollback budgets, cell size,
title and working directory. Pass the bytes as `state` to `createTerminal()`, `TerminalSession.create()` or
`Terminal.create()`. Explicit settings such as `columns` or a session `theme` override the saved
values.

### Mounting a saved terminal

Pause delivery and take the snapshot after `write()` returns or all outstanding `writeBatched()`
promises succeed. Record the stream position at that point, before sending any more bytes.
Keep later output in order while the view opens. Resume with the first byte after that position.
Neither parsing nor capture waits for a frame. Hidden tabs can still parse output, though browsers
may delay the timers that drain batched writes or suspend a tab entirely.

```ts
const state = terminal.serializeState()
const view = await Terminal.create({ state, autoFit: false })
view.onData(({ bytes, origin }) => {
  if (origin === 'input') sendInput(bytes)
})
await view.open(container)
```

Here the source owns PTY replies. Filtering `origin: 'reply'` also drops the view's focus reports,
which use the same origin as query answers. To resync, create a fresh view and dispose the one it
replaces. The worker entry does not support snapshots.

By default `open()` fits the grid to the container. Set `autoFit: false` to keep the saved columns
and rows even when the host changes size. Fonts, pixel ratio and cell measurements remain local.
During [synchronized output](#synchronized-output), a fixed grid waits until release to update
the native cell measurements. An explicit grid resize still ends the hold.

On a fixed grid, `Terminal.create()` and `setAppearance()` honor each explicit `cellWidth`,
`cellHeight` or `pixelRatio` even when you change the font in the same call or repeat a saved
value. While a measurement is pending, the latest successful request for each field wins.
The view measures the rest using the latest font and local display. Once that update finishes,
a later font change measures the cells afresh.

A snapshot taken during synchronized output carries the hold and live parser state. It omits the
previously displayed frame. Register `onText` before opening the new view and keep delivering
output. Wait for its first submission after the hold ends before revealing the view.

### Snapshot contents and deferrals

- Restoring replays no output, so it never answers an old query or rings the bell again.
  Later changes such as fitting the container can generate new reports.
- Every terminal tracks its unfinished input in one native buffer, which `clear()` reads too: 4
  bytes by default, enough for a split UTF-8 character or a short CSI. Create the source with
  `serializable: true` to track up to 4 KiB, so most escape sequences can be cut. The pending bytes
  travel in the snapshot: write the bytes that arrive after `serializeState()` to the restored
  terminal and the sequence completes there exactly once.
- When it can't cut at this point in the stream, `serializeState()` throws
  `SerializeStateDeferredError`, a `GhosttyError` whose `reason` says why:
  - `'reentrant'`: called while the terminal is `busy`, inside a write, resize, reset or mode
    change or a callback one fires, such as `bell` or a clipboard policy.
  - `'unfinished-sequence'`: the unfinished input is longer than the terminal tracks.
  - `'custom-osc'`: a custom OSC the source subscribes to is unfinished, so its `customOSC` event
    fires exactly once, on the source.
  - `'pending-clear'` on a session or DOM terminal means a clear is waiting for a sequence to end.
  - `'pending-write'` on a DOM terminal means a batched write is queued or active. Capture leaves
    the queue alone. Await the writes and retry.

  For unfinished input, retry after the next write. Any other error is a real failure.

- A callback that throws during a write ends the write there and aborts the escape sequence it was
  in, as CAN does, so the next write starts between sequences and a snapshot can cut right away.
- A callback can't write into its own terminal while that terminal's write is still parsing:
  `write()`, `writeThroughGround()`, `clear()` and `tryClear()` throw a `GhosttyError` with operation
  `'terminal.reentry'`. Queue the write, for example with `queueMicrotask`, until the outer write
  returns. Writing into a different terminal is fine. `TerminalSession` already refuses every
  operation during its writes and delivers its events after them.

- Not carried: the selection, the viewport scroll position, and the history behind
  `workingDirectoryAt()`, which answers only the current directory after a restore.
- The format is versioned by the wasm build. Bytes from another build or format version throw a
  `GhosttyError` instead of restoring.

```ts
const session = await TerminalSession.create({ serializable: true })
// Retry when this throws SerializeStateDeferredError; surface anything else.
const state = session.serializeState()
const view = runtime.createTerminal({ state })
pty.onData((bytes) => {
  session.write(bytes)
  view.write(bytes)
})
```

## batched output

`writeBatched(data, { signal })` is an opt-in asynchronous producer path in both entries. It copies
strings as UTF-8 and copies caller-owned byte arrays, then returns a promise when that write has
finished native parsing. The acknowledgement does not mean that output has been submitted or
presented. Await it before using an authoritative read as a read-after-write barrier for that
batched write. Synchronous `write()` keeps its existing immediate parse and read-after-write
behavior.

```ts
const parsed = terminal.writeBatched(output)
await parsed
const rows = await terminal.readLines(0, 24)
```

`pendingWriteBytes` reports queued bytes plus worker writes waiting for their parse
acknowledgement. `writeQueue.maxBytes` bounds that total and defaults to 8 MiB. A write that would
exceed the bound rejects without entering the queue, giving the producer a point at which to pause
input. `writeQueue.timeBudgetMs` defaults to 12 ms. The queue yields to a timer after that budget,
checked between writes; one large write can take longer. The first batched output after user input
runs immediately when no older output is queued.

An abort signal cancels its write only while that write is still queued. Active and completed writes
are unaffected. Terminal disposal rejects queued and unacknowledged writes and releases their byte
charges. Ordinary `write`, `writeln`, `writeAndReadGeometry`, reset, appearance changes and fitted
resizes that change the native grid flush older batched writes first, preserving stream order.
Worker batched writes transfer the queue's owned buffers to the worker. Caller-owned buffers
remain attached and unchanged.

## Proposing a grid

Pass a callback as `autoFit` on a main-thread terminal with a built-in renderer when another
party decides the grid. The callback receives `{ cols, rows }`. It can ignore the offer, accept
it immediately or wait for an ordered resize. Apply the accepted size with
`terminal.setAppearance({ grid: { columns: cols, rows } })` before writing the output that uses it.

The first measurable size arrives while the terminal is open, before `open()` resolves when
space is available. Each distinct change in capacity produces another offer. The renderer uses
the local font, padding, scrollbar and pixel ratio while preserving native rows, columns and cell
dimensions. Mouse reports use the native pixel dimensions reported to the application.
Selection and link hit testing use the displayed cells. Read `submittedFrame.grid` for displayed measurements. `geometry()` describes the
emulator. Measuring alone never drains queued writes, ends synchronized output or answers a query.
`onResize` still reports applied grid changes. A callback failure goes to the error event.

Automatic fitting remains the default. With `autoFit: false` the terminal keeps its configured
columns and rows and updates native cell measurements for local fonts.

## Moving a live terminal

Use `await terminal.moveTo(parent, { signal })` with automatic fitting or a fit callback and the
built-in main-thread renderer. With a fit callback, the first preparation rechecks the destination
after the current turn. It offers the measured size while the host is still covered. If you accept
synchronously, preparation draws the accepted grid before reporting 'ready', even when clipped.
Staging and failed moves produce no destination offer.

The destination must be an empty, connected element with usable space in
a visible, same-origin document. Keep it covered and inert during the move. Do not hide it with
`display: none`. Call `await terminal.prepareSurface()` at its final size and uncover it after
the result is `'ready'`. Focus it explicitly if appropriate.

The terminal keeps its execution, scrollback, input owner and event subscriptions. It builds a
new presentation with the receiving document's pixel ratio. Re-read `element`, `canvas` and
`textarea` after moving. Listeners registered directly on the previous elements stay behind.
Call the same method with the original, now empty parent to return. A move does not fire a
second open event.

Active composition, a held key or gesture, synchronized output and outstanding surface work
can prevent a move. Aborting before the switch discards the new presentation. If the window
disappears or setup fails after the switch, check `terminal.element` before restoring focus.
The terminal can keep running without a view. Move it into a usable parent to recover.
Dispose it when execution should end. Worker terminals and custom renderer factories do not
support moving.

## Worker entry

The `ghostty-webgpu/worker` entry creates the same DOM host around a dedicated worker.
The worker owns its native session, WASM, fitted font, Zig frame builder and WebGPU or WebGL
renderer. Supply each font as an explicit URL or byte array with optional `FontFaceDescriptors`.
The opening acknowledgment supplies the worker-fitted cell metrics before `inputReady` runs.
First composed text uses these metrics even before a submitted frame reaches the host.
An opening reply with incomplete font metrics fails with structured protocol guidance before
`inputReady`. Host the worker and host entry from the same package build.

```ts
import { Terminal } from 'ghostty-webgpu/worker'

const terminal = await Terminal.create({
  backend: 'webgl',
  fonts: [
    {
      family: 'JetBrains Mono',
      source: { url: new URL('./fonts/jetbrains-mono.woff2', import.meta.url).href },
    },
  ],
})
await terminal.open(host)
await terminal.write('hello from the worker\r\n')
const lines = await terminal.readLines(0, 1)
terminal.focus()
await terminal.dispose()
```

Pass `pool: new TerminalWorkerPool({ workers })` to share workers between terminals. Only
terminals with the same worker URL and the same `fonts` share a worker, because font matching is
worker-wide; `workers` (default half of `navigator.hardwareConcurrency`, one to four) limits each
such group. The pool starts a worker per terminal up to that limit, then assigns each further
terminal to the worker with the fewest terminals, and terminates a worker after its last terminal
is disposed. Terminals on one worker share a GPU device per adapter policy, one frame
coordinator, glyph atlases and font faces. After the page has received the reply to a pooled
terminal's `write`, it tells the worker on the same port, and the worker paints that terminal
then instead of at the next animation frame, at most once per display frame and not while its
output settles more than once per frame. Output from an attached producer port paints at
animation frames. A failed terminal stops alone, including after a page-side failure; a
worker-level error fails every terminal on that worker. Without `pool`, each terminal keeps its
own worker and paints at animation frames. A WebGPU canvas larger than the device's
`maxTextureDimension2D` reports a `renderer.canvas` error instead of drawing.

Worker terminals support `fitEnvironment.getPixelRatio` and
`fitEnvironment.subscribePixelRatio`. The getter returns a finite positive DPR for each host
layout. The subscription calls its callback when that DPR changes and returns a dispose function.
Terminal disposal invokes that function and disconnects layout observation. If subscription setup
throws, `open()` rejects and disconnects the new resize observer before propagating the error.
The other fit-environment hooks remain main-thread-only because the worker owns font measurement
and scheduling.

`backend` is an option of the worker entry only. It accepts `webgpu`, `webgl` or `auto`, and
defaults to `auto`. The main-thread `Terminal.create` takes `rendererMode` or a `rendererFactory`.
Automatic selection tries WebGL before hardware WebGPU on desktop Linux because WebGL measured
lower CPU work there, while macOS, Windows, Android, ChromeOS, and other platforms try hardware
WebGPU before WebGL. The main-thread
terminal then falls through to Canvas and DOM when both GPU renderers are unavailable.
The worker supports the same GPU order. WebGL resource allocation failures advance to the next
backend on a replacement canvas. Managed main-thread WebGL context-loss recovery follows the
remaining order, including hardware WebGPU when Linux selected WebGL first.
Automatic selection skips software WebGPU adapters.
An explicit `backend: 'webgpu'` on the worker entry uses any available WebGPU adapter,
including software adapters.

With frame presentation, the main entry paints with the Canvas 2D pixel compositor
while the built-in GPU renderer starts. `rendererMode: 'webgpu'` and `'webgl2'`
try only the named GPU backend and keep Canvas if it cannot start. The explicit
`'webgpu'` mode accepts software adapters. `diagnostics.rendererBackend` reports
the active renderer, starting with `'canvas2d'`. The terminal replaces its `canvas`
when the GPU renderer draws its first frame. If the pixel compositor cannot be loaded, the
first frames are drawn with `fillText` instead.

A terminal that opens hidden creates no GPU context or device until it is first shown, so
`diagnostics.rendererBackend` stays `'canvas2d'` until then. After it is shown, the current text
arrives with the next Canvas paint, before the GPU starts, so an older or empty picture can be
visible until that paint. To reveal a finished picture, give the terminal its size under a cover,
await [`prepareSurface()`](#releasing-a-covered-terminal) and then remove the cover.
`renderWhenOffscreen: true` counts as shown while the page is visible. An automatic shader addon
needs to know the GPU backend, so it starts the GPU even while hidden.
`presentation: 'immediate'`, a `rendererFactory` and the worker entry have no Canvas start and
create their renderer when they open.

`WebGpuTerminalRenderer.create` can be passed directly as `rendererFactory`. Its
`adapterPolicy` option defaults to `any`; `hardware` requires an eligible hardware adapter
for initial acquisition. After device loss, built-in acquisition accepts any available
replacement, including software adapters, so automatic and explicit WebGPU terminals can
keep painting on their existing canvas. A supplied `deviceFactory` controls its own initial
and replacement acquisition policy. Replacement acquisition failures reach the renderer's
`onError` callback and the terminal's `error` event. Main-thread errors identify the operation
as `renderer.restore`; worker errors stop that terminal's worker session and release its
resources.

Capability failures carry `code`, `operation`, `why`, `fix` and runtime facts. `assets` and `workerUrl` can point at explicitly hosted native files and the
built standalone `dist/worker/entry.js`; the defaults resolve beside the package output.

Writes copy caller-owned bytes and keep their buffers attached. `attachOutputPort(port)`
transfers a producer port. Its `ready` message supplies terminal and generation identities;
producer `output` messages carry those identities, a sequence starting at one, and owned bytes.
The producer may transfer its owned buffer. `fenceOutput(sequence)` makes subsequent control
operations and disposal wait until the native actor has processed that sequence.

Each dedicated or pooled terminal owns its native WASM runtime and linear memory.
Terminals in one `TerminalWorkerPool` worker share frame scheduling and loaded fonts.
WebGPU terminals in that worker share a device owner for each adapter policy.

Worker terminals support authoritative reads, native input encoding, pointer and keyboard
selection, scrolling, accessibility, and host extension hooks. The page uses submitted row
snapshots for link providers and keyboard link discovery. `geometry()`, `measure(text)`,
`measureTexts(readonlyTexts)`, and `writeAndReadGeometry(data)` return promises.
`writeAndReadGeometry(data)` captures geometry before publishing effects so observer writes
cannot move the reported prompt origin.

The `ghostty-webgpu/hotkeys` extension requires a synchronous terminal and uses `connectInput`,
which the worker entry rejects. Worker terminals reject `presentation: 'immediate'` and return
a structured capability error for Canvas renderer requests. The worker's typed renderer
options exclude DOM. OSC 52 remains denied by default.

## optional text blink

Native Ghostty draws SGR 5 and SGR 6 text steadily. This library preserves that default.
The attributes remain available in cell styles, but they do not start a text timer, schedule
animation frames, scan for blinking rows or run GPU phase logic.

Set `textBlink: true` in the main-thread or worker `Terminal.create` options to opt into text
animation. The same default-off option is available in renderer options for direct renderer
users and custom renderer factories. It is a creation option, independent of
`appearance.cursor.blink`.

The extension alternates foreground glyphs and decorations every 600 ms while blinking text
is visible, the terminal is focused, the document is visible and reduced motion is disabled.
Backgrounds, cursors, terminal text and accessibility text remain unchanged. Losing eligibility
restores visible text and stops its timer. A replacement renderer inherits the current
reduced-motion preference, including changes received while it is being created.

## optional ligatures

Programming ligatures such as `=>`, `!=` and `<=>` are off by default. With them off, every
backend keeps its per-cell path, and the font reader and probe are never loaded. Set `ligatures`
in the main-thread or worker `Terminal.create` options to opt in:

- `ligatures: { font }` reads the joining features (`calt`, `liga`, `clig`, `rlig`) from the
  OpenType `GSUB` table of the primary regular face. `font` is a URL or the font bytes in
  TrueType, OpenType, WOFF or WOFF2 format. WOFF2 needs `DecompressionStream('brotli')`. The
  reader parses every lookup it can reach when it loads and bounds the file (32 MiB), each table
  (16 MiB), decompressed WOFF2 data (64 MiB) and table expansion. A load, parse or limit failure
  rejects `open()`. While painting, nested lookups stop at depth 8, and a segment that exhausts
  its work budget draws per cell.
- `ligatures: true` in the worker entry reads the same table from the matching regular face in
  `fonts`. In a family split by `unicodeRange`, that is the face that draws ASCII. Without usable
  bytes, when several faces can draw ASCII, and always in the main entry, it uses the probe
  fallback.
- The probe fallback checks a fixed list of about 70 common programming ligatures. It keeps a
  sequence only when the browser draws it differently from its separate characters in the
  regular face. Fonts with other contextual alternates draw them per cell.

The terminal's text, selection, copy and accessibility output never change. A joined run is a
paint-time unit: the renderer draws the run's original characters as one string centered across
its cells. The GPU and Canvas pixel backends store it as one multi-cell atlas glyph, Canvas
fill-text draws the string directly, and the DOM puts it in its own span with browser ligatures
enabled.

Runs never cross a space, a character from U+2000 up (symbols, box drawing, icons and emoji
keep their per-cell drawing), a wide or fallback-font glyph, a grapheme cluster, invisible text or a
change of foreground, weight, slant, faint, underline, overline, strikethrough, inverse or
selection state. A background change alone keeps the run joined, except where it changes the
glyph's color: with `minimumContrast` above 1, and in the DOM, where one span has one background. `fi`, `fl` and `st` stay in separate cells. A run that contains the
visible cursor draws per cell, whatever the cursor's blink phase, so typing inside `=>` shows
both characters. Ligature ranges come from the regular face; bold and italic runs reuse them.
Changing the font family after `open()` keeps the table read at open.

In the main entry, `ligatures: true` checks the fonts of the document the terminal is in. It checks
again after `moveTo` with the terminal's current font, and when a matching font finishes loading,
which also repaints. The browser does not report a face that was already loaded when it was added to
`document.fonts`. Add such a face before the first `prepareSurface()`, or call
`clearTextureAtlas()` afterwards.

With `bidi: true` as well, BiDi applies first. Ligature ranges are still found on the logical
text, but a run joins only if its cells appear on screen at consecutive columns in logical order
with no mirrored character. Runs never join across a reordering boundary, so a `=>` between
right-to-left words draws as its reversed, mirrored cells, while one in a left-to-right stretch
of the same row still joins.

## scrollback retention

`appearance.scrollbackLimit` sets a page-granular budget for physical history rows, excluding the
active screen. Soft-wrapped rows each count as one physical row. Native Ghostty removes complete
historical pages when the budget is exceeded. The retained count can fall below the configured
value after a page is removed. The effective budget permits at least one standard page of rows,
so small values, including zero, can retain more rows than configured. Pages that overlap the
active screen stay whole. Page capacity depends on terminal width, styles, and graphemes.

`appearance.scrollbackByteLimit` sets a logical page-allocation budget that includes the active
area. A positive budget is raised to Ghostty's minimum: enough standard pages for the active
area plus one extra page. Both budgets apply independently, and the first reached triggers
pruning. Creation preserves Ghostty's native byte budget when this option is omitted. Zero
erases retained history and disables further scrollback. The alternate screen always contains
only its active rows.

```ts
const terminal = await Terminal.create({
  appearance: { scrollbackLimit: 10000, scrollbackByteLimit: 64 * 1024 * 1024 },
})
const retainedRows = await terminal.lineCount()
const firstPage = await terminal.readLines(0, retainedRows)
await terminal.setAppearance({ scrollbackByteLimit: 0 })
```

`lineCount()` reports the actual retained history plus active rows. `readLines(start, end)` reads
that same native range oldest-first and caps each call at `TERMINAL_READ_LINES_MAX_ROWS`.
Use `terminal.search(query)` to [find text in retained output](../site/src/content/docs/docs/guides/find.mdx). Selection, scrolling, rendered text,
and accessibility use the same retained native data. Eviction clips native selection pins to the
remaining rows. `visibleLines()` and accessibility describe
the last submitted viewport while a new frame is pending. `setAppearance()` preserves omitted
budgets, including a zero byte budget.

`readLogicalLine(row)` returns the soft-wrapped line containing a zero-based physical buffer row.
Each cell maps a half-open UTF-16 span to a buffer row, column, and cell width. The text includes
written spaces and interior empty cells. Wide-cell spacer columns contribute no text. Row
coordinates describe the buffer at the time of the read and can move after reflow or eviction.
If the beginning was evicted, `complete` is false. Invalid row numbers and lines beyond the
snapshot budget return `undefined`.

`getWorkingDirectory()` returns the latest directory report when it contains a valid file URI.
Ghostty recognizes OSC 7 and other native directory reports. The logical line's
`workingDirectories` contains UTF-16 spans tied to the corresponding grid intervals. These
intervals follow append-oriented output. Cursor-addressed rewrites can reuse an earlier interval.
When directory history reaches its limit, it samples repeated reports and can discard older
positions. Gaps indicate unknown provenance. The URI preserves the reported host and escaping.

Link providers receive the viewport row and, when available, a third argument with the logical
line and the corresponding buffer row. A provider can return a range with `textStart` and
`textEnd` to activate a span across several wrapped rows. Cell ranges continue to use inclusive
columns in the queried viewport row.

The browser-independent `GhosttyTerminal` exposes `scrollbackLength` for actual history rows and
`scrollbackLimit` and `scrollbackByteLimit` for the configured budgets. Its
`setScrollbackLimit(undefined)` and `setScrollbackByteLimit(undefined)` remove the corresponding
budget. `TerminalSession` exposes the same setters and publishes native selection changes after
output, grid reflow, and budget pruning. Output observation uses native coordinates and a tracked
history-boundary reference to detect eviction. Text comparisons cover only the previously active
selected rows, so their work is bounded by the active grid. Appearance updates validate native
budget and grid bounds before applying changes. State events deliver the latest committed snapshot
to each synchronous observer. An observer's nested mutation becomes visible to later observers.
Unlimited lines still obey the byte budget; unlimited bytes still obey the line budget. The
wasm32 unlimited sentinel `0xffffffff` is accepted for either budget and canonicalized to
`undefined` in core readback and main/worker appearance.

The shipped native artifact uses the pinned official Ghostty source without patches. Its
[page limit enforcement](https://github.com/ghostty-org/ghostty/blob/7b11f3dca034d8d24369ad3856afe57946d7902a/src/terminal/PageList.zig#L6991-L7041)
and [undershoot test](https://github.com/ghostty-org/ghostty/blob/7b11f3dca034d8d24369ad3856afe57946d7902a/src/terminal/PageList.zig#L11258-L11303)
define this retention behavior. A line budget describes that native policy; `lineCount()` supplies
the available row count.

### Selection and Copy

When a program reads the mouse, hold Shift and drag to select text. On macOS, Option-drag
also selects text in this mode. Shift+Option-drag selects a rectangle. Without mouse reporting,
Option-drag on macOS still selects a rectangle.

Both terminal entries accept `selectionModifier`. The predicate replaces the default override
while mouse reporting is active. Return `true` to select or scroll locally and `false` to send
the event to the program. For example, `selectionModifier: event => event.shiftKey` gives
Option back to the program. Use `selectionModifier: () => false` to pass both modifiers through.

With built-in input enabled, focus the terminal and use the browser's Copy command, Cmd+C on
macOS or Ctrl+Shift+C on Windows and Linux. The browser's Cut command copies the selection
without deleting text or sending input. Ctrl+C still goes to the program. If you supply
`copySelection`, it receives the selected text for both commands and the shortcut.
Otherwise the main entry writes plain text to the browser's copy or cut event. Shortcuts use the
Clipboard API. Worker terminals also use that API for browser Copy and Cut because the event expires
before the worker returns the text. They need a secure context and support for `ClipboardItem`
with a delayed value. These user actions are independent of the OSC 52 `clipboardWrite` policy.

### Touch selection and paste

Tap to focus the input. Tap a link to open it when a handler is configured. A custom
`linkActivationModifier` applies to touch taps too. A program that
reads the mouse receives other taps as clicks. Drag vertically to scroll, or pinch to zoom.

On both terminal entries, scrolling stops when you lift your finger by default. Set
`touchMomentum: true` to let a vertical flick keep scrolling through history in whole rows.
Touch the terminal again to stop, or pause before lifting. Momentum stays off on the
alternate screen and while a program reads the mouse.

Hold a word for half a second to select it. A code such as `AB12-CD34` stays together.
Holding a resolved link selects its visible label. Drag before lifting to extend by word.
Holding inside a selection or on empty space keeps the current selection. Lift to see Copy
and Paste. Drag either handle to adjust a linear selection by cell. Only selected text can
be copied. This gesture stays local on both screens, including in
programs that read the mouse. Opening the menu leaves keyboard focus where it was.
Use Tab to reach the controls, Enter to activate a button or Escape to dismiss the menu.
If a control has focus when the menu closes, focus returns to the terminal input.

When the host disables input, only Copy is available. With no selection the menu stays
closed. Disabling input while the menu is open also prevents a new clipboard read.

Paste reads plain text in the button click. The browser may ask for confirmation. Paste goes
through the same input owner, extensions and encoding as a browser paste, including bracketed
paste mode. Copy uses `copySelection` when supplied. The default actions use the Clipboard API
in a secure context. A failed read reports `input.paste` through the terminal's error event.

Both entries accept `touchMenu: false` to hide the menu and handles. Disabling built-in input with
`keyboard: false` also hides it. To customize the menu, pass a function receiving a
`TerminalTouchMenu` before display. Style `element` or replace its children. Attach the available actions
(`paste` and `copy` are both optional) as click listeners inside the element. Each action requires a trusted
click and dismisses the menu. Call `dismiss()` to close it yourself. The menu's `signal` aborts
on dismissal.

### Wheel input

A vertical wheel scrolls history, or sends arrow keys on the alternate screen when alternate
scrolling is on. A sideways wheel does neither, as in Ghostty. A program that reads the mouse gets
wheel buttons for both directions. By default, hold Shift to scroll history past such a program. Some browsers
turn that wheel sideways, so with Shift held either axis scrolls history.

## DOM frame sizing

The DOM renderer owns the frame's inline width and height, calculated from the terminal grid
and fitted cell dimensions. Host layout and canvas padding determine the overlay's live position.
The frame uses `contain: layout paint` and clips painting to its bounds. Host styles that override
the frame's dimensions also change that clipping boundary; update the terminal grid or fitted font
when changing its viewport. An explicit `height: auto` override derives height from the rendered
rows. Layout and paint containment preserve this row-derived height.

## canvas and link cursors

The renderer owns `terminal.canvas` and its drawing context. Drawing into the canvas or
changing its 2D context state is unsupported. Pixel mode assumes the context has no active
clip. Use a separate canvas or DOM element for custom drawing and overlays.

The canvas exposed as `terminal.canvas` uses `cursor: pointer !important` while a link is hovered,
overriding author cursor rules, including important ones. On leave, the terminal restores the
pre-hover inline cursor value and priority unless the host's current cursor declaration differs
from `pointer !important`.

## synchronized output

DEC private mode 2026 holds the pre-hold viewport while the application writes its next frame.
Resetting the mode displays the completed frame at once. A one-second deadline clears a stuck
hold, even if the application repeatedly sets the mode. Resize and full reset also release it.
The main and worker entries honor holds on every supported renderer.

`readLines()` continues to read live terminal state during a hold. `visibleLines()`, accessibility,
`onFrame` and `onText` describe submitted frames and never expose the unfinished held output.
The renderer can repaint the captured pre-hold frame during the hold. Output timing acknowledges
held output only after release, including when release comes from the timeout.

Render states share one captured viewport per terminal. A state created during a hold reads
the safe pre-hold snapshot if another state already captured it. Without an existing snapshot,
it exposes an empty viewport and hidden cursor until release. Renderers defer its first
submission until it has a snapshot.

## first frames and damage

`runtime.createRenderState(terminal)` creates an independent damage subscription to one shared
native snapshot. Updating any subscription refreshes the viewport and cursor for all of them.
Each subscription accumulates changed rows until its own `acknowledge()`. An acknowledgement
only clears damage through that subscription's last update or row read, so a later capture by
another subscription stays pending. Dispose each subscription when its consumer stops. The last
subscription releases the native snapshot. Submitted-frame history remains separate for each
consumer. Use `snapshotRenderState()` when you need an immutable copy of a captured viewport.

`renderFrameToHtml(snapshot, { font, columns, rows, theme })` produces the DOM backend's
cell runs as HTML under Node or in a browser. `snapshotRenderState(renderState)` reads an
immutable styled snapshot from the core. Cell geometry can be supplied through the inherited
`--ghostty-cell-width`, `--ghostty-cell-height`, `--ghostty-font-size`, and
`--ghostty-letter-spacing` CSS properties.

`terminal.onFrame(({ rows }) => …)` reports the viewport rows painted by each frame across
all backends. GPU backends also accept damage-bearing updates whose rebuilt records match the
current image. These updates keep frame callbacks and displayed text current without a GPU
submission. Submission counters count only actual GPU submissions.

It returns a subscription with `dispose()`, like `onResize`; no damage array is allocated when
there are no listeners.

Resizing inside a frame callback repaints after that frame's callbacks finish, in the same turn.

`terminal.submittedFrame` describes the last accepted displayed frame. Its frame, native
revision, snapshot version and layout identity accompany the grid, fitted font, padding,
theme, cursor, selection coordinates and scrollbar. The value appears after the first
submission and holds together while new output or layout is pending. Metadata is recorded with
the captured image. Changes after capture, including image-listener writes, appear in the next
frame. A clean update may confirm a newer native revision for the same image. Reading this
metadata keeps text publication idle.

`terminal.onText(({ frame, rows, rowPatches }) => …)` publishes owned text after every accepted
frame while a listener is registered. It returns a subscription with `dispose()`, like
`onFrame` and `onResize`. Registration starts with the next accepted frame. `rows` contains
the whole viewport as `{ y, text }` objects. `rowPatches` contains changed row text, with every
row included after a layout change. The data is structured-cloneable and remains valid after
later frames and terminal disposal. The last listener's disposal stops text publication.

`terminal.visibleLines()` pulls the displayed viewport's text once. WebGL and WebGPU retain
native displayed state and materialize owned text on demand. Canvas and DOM keep eager owned
rows internally. All renderers expose the same text API. Internal native frame identities stay
inside the library.

WebGL and WebGPU update retained text from native logical row damage. Grid or fitted-font
changes and native full damage refresh the complete viewport. Capture stages the next retained
frame. The renderer accepts the image after submission, damage acknowledgement and frame commit
finish. Retained text becomes current just before the submission callback publishes that frame.
An identical-output update reuses the existing image and needs no new submission.
Failures before publication discard the pending capture. Until publication, or if publication is
cancelled, the preceding submitted metadata and lazy native text stay readable. Previously
returned owned rows remain valid.

Native retention owns at most three cell-array slots after a completed capture, plus frame and
row metadata, separately allocated grapheme data, and reader scratch storage. A grid-size
replacement can briefly own four frames because allocation precedes freeing the mismatched
spare. The three retained slots can have different historical grid sizes.

The documented fields of public renderer `onTextFrame` snapshots contain owned rows, not native
identities or reader functions. Those rows remain readable after later captures and disposal.
Raw callback objects may also carry private symbol metadata, which is not a public reader or
lifetime contract. The terminal's private GPU publication channel keeps the no-demand path lazy.

Both terminal entries normally pause painting when the document is hidden or the terminal root has no
positive visible area in the viewport. The main and worker entries both default
`renderWhenOffscreen` to `false`. Set it to `true` to keep painting panes
with no viewport intersection, including collapsed panes. Document visibility still applies.
Parsing, authoritative reads, layout, font and theme changes continue while painting is paused.
`onFrame` and `onText` publish no frames for that hidden interval. `submittedFrame`,
`visibleLines()` and the accessibility mirror retain the last submitted viewport until a new
paint is accepted. On return, the renderer paints current state, including changes accumulated
while hidden.

Visibility follows asynchronous browser observer notifications. IntersectionObserver reports
viewport and ancestor clipping; it does not detect opacity or another element covering a pane.
A terminal that only touches the viewport boundary, or has zero width or height, has no visible
area and pauses by default.

### Releasing a covered terminal

Call `releaseSurface()` on an open terminal only when the host can keep its pixels concealed.
A result of `'released'` means the renderer has retired the backing. Repeated calls are safe.
WebGPU unconfigures the canvas. Canvas 2D and both GPU backends clear their backing dimensions.
WebGL keeps its context, which the browser may still evict. DOM and unsupported custom
renderers return `'live'`. Leave those terminals under ordinary visibility control.

Release stops painting even if the terminal becomes visible. Writes, replies, input, selection,
scrollback and fitting continue. Displayed reads and the accessibility mirror keep the last
accepted viewport. Changing focus or switching tabs never releases a backing on its own.

Before uncovering a released terminal, call `prepareSurface()`. On the main thread, release
returns a `SurfaceRelease` and preparation returns a `SurfacePreparation` immediately when
possible, or a promise while work remains. Worker calls always return promises. Keep the
terminal measurable behind its cover until preparation returns `'ready'` for the current request.

- Preparation flushes earlier queued writes and uses the current fit. It waits for a visible
  document and a positive content area. Even with `autoFit: false`, the width and height
  left after padding and the scrollbar must be positive. The fixed grid keeps its dimensions.
  A clipped terminal can paint and publish once, then returns to normal visibility rules.
  A valid live image can be reused. A new backing always
  receives a full draw, even when the text hasn't changed.
- `'ready'` means the renderer submitted the image and the page applied its displayed state.
  It does not guarantee physical scanout. Synchronized output can show the safe pre-hold image.
  As with ordinary painting, a grid resize or full reset ends a synchronized hold.
  Writes after capture, including writes in frame callbacks, belong to a later update.
- Requests waiting on the same draw share its result. Release or disposal cancels outstanding
  preparations with `'cancelled'`. An unsupported custom renderer also returns `'cancelled'`.
  A restore failure rejects the promise. Retry only if the terminal is still open.
- Check again at reveal after speculative preparation. Hidden writes, resize or device loss
  can invalidate an earlier image. For a pane that can scroll into view without warning, keep
  it painting with `renderWhenOffscreen` or keep a cover until a fresh preparation succeeds.

### Accessibility

Pass `accessibility: {}` to enable the text mirror at creation, or call
`setAccessibilityEnabled(true)` after opening. `accessibleLabel` sets the input's accessible
name, which defaults to `Terminal input`. `setAccessibleLabel()` changes the name before or
after opening, whether the mirror is enabled or disabled. The mirror pulls the latest displayed
viewport after a coalesced 100 ms foreground delay;
public `onText` subscribers still receive every accepted text frame. Enabling accessibility,
focusing the input, and history navigation refresh the mirror immediately. Its first frame
establishes the comparison boundary for bounded recent-output announcements. A refresh interval
containing a resize or font reflow updates readable text silently, including output received
in that interval; the next output-only interval resumes announcements. Hidden documents suspend
refreshes until visible again. Disabling accessibility or disposing the terminal cancels
scheduled mirror work.

Styled cells remain an on-demand read through `frameSnapshot()` and `captureViewport()`.
An available `frameSnapshot()` describes the last submitted image, including its text, styles
and selection even when live selection has changed. Without native retention, advancing the
native render snapshot before another publication leaves a previously materialized full snapshot
readable; an unread full snapshot may be unavailable. Live writes alone need not advance that
native snapshot. `captureViewport()` instead requires the displayed image to match current state.
Canvas resizing and context replacement can invalidate the displayed pixels independently of
the retained submitted state.

## GPU frame ownership

WebGL and WebGPU use the Zig/WASM frame builder. It walks native terminal state and writes
persistent cell and glyph records; JavaScript rasterizes missing browser-font glyphs and uploads
only changed byte ranges. GPU sources provide `createFrameBuilder`.

Atlas recovery is bounded to three registration sweeps. If a frame still cannot be built, the
renderer reports a `frame_builder` error, retains the last submitted frame, and keeps damage and
refresh requests pending. The next write, resize, font change, explicit refresh or cursor activity
requests a full native rebuild. Coordinated submission or capture failures request one recovery frame; a repeated failure
waits for another render action. Canvas resizing and
context replacement still invalidate prior pixels.

Canvas 2D, DOM, accessibility, selection/copy and frame callbacks retain their shared row readers.
Styled snapshots and text-only rows describe those consumers; GPU rendering reads native records.

## Canvas paint modes

Set `rendererMode` to `canvas2d-fill-text` or `canvas2d-pixels` to keep the main terminal
on Canvas 2D. The worker entry accepts `auto`
and reports a capability error for explicit Canvas modes. The two Canvas modes share native cell ownership, row damage, cursor
painting and scroll history. Text shaping stays inside each native owner, including the
terminal's mode-2027 grapheme spans.

The explicit pixel mode is experimental with correctness coverage. Headed visual calibration
and performance qualification are pending. It lazily loads
`canvas-compose.wasm` once for the page, into one ordinary WASM memory that all Canvas pixel
painters share, the startup painter of a GPU terminal included. It falls back to
`canvas-compose-scalar.wasm` when the browser rejects SIMD. The memory grows to at most 2 GiB,
never shrinks, and lives as long as the page. Set `compositorAsset` on the
main-thread terminal or renderer options to use an explicit compositor URL. Give every terminal the
same URL: each new one, such as a fresh `blob:` URL per terminal, keeps a memory of its own for as
long as the page lives. Browser rasterization runs on
stamp-cache misses: the existing glyph model supplies A8 coverage or intrinsic-color RGBA,
and paths supply A8 coverage. The viewport-bounded cache retains offsets, and one straight
RGBA8 framebuffer aliases the `ImageData` submitted for coalesced dirty rows. The default
fillText mode performs no compositor download, compilation or framebuffer allocation.

Composition quantizes after each operation. Effective alpha is nearest-integer
`sourceAlpha * opacity / 65535`; A8 additionally includes `coverage / 255` in that same
rounding operation. For effective alpha `a`, destination alpha `d`, and source/destination
straight color channels `s` and `c`, the denominator is `a * 255 + d * (255 - a)`.
Output color is nearest-integer `(s * a * 255 + c * d * (255 - a)) / denominator`, and
output alpha is nearest-integer `denominator / 255`. Half ties round upward, zero effective
alpha preserves all destination bytes, and clear writes RGBA zero. Scalar and SIMD tests
compare this contract exactly; retained-f32 comparisons report quantization error separately.

Rebuild the checked-in compositors with `bun run build:canvas-compose`, using Bun and Zig
0.16.0 or newer. The command builds both SIMD and scalar artifacts. `--scalar --output <file>` builds an independent scalar test arm. This
Canvas-local asset changes neither the pinned native Ghostty build nor its ABI.

## live geometry and text width

`terminal.geometry()` samples the current native columns, rows, cursor, pending wrap,
scrollbar, autowrap and grapheme-clustering mode. Cell dimensions are CSS pixels. Its revision
identifies the execution owner's state. `visibleLines()` continues to describe submitted text.

`terminal.measure(text)` returns the sum of native printing-unit cell widths.
`terminal.measureTexts(texts)` measures a readonly batch against one live geometry sample and
returns UTF16 source ranges and cell widths for each printing unit. Mode 2027 selects native
grapheme clusters; with it disabled, units are codepoints. These methods accept plain printable
text, including combining marks and variation selectors. Empty text measures zero. VT controls,
newlines and tabs are rejected; this API measures widths and does not predict wrapping.

`terminal.writeAndReadGeometry(data)` writes through the native VT parser and captures the
resulting cursor and geometry before publishing output observers. A colored prompt can establish
its edit origin with this single operation. Observers may subsequently write more output; the
returned sample retains the prompt write's revision and cursor.

## extensions and original input

Extensions are host-side values with synchronous `setup(scope)`. `Terminal.create({ extensions })`
installs readonly recursive presets in encounter order before opening. `terminal.use(extension)`
returns a synchronous typed `{ api, dispose }` handle from the main entry and a Promise of that handle
from the worker entry. Worker setup and validation failures reject that Promise. Setup and handle
disposal remain synchronous host transactions.

```ts
import { Terminal, type Extension } from 'ghostty-webgpu'

const inputGate: Extension<{ setBlocked(value: boolean): void }> = {
  name: 'input-gate',
  setup: () => {
    let blocked = false
    return {
      api: {
        setBlocked: (value) => {
          blocked = value
        },
      },
      input: () => (blocked ? 'claim' : 'pass'),
    }
  },
}

const terminal = await Terminal.create()
const gate = terminal.use(inputGate)
gate.api.setBlocked(true)
```

Each attachment receives its own scope, lazy abort signal and owned cleanup stack. One value can
attach to several terminals; duplicate identity on the same terminal is rejected. Detaching permits
a fresh attachment. Setup and preset failures roll back acquired resources. Terminal disposal removes
attachments and owned cleanup in reverse order. Owned cleanup runs once; handle and terminal disposal
are idempotent.

`input` receives the original DOM key event, programmatic key input, paste/text data or committed
composition text before native normalization and encoding. The first `claim` stops dispatch and PTY
emission. Passing input uses the existing native encoder, including keyboard and bracketed-paste modes.
DOM claims and default prevention are synchronous. Native protocol replies remain observable through
`data` and bypass input claims. Contributions under `events` receive the public host event payloads;
only interested handlers are indexed and frame payloads are constructed when observed.

Public custom OSC observation requires numeric reservation metadata and a host subscription adapter.
This checkpoint rejects nonempty OSC contributions and rolls back their setup. Native Session OSC
observation is available separately. Named-command and contributed-link registries remain internal;
explicit `registerLinkProvider` continues to work. Native width and geometry methods keep their
synchronous-main and Promise-worker return conventions. Setup closures stay on the host.

## hotkeys

Core supports input ownership. It sends Ghostty's five macOS line-editing keys and otherwise ships
no keymap. Import the optional add-on from
`ghostty-webgpu/hotkeys` for the [Ghostty keymap and hosted focus setup](hotkeys.md).
`attachTerminalHotkeys` owns one synchronous main-host input lease and constructs no general
manager. Its claim stops forwarding; its pass reaches explicitly installed general input
contributions, then native once. The public extension APIs above retain their separate ownership.

## Bidirectional text

`bidi: true` opts `Terminal.create()` and the worker entry into per-row Unicode bidirectional
cell ordering. The default is `false`. Disabled terminals allocate no row mapper, initialize no
BiDi tables, and use the existing native GPU frame builder. The implementation loads through
dynamic imports only when enabled. Packaged BiDi modules include their Unicode tables, so browsers
need no `bidi-js` import map. Self-hosted workers must serve the worker chunks beside the entry file. `TerminalSession.create()` accepts
the same option for selection and input mapping. Direct renderer factories accept `bidi` too.

Each row has a fixed left-to-right paragraph direction. Hebrew and Arabic runs reorder in place;
numbers retain their internal order. A wide glyph and its continuation move together. Brackets
mirror only while painting. Cursor positions, styles, colors, selection and link decorations
follow the same mapping on WebGPU, WebGL2, Canvas, pixels and DOM renderers.

Pointer selection uses visual columns. Copy sorts the selected cells into logical order, including
when a visual drag selects disjoint logical columns. Double-click word finding and `selectRange()`
use logical buffer columns. HTML and VT copy use one native document envelope while preserving
logical holes and cell styles. Rectangular drags retain their native rectangle metadata.
`selectionCoordinates()` reports logical bounds; frame cells carry
the exact selected cells when those bounds contain holes. Selected cells follow native reflow. Mouse reports translate visual
cell positions into logical columns before native encoding, including both halves of wide cells.
`readLines()`, `visibleLines()`, accessibility text and frame row text remain in logical order.
Frame snapshots keep a logical `cursor` and expose its visual position through `paintedCursor`.
Link providers receive logical cells and logical ranges.

BiDi classification and mirroring use **Unicode 13.0**, from `bidi-js` 1.0.3. Ghostty's grapheme
and width tables remain Unicode 15.1. Reordering adds no Arabic joining across cells. Arabic
letters keep their isolated cell rasterization. Explicit BiDi controls, automatic paragraph
direction and cross-cell shaping are outside this option's contract. With `ligatures`, runs join only
inside unreordered stretches; see [optional ligatures](#optional-ligatures).
