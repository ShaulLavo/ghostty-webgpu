---
'ghostty-webgpu': patch
---

Startup and events:

- Programs that enable mode 2031 are told when `setColorScheme()` or `setAppearance()` switches between dark and light.
- When a `selection`, `scroll`, `resize` or `appearance` listener changes that state again, the listeners and extension handlers after it receive the current state. They can hear the same value twice, but never an old one last.
- `scroll` and `selection` events held back until the terminal opens also carry the current state.
- On the page, replies to earlier queries go out before replies that a title or bell listener causes, so a program no longer ends up with an old color scheme or size.
