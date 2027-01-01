---
'ghostty-webgpu': patch
---

Programs that ask for size reports get them before your `resize` listeners run. In `ghostty-webgpu/core`, size queries and saved state stay correct when a callback throws during a resize.
