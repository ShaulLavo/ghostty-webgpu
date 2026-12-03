---
'ghostty-webgpu': patch
---

Calling `clear()` or `tryClear()` from a terminal's own write callback now throws a `GhosttyError` with operation `terminal.reentry`.
