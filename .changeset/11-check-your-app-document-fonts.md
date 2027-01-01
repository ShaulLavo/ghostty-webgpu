---
'ghostty-webgpu': patch
---

A terminal in a same-origin iframe or popup now draws with the fonts of its own document. A family that only the parent page loaded falls back to another font there, so load it in the iframe as well.
