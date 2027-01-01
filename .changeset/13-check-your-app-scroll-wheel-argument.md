---
'ghostty-webgpu': patch
---

In `ghostty-webgpu/core`, `TerminalSession.scrollWheel(delta)` no longer takes a second argument for sideways motion. Skip the call for a sideways wheel.
