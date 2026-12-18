---
'ghostty-webgpu': patch
---

Fix three keyboard bugs. With NumLock off, the number pad's arrows, Home, End, Page Up, Page Down,
Insert and Delete act as those keys instead of typing digits. With `screenReaderMode` on, each typed
key is sent once. With `macOptionIsMeta` on, Option+D sends `ESC d` instead of `ESC ∂`; pass the
same predicate to `attachTerminalHotkeys`.
