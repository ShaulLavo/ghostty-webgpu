---
'ghostty-webgpu': patch
---

On the page, `ligatures: true` checks the fonts of the terminal's own document. It checks again after `moveTo` and when a matching font finishes loading. The browser does not announce a font that was already loaded when you added it, so add it before the first `prepareSurface()` or call `clearTextureAtlas()` afterwards.
