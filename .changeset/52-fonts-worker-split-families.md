---
'ghostty-webgpu': patch
---

Worker terminals join ligatures in a family split by `unicodeRange`, whatever the order of its files. If several files of a family can draw ASCII, they now use the built-in list of about 70 ligatures instead of the first file's own table.
