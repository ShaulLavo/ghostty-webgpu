---
'ghostty-webgpu': patch
---

On pages that set `box-sizing: border-box` on every element, a screen painted with `paintTerminalViewport` now has the same size as the live terminal. With padding, it used to be smaller and changed size when the terminal opened.
