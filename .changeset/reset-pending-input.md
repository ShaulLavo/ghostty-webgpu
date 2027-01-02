---
'ghostty-webgpu': patch
---

Resetting a terminal now discards pending clipboard reads and touch clicks waiting for a link lookup. The new `connection.capture()` lets an input owner check that a delayed result still belongs to the same program.

Both terminal entries accept `inputHooks.inputDisabled`. While it returns true, the terminal blocks new user and programmatic input, including `sendInput()`, `paste()`, `key()` and `sendGeneratedInput()`. Key releases, selection, Copy and local scrolling still work. Input owners can check `connection.disabled` before starting a clipboard read.
