---
'ghostty-webgpu': patch
---

All Canvas pixel painters on a page now share one WebAssembly memory instead of making one each.
Browsers limit how many memories a page and its workers may have, and every terminal's startup
painter used one until garbage collection. The page keeps the shared memory, which can grow to 2 GiB.
