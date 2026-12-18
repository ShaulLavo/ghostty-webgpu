---
'ghostty-webgpu': patch
---

Loading a font for ligatures no longer risks freezing the page in Safari. A WebKit bug can hang a page for good when a stream's reader is released, and reading the font did that twice.
