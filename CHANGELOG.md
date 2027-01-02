# ghostty-webgpu

## 0.3.62

### Patch Changes

- Set `touchMomentum: true` to keep scrolling through history after a flick on either terminal entry. Touch the terminal again to stop. The default is off.
- Adjust a touch selection with handles and copy a held link's visible text. Tap a link to open it when a handler is configured. Links can span soft-wrapped rows.

## 0.3.61

### Patch Changes

- Hotkeys no longer send a buffered key or read the clipboard for a paste binding if the key was pressed while input was disabled. Local shortcuts still work.

## 0.3.60

### Patch Changes

- Resetting a terminal now discards pending clipboard reads and touch clicks waiting for a link lookup. The new `connection.capture()` lets an input owner check that a delayed result still belongs to the same program.

  Both terminal entries accept `inputHooks.inputDisabled`. While it returns true, the terminal blocks new user and programmatic input, including `sendInput()`, `paste()`, `key()` and `sendGeneratedInput()`. Key releases, selection, Copy and local scrolling still work. Input owners can check `connection.disabled` before starting a clipboard read.

## 0.3.59

### Patch Changes

- Long-press the terminal to paste or copy a selection, even when a program reads the mouse. Hold a word and drag to extend the selection. Use `touchMenu` to customize the controls or turn them off.

## 0.3.58

### Patch Changes

- Use Option-drag on macOS or Shift-drag on any platform to select text while a program reads the mouse. Set `selectionModifier` to choose which gestures stay local. The browser's Copy and Cut commands now copy the focused terminal's selection without changing the terminal.

## 0.3.57

### Patch Changes

- Text you compose with an input method now shifts left to fit at the right edge of the terminal. Text that fits on a row keeps the row's reading order. If it is wider than the row and ends in a right-to-left script, the preview uses right-to-left order to keep the last letters visible.
- Programs that ask for key releases through the Kitty keyboard protocol now get a release when you let go of a held key during composition. If Shift turns keypad Left into 4, the release follows the last key that repeated. When the terminal loses focus, it releases held keys with the modifiers from the latest key event.
- On WebGPU, a screen rebuilt from `onText` row patches now keeps every changed line when a listener draws again at the same size. Text callbacks can run before the caret, links and scrollbar update.

## 0.3.56

### Patch Changes

- A terminal in a same-origin iframe or popup now draws with the fonts of its own document. A family that only the parent page loaded falls back to another font there, so load it in the iframe as well.
- Programs that enable mode 2031 are told when `setColorScheme()` or `setAppearance()` switches between dark and light. The notice reaches `onData` as a reply. Write only data with `origin: 'input'` back to the terminal, because a listener that writes every reply back can loop forever.
- In `ghostty-webgpu/core`, `TerminalSession.scrollWheel(delta)` no longer takes a second argument for sideways motion. Skip the call for a sideways wheel.
- The terminal's root element sets `direction: ltr`, and a `direction` rule in your stylesheet for `.ghostty-webgpu` no longer applies. `paintTerminalViewport` now wraps its canvas in a `div`, so the canvas is no longer a direct child of the host.
- Pasting during composition no longer leaves unfinished text on screen or stops the arrow keys, Backspace and Enter.
- With `bidi`, composed text and the input method's window follow the cursor you see. Composed text hides while the cursor is scrolled out of view.
- Programs that ask for key releases through the Kitty keyboard protocol now get them for Shift, Control, Alt, Super, Caps Lock and Num Lock during composition. When the terminal loses focus, held keys are released with the modifiers that are still down.
- Pressing Shift, Control, Alt or Super alone in a Kitty program no longer clears the selection or jumps to the bottom, so Ctrl+Shift+C works there.
- A sideways wheel or swipe no longer scrolls history. With Shift held, either direction still does.
- Programs that read the mouse get both directions of a diagonal wheel movement, a second button pressed while the first is held, and the back and forward buttons as buttons 8 and 9. Back and forward used to arrive as wheel up and down.
- On a fixed grid with its own cell size, mouse positions in pixels stay inside the terminal.
- Clicks reach the last column of a fixed terminal that is exactly as wide as its host while there is no history to scroll.
- Ctrl+Shift+C copies a selection made in a worker terminal while its surface is released.
- `autoFit` keeps the last column and row when the cells fit the host exactly, also at fractional browser zoom.
- Page terminals with a fixed grid redraw at the right resolution when the display scale changes.
- Worker terminals with a fixed grid use the cell width, height and pixel ratio you set, even if the display scale changes while they open. A later font or scale change still measures the cells again.
- Changing the font size of a worker terminal with a fixed grid no longer shows half-written synchronized output.
- Programs that ask for size reports get them before your `resize` listeners run. In `ghostty-webgpu/core`, size queries and saved state stay correct when a callback throws during a resize.
- In right-to-left pages the grid starts at the left edge, in line with the input field, links and search marks.
- File names keep their working directory after a program switches between 80 and 132 columns or clears the alternate screen.
- On pages that set `box-sizing: border-box` on every element, a screen painted with `paintTerminalViewport` now has the same size as the live terminal. With padding, it used to be smaller and changed size when the terminal opened.
- On the page, `ligatures: true` checks the fonts of the terminal's own document. It checks again after `moveTo` and when a matching font finishes loading. The browser does not announce a font that was already loaded when you added it, so add it before the first `prepareSurface()` or call `clearTextureAtlas()` afterwards.
- Worker terminals join ligatures in a family split by `unicodeRange`, whatever the order of its files. If several files of a family can draw ASCII, they now use the built-in list of about 70 ligatures instead of the first file's own table.
- In WebKit, a loaded font added between `open()` and the first `prepareSurface()` gets the right cell size.
- When a `selection`, `scroll`, `resize` or `appearance` listener changes that state again, the listeners and extension handlers after it receive the current state. They can hear the same value twice, but never an old one last.
- `scroll` and `selection` events held back until the terminal opens carry the current state.
- On the page, replies to earlier queries go out before replies that a title or bell listener causes, so a program no longer ends up with an old color scheme or size.
- All `data` listeners and extensions hear bytes in the order they were produced, even when one of them writes or sends input from its handler. On the page, replies still arrive before `write()` returns. If a listener disposes a page terminal while an earlier listener is inside `write()`, only the first reply to that write arrives, and extensions no longer hear it.
- A terminal whose iframe or popup was closed no longer keeps that document in memory. Its last frame stays readable, and `moveTo` can show it elsewhere.
- Worker terminals release the font buffers you passed in once they are set up.

## 0.3.55

### Patch Changes

