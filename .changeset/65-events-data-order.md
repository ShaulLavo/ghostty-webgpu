---
'ghostty-webgpu': patch
---

All `data` listeners and extensions hear bytes in the order they were produced, even when one of them writes or sends input from its handler. On the page, replies still arrive before `write()` returns. If a listener disposes a page terminal while an earlier listener is inside `write()`, only the first reply to that write arrives, and extensions no longer hear it.
