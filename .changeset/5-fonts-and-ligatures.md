---
'ghostty-webgpu': patch
---

Fonts and ligatures:

- On the page, `ligatures: true` checks the fonts of the terminal's own document. It checks again after `moveTo` and when a matching font finishes loading. The browser does not announce a font that was already loaded when you added it, so add it before the first `prepareSurface()` or call `clearTextureAtlas()` afterwards.
- Worker terminals join ligatures in a family split by `unicodeRange`, whatever the order of its files. If several files of a family can draw ASCII, they now use the built-in list of about 70 ligatures instead of the first file's own table.
- In WebKit, a loaded font added between `open()` and the first `prepareSurface()` gets the right cell size.
