---
'ghostty-webgpu': patch
---

`attachTerminalHotkeys` accepts `clear`, which replaces the built-in scrollback clear for `terminal.clear` so hosts that keep their own copy of the output clear it too. Like the built-in, it is skipped on the alternate screen.
