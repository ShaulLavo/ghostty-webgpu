---
'ghostty-webgpu': patch
---

Use `releaseSurface()` to free a covered terminal's canvas backing while output continues. Call `prepareSurface()` before uncovering it to submit the current image and publish its text. Both methods work on the main thread and in dedicated and pooled workers.
