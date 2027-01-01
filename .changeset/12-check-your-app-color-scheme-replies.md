---
'ghostty-webgpu': patch
---

Programs that enable mode 2031 are told when `setColorScheme()` or `setAppearance()` switches between dark and light. The notice reaches `onData` as a reply. Write only data with `origin: 'input'` back to the terminal, because a listener that writes every reply back can loop forever.
