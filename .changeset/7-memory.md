---
'ghostty-webgpu': patch
---

Memory:

- A terminal whose iframe or popup was closed no longer keeps that document in memory. Its last frame stays readable, and `moveTo` can show it elsewhere.
- Worker terminals release the font buffers you passed in once they are set up.
