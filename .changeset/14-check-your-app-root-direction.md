---
'ghostty-webgpu': patch
---

The terminal's root element sets `direction: ltr`, and a `direction` rule in your stylesheet for `.ghostty-webgpu` no longer applies. `paintTerminalViewport` now wraps its canvas in a `div`, so the canvas is no longer a direct child of the host.
