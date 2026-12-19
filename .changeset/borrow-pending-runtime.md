---
'ghostty-webgpu': patch
---

A borrowed runtime may still be loading. Pass the promise from `GhosttyRuntime.create()` as `runtime: { kind: 'borrowed', runtime }` and the terminal downloads its renderer at the same time, instead of after the runtime is ready.
