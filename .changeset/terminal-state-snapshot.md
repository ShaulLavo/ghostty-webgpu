---
'ghostty-webgpu': patch
---

`GhosttyTerminal.serializeState()` and `TerminalSession.serializeState()` return the complete terminal state as Ghostty snapshot bytes. Pass them as `state` to `createTerminal()` or `TerminalSession.create()` to restore both screens, scrollback, cursor, modes and saved modes, per-screen Kitty keyboard stacks, and an escape sequence that was still unfinished. Restoring sends no replies. The wasm now includes upstream's `snapshot` feature.
