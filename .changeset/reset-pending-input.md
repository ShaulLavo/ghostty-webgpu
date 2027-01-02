---
'ghostty-webgpu': patch
---

Resetting a terminal now discards pending clipboard reads and touch clicks waiting for a link lookup. Both terminal entries accept `inputHooks.inputDisabled` to pause input while keeping selection, Copy and local scrolling available.
