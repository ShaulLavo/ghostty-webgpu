---
'ghostty-webgpu': patch
---

In WebKit, a loaded font added between `open()` and the first `prepareSurface()` gets the right cell size.
