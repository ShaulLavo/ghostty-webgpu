---
'ghostty-webgpu': patch
---

Pooled terminals can now share a worker when their fonts have the same bytes and descriptors. Reusing a buffer for a different font no longer changes which glyphs a new terminal draws.