- Free the search origin point if restarting a search runs out of memory while creating its handle.
- Pooled terminals can now share a worker when their fonts have the same bytes and descriptors. Reusing a buffer for a different font no longer changes which glyphs a new terminal draws.
- Apply font metric changes even when the font family and size stay the same. Page and worker terminals now fit the same grid when padding or scrollbar widths fall between device pixels.

## 0.3.54

### Patch Changes

- Identify the failing Wasm or worker file when a terminal cannot start. The npm setup guide includes tested main-thread and worker examples, output flow control and a migration guide for xterm.js users.

## 0.3.53

### Patch Changes

- Search retained terminal output with highlighted matches, result counts and next and previous navigation. The guide includes a find bar you can copy into your app.

## 0.3.52

### Patch Changes

- Prevent a late keyboard edit from duplicating committed text in a terminal that lost focus during composition.
- Keep mouse reports, selection, links and touch scrolling aligned with the displayed cells when a page applies CSS zoom or scaling. Horizontal scrolling now sends left and right wheel events to mouse-aware applications.

## 0.3.51

### Patch Changes

- Hide the scrollbar and end any drag when scrollback disappears, including when an app enters the alternate screen.
- Keep worker terminals running when an application resizes a fixed grid with `setAppearance`. WebGL and WebGPU now repaint at the new size in both dedicated and shared workers.
- Dragging the scrollbar now scrolls to the release position even when the last pointer move stopped short.

## 0.3.50

### Patch Changes

- Pass a callback to autoFit to receive proposed columns and rows while the terminal keeps its native grid and cell measurements. The callback follows the terminal when it moves between documents.
- Save an open main-thread terminal with `serializeState()` and restore it with `Terminal.create({ state, autoFit: false })`. The new terminal keeps the saved grid, both screens, scrollback and modes. Await batched writes before saving.

## 0.3.49

### Patch Changes

- Show the first picture of a terminal before its GPU start. When `releaseSurface()` came before the first frame, `prepareSurface()` drew the picture in time, but creating the GPU context then held it back from the screen.

## 0.3.48

### Patch Changes

- Create no GPU context for a terminal that opens hidden until it is first shown. When it is shown, the next Canvas paint has the current text and the GPU starts after that. This also holds when the pixel compositor cannot be loaded: the first frames then use `fillText`.
- Stop a WebGPU start when its terminal is disposed. No device is requested and no canvas is claimed for it, and other terminals waiting for the same device still get it.

## 0.3.47

### Patch Changes

- Compile the WebGL2 shaders side by side without stopping the page. The terminal keeps drawing on Canvas until they are ready.

## 0.3.46

### Patch Changes

- Deliver finalized IME text once when focus leaves the terminal or the document becomes hidden. Discard unfinished preedit and ignore trailing edits on the inactive field.
- Move an open local terminal to a new document with `moveTo`. The terminal keeps its scrollback, input connection and event subscriptions while it rebuilds the display for the receiving window.
- Use `releaseSurface()` to free a covered terminal's canvas backing while output continues. Call `prepareSurface()` before uncovering it to submit the current image and publish its text. Both methods work on the main thread and in dedicated and pooled workers.

## 0.3.45

### Patch Changes

- Ctrl shortcuts now follow the typed letter on layouts such as AZERTY and Dvorak with Caps Lock or Shift held. For example, Caps Lock no longer turns AZERTY Ctrl+A into Ctrl+Q.

## 0.3.44

### Patch Changes

- Pressing Backspace while a keyboard corrects an earlier word now keeps the rest of the line.
- Deleting a word during a correction now keeps the text after it even when the browser skips the end of the composition. Backspace after a tap or a toolbar key also keeps the new word when the keyboard commits it.
- Undoing while a keyboard corrects an earlier word no longer loses the rest of the line. The program gets back what the correction had deleted.
- Enter now submits the line after Delete or Backspace removes the last character of a correction. A space left behind by the keyboard also survives the next correction.
- Korean typed on an iPhone's keyboard now joins into syllables. Each letter used to arrive on its own.
- Hosts can use `terminalKeyCode` and `keyLetter` to recognize remapped keys, keypad navigation and shortcut letters the same way the terminal does.
- Kitty keyboard reports now use the active layout for shortcuts such as Dvorak Ctrl+C. Programs that request alternate keys also get the US key position when it differs.
- After Enter at a shell prompt marked with OSC 133, the cursor now stays out of the first column for up to 50 ms while the next prompt arrives. Text and scrolling still appear on the usual frame.
- Release the startup canvas's pixel buffer once WebGPU or WebGL has drawn the first frame and taken over the display.

## 0.3.43

### Patch Changes

- Fix Backspace and replaced words with Android keyboards. After typed, swiped or clipboard text,
  HeliBoard's Backspace did nothing, and neither did the first Backspace after a word swiped on
  Google's keyboard. A suggestion tapped after a swiped word now replaces it, and fast Korean typing
  keeps its syllables together. A composition that an undo interrupts no longer blocks the keys after
  it, and one that a line break interrupts is no longer lost.
- A borrowed runtime may still be loading. Pass the promise from `GhosttyRuntime.create()` as `runtime: { kind: 'borrowed', runtime }` and the terminal downloads its renderer at the same time, instead of after the runtime is ready.
- The paste shortcut follows the keyboard layout. On Dvorak, Ctrl+V sent `^V` instead of pasting and
  Ctrl+K sent nothing. Holding C and then adding the copy modifiers no longer copies on every repeat,
  and on macOS a key released while Command was down no longer stays held for the program.
- Loading a font for ligatures from a URL no longer risks freezing the page in Safari. A WebKit bug can hang a page for good when a stream's reader is released, and the download ended with that call.
- All Canvas pixel painters on a page now share one WebAssembly memory instead of making one each.
  Browsers limit how many memories a page and its workers may have, and every terminal's startup
  painter used one until garbage collection. The page keeps the shared memory, which can grow to 2 GiB.

## 0.3.42

### Patch Changes

- On macOS, the Command keys that Ghostty uses for itself no longer reach the program. Cmd+Up and
  Cmd+Down typed `A` and `B` in bash, and Cmd with Home, End, Page Up, Page Down or Enter also sent
  escape sequences. With the hotkeys add-on, Cmd+Up and Cmd+Down now jump between the prompts a shell
  marks with OSC 133. `scrollByPrompt(delta)` does the same from code.
- Fix four keyboard bugs. With NumLock off, the number pad's arrows, Home, End, Page Up, Page Down,
  Insert and Delete act as those keys instead of typing digits. A key that Linux remaps to Backspace,
  Delete, Enter or Escape, such as Caps Lock in Colemak, sends that key, also when a worker encodes
  it. With `screenReaderMode` on, each typed key is sent once. With `macOptionIsMeta` on, Option+D
  sends `ESC d` instead of `ESC ∂`; pass the same predicate to `attachTerminalHotkeys`.
