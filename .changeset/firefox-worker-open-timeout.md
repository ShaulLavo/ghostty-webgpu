---
'ghostty-webgpu': patch
---

Worker terminals in Firefox no longer fail with a timeout when Firefox's compositor stalls. Firefox can block a worker's WebGL context creation for 10–20 s on a loaded machine. While a worker is opening a terminal, every request sent to it, including from other terminals in the same pool, now waits up to 60 s before the worker is treated as hung. Other requests keep the 15 s limit. Disposing a terminal while its open fails now completes right away instead of waiting out that limit. If the worker's cleanup after that failed open fails too, `dispose()` rejects with the cleanup failure.
