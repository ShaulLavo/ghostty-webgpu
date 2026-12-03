---
'ghostty-webgpu': patch
---

`GhosttyTerminal.serializeState()` and `TerminalSession.serializeState()` return the complete terminal state as Ghostty snapshot bytes. Pass them as `state` to `createTerminal()` or `TerminalSession.create()` to restore both screens, scrollback, cursor, modes and saved modes, per-screen Kitty keyboard stacks, colors and cursor defaults, and, for a terminal created with `serializable: true`, an escape sequence of up to 4 KiB that was still unfinished. Restoring sends no replies. When the stream can't be cut yet, `serializeState()` throws `SerializeStateDeferredError` with a `reason`; retry after the next write. The wasm now includes upstream's `snapshot` feature.