- Send word deletes that the browser reports only as an edit, as it does for keys without a `code`.
  Control with a V key remapped to Backspace or Delete deletes instead of pasting. The hotkeys add-on
  no longer reports Shift for a shifted character that started no chord.
  In Firefox on a Mac, Option as Alt sends `ESC b` for Option+B instead of `b`.

## 0.3.41

### Patch Changes

- Handle Mac and AltGr keys as Ghostty does, and send a multi-line edit once.

  On macOS, Command with a letter no longer types the letter. Cmd+Left, Cmd+Right, Cmd+Backspace,
  Option+Left and Option+Right now send Ghostty's line-editing text without the hotkeys add-on, in
  main and worker terminals. `TerminalKeyInput` gains an optional `macos` field that selects this
  encoding.

  On Windows, AltGr characters such as `@` reach the program as text. On Windows and Linux, a number
  pad whose decimal key types a comma sends a comma. In Chromium, text with line breaks inserted as a
  single edit is no longer sent twice.

## 0.3.40

### Patch Changes

- Keep terminal focus when clicking or tapping the exposed root remainder strip around the cell-snapped canvas while ignoring touch pans, cancellations, scrollbar controls, and interactive children.

## 0.3.39

### Patch Changes

- Calling `clear()` or `tryClear()` from a terminal's own write callback now throws a `GhosttyError` with operation `terminal.reentry`.
- Worker terminals in Firefox no longer fail with a timeout when Firefox's compositor stalls. Firefox can block a worker's WebGL context creation for 10–20 s on a loaded machine. While a worker is opening a terminal, every request sent to it, including from other terminals in the same pool, now waits up to 60 s before the worker is treated as hung. Other requests keep the 15 s limit. Disposing a terminal while its open fails now completes right away instead of waiting out that limit. If the worker's cleanup after that failed open fails too, `dispose()` rejects with the cleanup failure.
- Tapping the terminal focuses its input without triggering Safari's small-text zoom. Drag one finger vertically to scroll through history or send wheel input to a terminal application. Hold before dragging to select text.
- `outputTiming` keeps the real `drawnAt` and `presentedAt` of a frame that arrives several quiet periods after the output stops. A drawn frame now waits for its presentation. A pending frame is given up 2 s after the output went quiet, whatever `quietMs` is, instead of after two more quiet periods. The 2 s start again when the terminal is shown after being hidden and when a render hold releases the output. A write made by an `outputTiming` listener now keeps the next burst's `firstOutputAt` at or before its `lastOutputAt`, and disposing the terminal or removing the last listener cancels the tracker's pending animation frame.
- `GhosttyTerminal.serializeState()` and `TerminalSession.serializeState()` return the complete terminal state as Ghostty snapshot bytes. Pass them as `state` to `createTerminal()` or `TerminalSession.create()` to restore both screens, scrollback, cursor, modes and saved modes, per-screen Kitty keyboard stacks, colors and cursor defaults, and unfinished input: a split UTF-8 character or short CSI on any terminal, or up to 4 KiB for one created with `serializable: true`. Restoring sends no replies. When the stream can't be cut yet, `serializeState()` throws `SerializeStateDeferredError` with a `reason`; retry after the next write. The wasm now includes upstream's `snapshot` feature. A terminal callback that writes into its own terminal during that terminal's write now throws a `GhosttyError` with operation `terminal.reentry`; queue such writes until the write returns.

## 0.3.34

### Patch Changes

