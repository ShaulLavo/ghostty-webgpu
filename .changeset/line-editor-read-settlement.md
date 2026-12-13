---
'@ghostty-webgpu/line-editor': patch
---

`read()` now waits for the terminal to finish the line before it returns or reports an abort. Output written immediately afterward stays visible, and Ctrl-C leaves the next prompt intact.
