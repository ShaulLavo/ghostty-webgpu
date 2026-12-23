---
'ghostty-webgpu': patch
---

Stop a WebGPU start when its terminal is disposed. No device is requested and no canvas is claimed for it, and other terminals waiting for the same device still get it.