- [#130](https://github.com/ShaulLavo/ghostty-webgpu/pull/130) - Run every browser shard in Chromium, Firefox, and WebKit in CI. Headless Firefox uses a virtual X display for software WebGL2.
- [#131](https://github.com/ShaulLavo/ghostty-webgpu/pull/131) - Preserve surrounding textarea text when Firefox sends the final composition input after composition ends.
- [#133](https://github.com/ShaulLavo/ghostty-webgpu/pull/133) - Use the browser platform to select copy shortcuts and keep scrollbar thumbs aligned at fractional sizes.
- [#137](https://github.com/ShaulLavo/ghostty-webgpu/pull/137) - Preserve WebGL drawing buffers so WebKit presents the current terminal and shader output instead of stale frames.
- [#132](https://github.com/ShaulLavo/ghostty-webgpu/pull/132), [#134](https://github.com/ShaulLavo/ghostty-webgpu/pull/134), [#135](https://github.com/ShaulLavo/ghostty-webgpu/pull/135), [#136](https://github.com/ShaulLavo/ghostty-webgpu/pull/136) - Add cross-engine browser regression coverage with clipboard fixtures, Canvas comparisons, and rendering capability checks for Chromium, Firefox, and WebKit.
- Release `ghostty-webgpu-shaders` 0.0.3 with the WebGL presentation fix. The line editor remains at 0.0.4, and both addons keep their existing terminal peer ranges.

## 0.3.33

### Patch Changes

- [#82](https://github.com/ShaulLavo/ghostty-webgpu/pull/82) - Keep submitted frame snapshots coherent when BiDi selection changes before the next frame.

## 0.3.32

### Patch Changes

- [#78](https://github.com/ShaulLavo/ghostty-webgpu/pull/78) - Clear stale pixels after shader erasure and capture the drawn terminal image.
- [#77](https://github.com/ShaulLavo/ghostty-webgpu/pull/77) - Refresh cached Safari fonts when font loading starts.
- [#79](https://github.com/ShaulLavo/ghostty-webgpu/pull/79) - Keep BiDi selection highlighted during held output.
- [#74](https://github.com/ShaulLavo/ghostty-webgpu/pull/74) - Limit ligature font downloads to 32 MiB.
- [#75](https://github.com/ShaulLavo/ghostty-webgpu/pull/75) - Reuse row maps during link discovery.
- Release `ghostty-webgpu-shaders` 0.0.2 with a `ghostty-webgpu` ^0.3.32 peer minimum. The line editor remains at 0.0.4.

## 0.3.31

### Patch Changes

- [#66](https://github.com/ShaulLavo/ghostty-webgpu/pull/66) - Fixed multiline browser text input being sent more than once.
- [#67](https://github.com/ShaulLavo/ghostty-webgpu/pull/67) - Reject over-budget batched writes before copying their input.
- [#68](https://github.com/ShaulLavo/ghostty-webgpu/pull/68), [#69](https://github.com/ShaulLavo/ghostty-webgpu/pull/69) - Release `ghostty-webgpu-line-editor` 0.0.4. Stop output after disposal and preserve cursor placement and earlier output when editing multiline, full-width, or wide-character input.

## 0.3.30

### Patch Changes

- [#60](https://github.com/ShaulLavo/ghostty-webgpu/pull/60) [`d5e5ac3`](https://github.com/ShaulLavo/ghostty-webgpu/commit/d5e5ac3ff64ed0389d9849433af03ef71488a82c) - Breaking: the terminal now fills its element with the theme background by default, including padding and the pixels past the last full cell. The new `appearance.backgroundOpacity` (0 to 1, default 1) sets that fill's alpha; explicit cell backgrounds stay opaque. The DOM renderer no longer paints its own grid background.
  Migration: hosts that draw their own backdrop behind the terminal set `appearance: { backgroundOpacity: 0 }`. Hosts that copied `theme.background` onto the container can remove that code.

- [#60](https://github.com/ShaulLavo/ghostty-webgpu/pull/60) [`d5e5ac3`](https://github.com/ShaulLavo/ghostty-webgpu/commit/d5e5ac3ff64ed0389d9849433af03ef71488a82c) - Fixed the scrollbar appearing on wheel or focus when there is no history to scroll. Added `scrollbar: false` to remove the scrollbar and its reserved width.

## 0.3.29

### Patch Changes

- [#55](https://github.com/ShaulLavo/ghostty-webgpu/pull/55) [`5ae7932`](https://github.com/ShaulLavo/ghostty-webgpu/commit/5ae7932179de20432d6f14b00fd3d681b33d0163) - Fixed accepted keyboard input and pasted text to return the terminal viewport to the bottom after scrolling through history.

## 0.3.28

### Patch Changes

- [#53](https://github.com/ShaulLavo/ghostty-webgpu/pull/53) [`47ffa12`](https://github.com/ShaulLavo/ghostty-webgpu/commit/47ffa122f0d2c96a658ddb516f1feaee2a5a1d0d) - Breaking: terminal key bindings now live in the optional `ghostty-webgpu/hotkeys` add-on. It provides the Ghostty keymap, including macOS line and word editing shortcuts, while core input uses native VT encoding.
  Migration: install the optional `@fregat/hotkeys` peer and import `attachTerminalHotkeys` from `ghostty-webgpu/hotkeys` instead of the package root.

- [#52](https://github.com/ShaulLavo/ghostty-webgpu/pull/52) [`3befe2b`](https://github.com/ShaulLavo/ghostty-webgpu/commit/3befe2bcf5144d2d96061ae12cc796222646d57d) - Fixed vertical wheel input on the alternate screen to send cursor arrows when alternate scrolling is enabled and mouse tracking is off. Local and worker terminals follow the active cursor-key mode.

## 0.3.27

### Patch Changes

- [#50](https://github.com/ShaulLavo/ghostty-webgpu/pull/50) [`07fcc06`](https://github.com/ShaulLavo/ghostty-webgpu/commit/07fcc06c52deb54c7aedc25192c3859c7dfc69fc) - Fixed macOS Command+Left, Command+Right, and Command+Backspace editing shortcuts to move to line boundaries and delete to the line start or end.

## 0.3.26

### Patch Changes

- [#31](https://github.com/ShaulLavo/ghostty-webgpu/pull/31) [`12d910c`](https://github.com/ShaulLavo/ghostty-webgpu/commit/12d910c03986ee5eb7fa429bfedc8f6f607d8e9f) - Breaking: `onData` now delivers `{ bytes, origin }` instead of a bare `Uint8Array`, with `origin` set to `input` or `reply`. Worker terminals can follow host pixel-ratio changes through `fitEnvironment.getPixelRatio` and `fitEnvironment.subscribePixelRatio`.
  Migration: change `terminal.onData((bytes) => …)` to `terminal.onData(({ bytes, origin }) => …)`.

- [#32](https://github.com/ShaulLavo/ghostty-webgpu/pull/32) [`690f3ca`](https://github.com/ShaulLavo/ghostty-webgpu/commit/690f3ca0e5dcc2a555f1234485b35185dbd16742) - Added `ghostty-webgpu/core` for importing `GhosttyRuntime`, `GhosttyTerminal`, and `TerminalSession` without DOM or renderer code. URL-based WASM loads now use streaming compilation when available, and the experimental Canvas pixel compositor supports custom URLs and browsers without SIMD.
  To use the headless entry, import these classes from `ghostty-webgpu/core` instead of the package root.

- [#34](https://github.com/ShaulLavo/ghostty-webgpu/pull/34) [`26a0aa0`](https://github.com/ShaulLavo/ghostty-webgpu/commit/26a0aa0bbc3b7fb31226fcd4f10a767fa5e11935) - Improved displayed-text reads by reusing unchanged rows within each view while releasing superseded screen packets.

- [#35](https://github.com/ShaulLavo/ghostty-webgpu/pull/35) [`da97119`](https://github.com/ShaulLavo/ghostty-webgpu/commit/da971191e76ce37c6a18d47bdc24a157f15a4183) - Fixed discarded frame captures to preserve accepted text and remove only rows cached by the abandoned attempt.

- [#36](https://github.com/ShaulLavo/ghostty-webgpu/pull/36) [`6511178`](https://github.com/ShaulLavo/ghostty-webgpu/commit/65111787236a1a9b444a772a0d4c478dbc25fcb1) - Reduced duplicate text work for `onText` and `onTextFrame` subscribers by reading from the same retained screen history as displayed reads.

- [#41](https://github.com/ShaulLavo/ghostty-webgpu/pull/41) [`57b4301`](https://github.com/ShaulLavo/ghostty-webgpu/commit/57b4301df29d33d974ff6120a17cc38a2ebd86e3) - Reduced WebGPU glyph-atlas storage by sharing rasterized glyphs between terminals that use the same font on one device while preserving per-terminal eviction and recovery.

- [#42](https://github.com/ShaulLavo/ghostty-webgpu/pull/42) [`04a97af`](https://github.com/ShaulLavo/ghostty-webgpu/commit/04a97afc39b74b7c4ee5dcd23b0682123e44e8b8) - Added opt-in bidirectional text rendering with `bidi: true`. Selection, links, cursors, and mouse input follow the displayed cells while stored text, copy, and accessibility preserve logical text.

- [#43](https://github.com/ShaulLavo/ghostty-webgpu/pull/43) [`b896d85`](https://github.com/ShaulLavo/ghostty-webgpu/commit/b896d85518961da3ee0e02fa2d52c353b8c8dfd9) - Added opt-in programming ligatures with `ligatures`, joining supported font features across WebGPU, WebGL2, Canvas, pixel, and DOM renderers while keeping text, selection, and copy unchanged.

- [#44](https://github.com/ShaulLavo/ghostty-webgpu/pull/44) [`f6a409c`](https://github.com/ShaulLavo/ghostty-webgpu/commit/f6a409c29c81b09ee7e61f697ac6b47de2ce4940), [#48](https://github.com/ShaulLavo/ghostty-webgpu/pull/48) [`bab315b`](https://github.com/ShaulLavo/ghostty-webgpu/commit/bab315b65c177c3178b558f809189971ccce98f9) - Improved terminal text publication by reusing unchanged rows when they move and preserving accepted text and cached rows when a frame is discarded and retried.

## 0.3.25

### Patch Changes

- [#6](https://github.com/ShaulLavo/ghostty-webgpu/pull/6) [`a56a075`](https://github.com/ShaulLavo/ghostty-webgpu/commit/a56a075c3b204f4185bbdc67d5a8d6229d6d8c68) - Fixed synchronized output so the previous screen stays visible until the application finishes updating, with a one-second timeout for stalled updates.

- [#9](https://github.com/ShaulLavo/ghostty-webgpu/pull/9) [`46b13c5`](https://github.com/ShaulLavo/ghostty-webgpu/commit/46b13c56409d0022c8ff95bde33917aee0517d9f) - Fixed multiple views of one terminal showing different text by giving each view its own pending changes and acknowledgement.

- [#10](https://github.com/ShaulLavo/ghostty-webgpu/pull/10) [`a95c183`](https://github.com/ShaulLavo/ghostty-webgpu/commit/a95c183ee003db8a7b39ff8f9e1a69b1fa9b8446) - Improved row matching between frames in tall terminals while preserving row reuse and scrolling behavior.

- [#11](https://github.com/ShaulLavo/ghostty-webgpu/pull/11) [`7b5fd81`](https://github.com/ShaulLavo/ghostty-webgpu/commit/7b5fd818f99487ca4b8700448b880a0d8aa1e5c0) - Improved frame acknowledgements by counting dirty rows and cleaning native damage in one WebAssembly call while preserving failed-frame retries.

- [#12](https://github.com/ShaulLavo/ghostty-webgpu/pull/12) [`f69ae37`](https://github.com/ShaulLavo/ghostty-webgpu/commit/f69ae37ba33b2c8bb369b693e94a513a49ba29f3) - Breaking: Offscreen and collapsed terminals now pause painting by default while parsing and layout continue. Frame and text callbacks also pause until the terminal returns to view.
  Migration: set `renderWhenOffscreen: true` to keep painting and receiving frame callbacks while the terminal is offscreen.

- [#13](https://github.com/ShaulLavo/ghostty-webgpu/pull/13) [`46ea40a`](https://github.com/ShaulLavo/ghostty-webgpu/commit/46ea40a71c5c58707c46ef28245af08040f81fb4) - Improved sparse terminal updates by uploading distant edits as separate ranges instead of copying clean gaps.

- [#16](https://github.com/ShaulLavo/ghostty-webgpu/pull/16) [`31c493e`](https://github.com/ShaulLavo/ghostty-webgpu/commit/31c493e8650cfdee551701f9e32602680b3267dc) - Reduced terminal graphics memory use by growing glyph textures as needed. Cache eviction preserves visible text, and graphics recovery works after texture growth.

- [#19](https://github.com/ShaulLavo/ghostty-webgpu/pull/19) [`6348f66`](https://github.com/ShaulLavo/ghostty-webgpu/commit/6348f661bf860ea64efeec6fac4609115c59d083) - Breaking: Blinking text is steady by default, matching native Ghostty.
  Migration: set `textBlink: true` in the terminal or renderer creation options to animate blinking text.

- [#20](https://github.com/ShaulLavo/ghostty-webgpu/pull/20) [`f8f927d`](https://github.com/ShaulLavo/ghostty-webgpu/commit/f8f927dabcb2c08bf621740c1b661ddf91722bb0) - Added cell-fitted shapes for blocks, braille, sextants, and filled powerline symbols. Box drawing and outlined powerline symbols use the font's underline metrics when available.

- [#24](https://github.com/ShaulLavo/ghostty-webgpu/pull/24) [`474ca67`](https://github.com/ShaulLavo/ghostty-webgpu/commit/474ca675357dc548ec7f002031997232d82c17a5) - Improved repeated WebGPU output by skipping redraws when the terminal image is unchanged while keeping cursor, selection, resize, and recovery updates.

- [#25](https://github.com/ShaulLavo/ghostty-webgpu/pull/25) [`4fe209d`](https://github.com/ShaulLavo/ghostty-webgpu/commit/4fe209d30f82d09afd92e335c6220ac8c24531c1) - Improved WebGL2 scrolling by reusing unchanged rows in GPU memory and uploading only changed rows.

- [#29](https://github.com/ShaulLavo/ghostty-webgpu/pull/29) [`e64d6b0`](https://github.com/ShaulLavo/ghostty-webgpu/commit/e64d6b0f917c607e3169cc993a7d5a864376fcbd) - Added opt-in `writeBatched()` for asynchronous terminal output with parse acknowledgements and cancellation. `pendingWriteBytes` reports queued and worker-inflight bytes, with configurable queue limits. Existing synchronous `write()` behavior is unchanged.
  Await `writeBatched()` before using a read as a read-after-write barrier for that batched output.

- [#30](https://github.com/ShaulLavo/ghostty-webgpu/pull/30) [`cf6994f`](https://github.com/ShaulLavo/ghostty-webgpu/commit/cf6994fbc6402258a46333c67af7c6560ce24ad5) - Improved Nerd Font icons and terminal symbols so they fit the available one- or two-cell space while preserving ordinary text and emoji rendering.

- [#33](https://github.com/ShaulLavo/ghostty-webgpu/pull/33) [`e609ea8`](https://github.com/ShaulLavo/ghostty-webgpu/commit/e609ea88feb83b55e1a27c8ea3058d83db20bafc) - Fixed copying selected text in main-thread terminals and added Ctrl+Shift+C copy shortcuts on Linux and Windows.

## 0.3.24

### Patch Changes

- [#1256](https://github.com/ShaulLavo/fregat/pull/1256) [`402e9f3`](https://github.com/ShaulLavo/fregat/commit/402e9f3ad2b7aa478e0b7003649422c0f5299748) - Improved `Terminal` output performance while its default scrollbar is hidden. Accessibility values stay current, and the thumb uses its latest size and position before appearing or handling input.

## 0.3.23

### Patch Changes

- [#1248](https://github.com/ShaulLavo/fregat/pull/1248) [`7b40f8d`](https://github.com/ShaulLavo/fregat/commit/7b40f8daf886d02bb810393ebf34afc97bf2ca96) - Improved the default Canvas text renderer's CPU use during complete repaints while preserving exact glyph pixels.

## 0.3.22

### Patch Changes

- [#1206](https://github.com/ShaulLavo/fregat/pull/1206) [`89607da`](https://github.com/ShaulLavo/fregat/commit/89607da8dbf8bfe65a9ad453c812a8d780b5f4af) - Fixed initial automatic renderer selection to choose WebGL for software WebGPU adapters, including worker terminals. WebGPU terminals can repaint with a software replacement after device loss. Replacement acquisition failures reach the renderer's `onError` callback and the terminal's `error` event.

- [#1162](https://github.com/ShaulLavo/fregat/pull/1162) [`e5c8de7`](https://github.com/ShaulLavo/fregat/commit/e5c8de780a66ffb12fa941f7ff9d77d0ff1ad908) - Improved WebGL rendering efficiency for sparse terminal content. `metrics.draws` now counts the draw calls actually submitted for each frame.

- [#1229](https://github.com/ShaulLavo/fregat/pull/1229) [`917e6da`](https://github.com/ShaulLavo/fregat/commit/917e6da49cd610209ecb7d55508ed8275f76e5e6) - Improved `canvas2d-fill-text` rendering speed for rapidly scrolling terminal output.

- [#1208](https://github.com/ShaulLavo/fregat/pull/1208) [`7d6f95d`](https://github.com/ShaulLavo/fregat/commit/7d6f95d3d3ac9d924104f739c7340cfa50ed8e3e) - Changed `backend: 'auto'` and the main-thread automatic renderer to prefer WebGL on desktop Linux, where it measured lower CPU work than WebGPU. macOS and Windows still prefer hardware WebGPU, and explicit `backend: 'webgpu'` keeps its current behavior. Automatic selection continues after WebGL resource allocation failures, and managed WebGL context-loss recovery tries the remaining backends in platform order.

- [#1210](https://github.com/ShaulLavo/fregat/pull/1210) [`f6eef9d`](https://github.com/ShaulLavo/fregat/commit/f6eef9d590c8377bdb8b4442e1a79fc4668e102a) - Improved DOM rendering with contained fixed-row layout, direct plain-row text projection, and reused styles while preserving every terminal column, immutable snapshot, styled cell, selection, cursor, and wide glyph. Reused live canvas style declarations while keeping per-frame flow and padding updates. Fixed DOM `setTheme` colours when a host mutates and reapplies an RGB object.

- [#1146](https://github.com/ShaulLavo/fregat/pull/1146) [`25f35de`](https://github.com/ShaulLavo/fregat/commit/25f35de8fdd0130a51408ef409b3ae5905b8d576) - Breaking: `submittedFrame` now contains frame metadata only; read displayed text with synchronous `visibleLines()` or subscribe with `onText(({ frame, rows, rowPatches }) => …)`, disposing the returned subscription when finished. Displayed text and public renderer `onTextFrame` snapshots remain readable after later frames or disposal; `onText` delivers accepted frames in order after opening, and failures before frame acceptance preserve prior metadata, lazy text and styled snapshots. WebGL and WebGPU create owned text on demand, and accessibility is opt-in through `accessibility: {}` or `setAccessibilityEnabled(true)` with its text subscription released when disabled.

- [#1141](https://github.com/ShaulLavo/fregat/pull/1141) [`97fa72f`](https://github.com/ShaulLavo/fregat/commit/97fa72ffc9388e4273d94ec4d2e754a0e7d78575) - Breaking: Move custom drawing and overlays off `terminal.canvas` onto a separate canvas.
  Improved `canvas2d-pixels` scrolling and small edits to upload fewer pixels while preserving exact output and failed-upload recovery.
  Changed: The renderer owns `terminal.canvas` and its drawing context, and pixel mode assumes no active clip.

- [#1128](https://github.com/ShaulLavo/fregat/pull/1128) [`5636f74`](https://github.com/ShaulLavo/fregat/commit/5636f7469198f43424bd0bdc30bf8db6c09ceb61) - Fixed comparison packets to include and hash every runtime WASM asset, including the Canvas pixel compositor. Packets built with `--runtime-ref` now keep these assets tied to the selected source revision.

- [#1180](https://github.com/ShaulLavo/fregat/pull/1180) [`fb67ac0`](https://github.com/ShaulLavo/fregat/commit/fb67ac08ded224fd6579389a23796e015ee23d5c) - Improved DOM rendering of sparse rows. `renderFrameToHtml` omits default empty cell text while preserving fixed-grid run widths, wide-glyph spacing, cursor paint, selection, and styled cells.

- [#1244](https://github.com/ShaulLavo/fregat/pull/1244) [`8b2d69b`](https://github.com/ShaulLavo/fregat/commit/8b2d69bfb4e4640a99ab2c52f8f28c4cfd9f5468) - Fixed terminal taps dismissing the on-screen keyboard in iPhone Safari. The terminal input keeps focus so touch users can type and receive echoed output.

- [#1136](https://github.com/ShaulLavo/fregat/pull/1136) [`0675313`](https://github.com/ShaulLavo/fregat/commit/067531315906e6c5b6ecc73136fa4736281b84b6) - Improved WebGPU terminal scrolling by retaining unchanged rows in GPU buffers and uploading changed record ranges. WebGPU devices with multiple glyph storage batches retain their existing rendering layout.

## 0.3.21

### Patch Changes

- [#972](https://github.com/ShaulLavo/fregat/pull/972) [`74d4c92`](https://github.com/ShaulLavo/fregat/commit/74d4c92073d7b28961eb1f663e5f926ddf621e78) - Improved CPU efficiency during DOM terminal updates while keeping input and text positioning aligned with page layout and restoring terminal styles after host changes.

- [#1066](https://github.com/ShaulLavo/fregat/pull/1066) [`5d50acd`](https://github.com/ShaulLavo/fregat/commit/5d50acdbaaad9b3a9a23080632c2cf2dea2c538d) - Improved Canvas rendering efficiency when editing plain text while preserving glyph and cursor appearance.

- [#1073](https://github.com/ShaulLavo/fregat/pull/1073) [`5b0f541`](https://github.com/ShaulLavo/fregat/commit/5b0f541b666ab21e440c846f0d6af7fcead618df) - Fixed Canvas repainting after a drawing failure so retried updates refresh every affected row and preserve transparent backgrounds.

- [#1055](https://github.com/ShaulLavo/fregat/pull/1055) [`71a187b`](https://github.com/ShaulLavo/fregat/commit/71a187b52d2acd0ea53cf18bd4accb1b533de1a8) - Improved scrolling CPU efficiency in experimental Canvas pixel mode.

- [#1030](https://github.com/ShaulLavo/fregat/pull/1030) [`6baf9d0`](https://github.com/ShaulLavo/fregat/commit/6baf9d0fe0008e91190e0d61870984017cb26571) - Improved Canvas repainting for single-row plain-text edits and cursor changes. Font loading refreshes glyph bounds, and bulk writes, styled rows and pixel targets keep full-row painting.

- [#887](https://github.com/ShaulLavo/fregat/pull/887) [`6b1a415`](https://github.com/ShaulLavo/fregat/commit/6b1a4157c7818f24f9518829378c07259f2385de) - Fixed terminal comparison benchmarks failing to start Chromium when the output directory has a long path.

- [#888](https://github.com/ShaulLavo/fregat/pull/888) [`f0b3dff`](https://github.com/ShaulLavo/fregat/commit/f0b3dff6e5832b9589312d7e5618056aabf0cfa4) - Fixed terminal comparison benchmarks failing to read or write large JSON results. An interrupted or failed write preserves the last complete checkpoint.

- [#970](https://github.com/ShaulLavo/fregat/pull/970) [`d19fc4e`](https://github.com/ShaulLavo/fregat/commit/d19fc4e4904cd9888c32f3dc4c7b419ea6e7c1fb) - Terminal comparisons on macOS no longer discard a measurement when a process's fast-core time comes out a few nanoseconds above its total CPU time because of unit-conversion rounding.

- [#929](https://github.com/ShaulLavo/fregat/pull/929) [`d494dd4`](https://github.com/ShaulLavo/fregat/commit/d494dd45fb43eb0ecbd1f001af7c906a0fda4b58) - Added optional instruction counts, CPU cycles, core placement, effective-clock ratios, and CPU energy estimates to terminal comparison reports on supported systems. Existing CPU measurements and pass criteria stay unchanged.

- [#889](https://github.com/ShaulLavo/fregat/pull/889) [`51c639c`](https://github.com/ShaulLavo/fregat/commit/51c639c5f819856692fdce3f303942e6e82985b3) - Fixed browser tests registering an unused WebSocket server hook when standalone mock interception is disabled.

- [#880](https://github.com/ShaulLavo/fregat/pull/880) [`126492a`](https://github.com/ShaulLavo/fregat/commit/126492af5551a4d0c7ef1701ac38baa8a0693f11) - Added a guide for running resumable terminal performance investigations with `bun run autoresearch:checkpoint`. Saved checkpoints let a later run continue the investigation.

- [#977](https://github.com/ShaulLavo/fregat/pull/977) [`09d3cb0`](https://github.com/ShaulLavo/fregat/commit/09d3cb0a85c5a2ebd809bb3b5d2269fe7fcf59f5) - Reuse unchanged terminal rows during scrolling in the WebGL and WebGPU frame builders. Preserve exact glyph placement, colors, selection, cursor, history, and upload ranges while rebuilding incoming or changed rows.

- [#931](https://github.com/ShaulLavo/fregat/pull/931) [`c5a6fb2`](https://github.com/ShaulLavo/fregat/commit/c5a6fb2232cfe2732d0c3fe6c71cdf56ba8ccdf6) - Added `scrollbackByteLimit` to limit terminal scrollback by allocated page bytes, including the active screen. `0` clears history and disables further scrollback. Limits apply to whole pages, and positive byte limits have a minimum based on screen size.

- [#1065](https://github.com/ShaulLavo/fregat/pull/1065) [`48f8cd7`](https://github.com/ShaulLavo/fregat/commit/48f8cd7211cf4e4833e2bf1cf6398cebe1a1ef0b) - Fixed terminal link hovering to save and restore the pre-hover canvas cursor value and CSS priority, while preserving host declarations that differ from `pointer !important` on exit. Terminal output leaves host cursor styles untouched while no link is visible.

- [#1061](https://github.com/ShaulLavo/fregat/pull/1061) [`945fba5`](https://github.com/ShaulLavo/fregat/commit/945fba5f400428e2990de96d3181eb7b9f043c57) - Improved terminal scrolling by reusing unchanged native frame records while preserving cursor, selection, colour, and screen updates in WebGL and WebGPU.

- [#964](https://github.com/ShaulLavo/fregat/pull/964) [`76e4ef7`](https://github.com/ShaulLavo/fregat/commit/76e4ef778442b0b7bcdf048ec4f35229f3a6394b) - Add a headless terminal correctness comparison and dated results.

- [#1025](https://github.com/ShaulLavo/fregat/pull/1025) [`f171549`](https://github.com/ShaulLavo/fregat/commit/f171549d50b71ac58a95249fb9f1b1983fd5d538) - Improved `readTextRows` allocation behavior for accented and CJK terminal text. Text snapshots keep the same text and immutable cell values.

- [#1009](https://github.com/ShaulLavo/fregat/pull/1009) [`b4e5264`](https://github.com/ShaulLavo/fregat/commit/b4e526490217841d304a83b22b4fe987afd44a98) - Reduce copied terminal text snapshot work while preserving accepted-frame text and immutable cell data.

- [#933](https://github.com/ShaulLavo/fregat/pull/933) [`24d5bba`](https://github.com/ShaulLavo/fregat/commit/24d5bba2995db064bf15f1cb311c86bd57b5826b) - Improved WebGPU glyph uploads by removing an intermediate copy of glyph data.

- [#932](https://github.com/ShaulLavo/fregat/pull/932) [`0acaa1a`](https://github.com/ShaulLavo/fregat/commit/0acaa1a46f699d3bf5b6f14a788a2691f9a8c356) - Fixed worker terminal shutdown confirming disposal before GPU cleanup finished. Shutdown now waits for pending device acquisition and recovery, and reports a timeout if cleanup cannot finish, including while the worker is idle.

## 0.3.20

### Patch Changes

- 2de9687: Reuse the last successfully parsed RGB brush during packed Canvas drawing while preserving draw-time errors and alpha.
- 32b822e: Reduce glyph cache key construction in the packed Canvas renderer.
- 039d66a: Project DOM rows directly from owned packed cells and retain lazy immutable styled frame snapshots.
- cb6efff: Reuse unchanged Canvas rows during output and viewport scrolling while preserving full native row reads and appearance invalidation.

## 0.3.17

### Patch Changes

- f78b378: Measure WebGPU through production default device ownership and coordinated submission. Read adapter provenance from the renderer's actual device, and join encoded commands to their submitted group before qualifying presentation feedback.

## 0.3.16

### Patch Changes

- ef362cb: Retain unchanged DOM rows when cursor appearance forwards an equal renderer theme, while refreshing geometry and publishing the cursor frame.
- 324667b: Refresh glyph resources when browser fonts load or fail, including replacements with unchanged fitted metrics.
- a5a8f0e: Build the packed Canvas compositor from Zig with the same memory ownership, RGBA arithmetic, scalar/SIMD modes and Wasm API.

## 0.3.15

### Patch Changes

- 367e5a7: Reject regressing or nonfinite benchmark CPU counters before aggregation and retain the rejected process ID and counter values in the failure message.
- fda88dc: Retain packed Canvas glyph stamps when terminal appearance forwarding updates the theme.
- 0bd8659: Preserve native selection identities across repeated unchanged worker layouts. Keep native operation and result codes in worker failure diagnostics.

## 0.3.14

### Patch Changes

- f45f31d: Share the default WebGPU device across terminals and submit their separate canvas command buffers together in one render turn. Retain independent terminal resources, device leases, and frame snapshots before delivering callbacks.
- 518168b: Acquire a fresh WebGPU device when a terminal worker recovers from device loss.

## 0.3.13

### Patch Changes

- 332cf31: Refresh WebGPU viewport rows after scrolling while retaining unchanged cell and glyph records.
- 833e553: Add an explicit experimental Canvas pixel paint mode with a lazily loaded packed WASM compositor, and preserve native cell ownership in both Canvas paint modes. The main terminal entry accepts the renderer mode; the worker entry reports an explicit capability error for Canvas modes.
- 8d4694a: Use the shared hotkeys dispatcher for terminal focus, named commands and exported default/shell binding packs. Original input claims stay synchronous; generated input reaches the existing main native owner once.
- cddda9a: Pack WebGPU glyph uploads into 80-byte records while retaining native glyph data and atlas generation tracking.
- bd6975b: Reject classic link-provider registration when its validation getter disposes the resolver, keeping the disposed registry empty.
- aba7b9b: Preserve pending accessibility announcements while replaying the displayed frame, and verify submitted accessibility controls across packaged main and worker terminals.
- 8d4694a: Connect terminal hotkeys directly to one owned original-input boundary. Preserve synchronous main-host claims, native modes and independent dispatcher lifetime while keeping general extension registration separate.
- 771dbbe: Upload one bounding changed span per WebGL instance buffer and count the actual requested bytes, preserving native row notifications and full-grid rendering.
- 74ce1a5: Upload one bounding span per changed WebGPU instance buffer and count the actual bytes requested.
- 0cbad9f: Commit the worker canvas CSS dimensions from its fitted frame geometry so high pixel ratios retain the intended display size.
- c2383f2: Connect packaged worker link hover, keyboard discovery and activation to owned native OSC8 and cell snapshots. Keep providers, extension contributions and activation callbacks on the host, reject stale completions after each provider await, and preserve synchronous main-terminal activation.
- 4872bf9: Connect native-owned selection gestures and atomic copy readback to the packaged worker terminal, with synchronous pointer ownership and activation-preserving default clipboard writes.
- e78192e: Publish extension input and event dispatch only for interested handlers, and keep native runtime exports on a shared immutable receiver shape across instances.

## 0.3.11

### Patch Changes

- 7bf879b: Remove trailing whitespace from the ZWJ emoji font license so staged diff checks pass.
- fad6890: Extract local native execution ownership and publish an owned submitted-frame summary for coherent text, cursor and layout observations. Preserve synchronous main-entry authority and commit viewport state before resize observers paint.
- b055a27: Add bounded, generation-tagged custom OSC observation transport from the official native parser through terminal sessions.
- b8ae7a0: Add shared benchmark browser provenance and headed-acceptance guards without changing browser launch flags.
- 74bf7d5: Add the packaged worker terminal source entry and preserve asynchronous key ownership, initial fitted resize events, retained inactive cursor settings and native grids while auto-fit hosts are unmeasurable. Keep atomic output open-only, announce it through accessibility and retain captured geometry when observers reenter. Preserve structured worker opening failures through host cleanup.
- b830dee: Activate public extension presets and typed handles, claim original input before native encoding, and preserve separate keyless text actions after composition commits and cancellation.
- 857159e: Cancel the returned frame handle when a supplied clock disposes the render scheduler during its frame request, releasing queued frame work after teardown.
- de0bf61: Keep worker output announcements pending until a submitted frame includes the posted write. Preserve ordinary, newline and atomic output notifications across queued pre-output frames, and announce newly submitted direct-producer output alongside host writes.

## 0.3.10

### Patch Changes

- c0dc2ac: Skip absent extension contribution groups during attachment. Keep fresh handles and independent disposal while removing empty array creation and traversal for inert extensions.
- e4818e1: Bundle the maintained native compatibility verifier to Node-compatible ESM before launching its Node probe, preserving runtime identity and binary compatibility assertions.
- c4bdd00: Expose native printing-unit text measurement and live terminal geometry, capturing prompt geometry and committing native revisions before observers run.

## 0.3.9

### Patch Changes

- 0df200c: Reuse unchanged Canvas terminal rows through bounded scroll-by-blit, with exact row matching and cursor-safe repainting. Respect scheduled row membership when a render source returns additional rows.
- 2093eff: Gate benchmark renderer frame callbacks during delayed-output controls, including frames queued before the hold. Add real main-terminal, native-worker and xterm hold/release correctness checks.
- 2737859: Pin official libghostty-vt native unknown OSC callbacks and record reproducible WASM provenance.
- fffe237: Add an inactive internal extension lifecycle scaffold with transactional setup, indexed hooks and scoped cleanup. Public activation and performance qualification remain pending.
- 2afc489: Add a deterministic rolling-slow comparison fixture with one viewport-fitting ASCII log line per frame.

## 0.3.0

### Minor Changes

- Add a damage-aware DOM renderer after Canvas2D in the automatic backend chain. Export `renderFrameToHtml` and `snapshotRenderState` for styled terminal frames rendered under Node, sharing live row markup, selection and cursor styling. Frame snapshots retain immutable cell colors and styles. `Terminal.onFrame` reports painted viewport row indices for frame observers. Font fitting uses DOM measurement when Canvas2D is unavailable.

## 0.2.0

### Minor Changes

- Remove the xterm facade and stylesheet exports. Browser integrations use the native `Terminal` from `ghostty-webgpu`, with byte-based PTY traffic and automatic fitting. Remove facade-only declarations, parity tooling, and replacement fixtures.
