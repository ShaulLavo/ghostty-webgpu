---
'ghostty-webgpu': patch
---

Fix four keyboard bugs. With NumLock off, the number pad's arrows, Home, End, Page Up, Page Down,
Insert and Delete act as those keys instead of typing digits. A key that Linux remaps to Backspace,
Delete, Enter or Escape, such as Caps Lock in Colemak, sends that key, also when a worker encodes
it. With `screenReaderMode` on, each typed key is sent once. With `macOptionIsMeta` on, Option+D
sends `ESC d` instead of `ESC ∂`; pass the same predicate to `attachTerminalHotkeys`.
