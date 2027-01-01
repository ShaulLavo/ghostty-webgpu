---
'ghostty-webgpu': patch
---

When a `selection`, `scroll`, `resize` or `appearance` listener changes that state again, the listeners and extension handlers after it receive the current state. They can hear the same value twice, but never an old one last.
