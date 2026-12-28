---
'ghostty-webgpu': patch
---

Save an open main-thread terminal with `serializeState()` and restore it with `Terminal.create({ state, autoFit: false })`. The new terminal keeps the saved grid, both screens, scrollback and modes. Await batched writes before saving.
