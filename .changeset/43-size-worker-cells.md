---
'ghostty-webgpu': patch
---

Worker terminals with a fixed grid use the cell width, height and pixel ratio you set, even if the display scale changes while they open. A later font or scale change still measures the cells again.
