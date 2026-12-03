---
'ghostty-webgpu': patch
---

`GhosttyTerminal.serializeState()` and `TerminalSession.serializeState()` return the complete terminal state as Ghostty snapshot bytes. Pass them as `state` to `createTerminal()` or `TerminalSession.create()` to restore both screens, scrollback, cursor, modes and saved modes, per-screen Kitty keyboard stacks, colors and cursor defaults, and unfinished input: a split UTF-8 character or short CSI on any terminal, or up to 4 KiB for one created with `serializable: true`. Restoring sends no replies. When the stream can't be cut yet, `serializeState()` throws `SerializeStateDeferredError` with a `reason`; retry after the next write. The wasm now includes upstream's `snapshot` feature. A terminal callback that writes into its own terminal during that terminal's write now throws a `GhosttyError` with operation `terminal.reentry`; queue such writes until the write returns.
