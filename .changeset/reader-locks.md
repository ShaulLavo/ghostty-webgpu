---
'ghostty-webgpu': patch
---

Loading a font for ligatures from a URL no longer risks freezing the page in Safari. A WebKit bug can hang a page for good when a stream's reader is released, and the download ended with that call.
