---
'ghostty-webgpu': patch
---

On WebGPU, a screen rebuilt from `onText` row patches now keeps every changed line when a listener draws again at the same size. Text callbacks can run before the caret, links and scrollbar update.
