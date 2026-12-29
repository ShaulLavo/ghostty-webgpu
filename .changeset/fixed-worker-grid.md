---
'ghostty-webgpu': patch
---

Keep worker terminals running when an application resizes a fixed grid with `setAppearance`. WebGL and WebGPU now repaint at the new size in both dedicated and shared workers.
