---
'ghostty-webgpu': patch
---

Opening a worker terminal in Firefox no longer fails with a timeout when Firefox's compositor stalls. Firefox can block the worker's WebGL context creation for 10–20 s on a loaded machine, so `open`, and requests sent before it finishes, now wait up to 60 s before the worker is treated as hung. Other worker requests keep the 15 s limit.
