---
'ghostty-webgpu': patch
---

A terminal whose iframe or popup was closed no longer keeps that document in memory. Its last frame stays readable, and `moveTo` can show it elsewhere.
