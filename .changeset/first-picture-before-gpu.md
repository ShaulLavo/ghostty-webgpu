---
'ghostty-webgpu': patch
---

Show the first picture of a terminal before its GPU start. When `releaseSurface()` came before the first frame, `prepareSurface()` drew the picture in time, but creating the GPU context then held it back from the screen.
