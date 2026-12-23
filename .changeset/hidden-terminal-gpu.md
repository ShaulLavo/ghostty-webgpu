---
'ghostty-webgpu': patch
---

Create no GPU context for a terminal that opens hidden until it is first shown. When it is shown, the next Canvas paint has the current text and the GPU starts after that. This also holds when the pixel compositor cannot be loaded: the first frames then use `fillText`.
