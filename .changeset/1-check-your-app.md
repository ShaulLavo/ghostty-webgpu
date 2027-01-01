---
'ghostty-webgpu': patch
---

Changes to check in your app:

- A terminal in a same-origin iframe or popup now draws with the fonts of its own document. A family that only the parent page loaded falls back to another font there, so load it in the iframe as well.
- `onData` now sends a reply when the color scheme changes and the program has enabled mode 2031. Write only data with `origin: 'input'` back to the terminal. A listener that writes every reply back can loop forever.
- In `ghostty-webgpu/core`, `TerminalSession.scrollWheel(delta)` no longer takes a second argument for sideways motion. Skip the call for a sideways wheel.
- The terminal's root element sets `direction: ltr`, and a `direction` rule in your stylesheet for `.ghostty-webgpu` no longer applies. `paintTerminalViewport` now wraps its canvas in a `div`, so the canvas is no longer a direct child of the host.
