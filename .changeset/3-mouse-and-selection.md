---
'ghostty-webgpu': patch
---

Mouse and selection:

- A sideways wheel or swipe no longer scrolls history. With Shift held, either direction still does.
- Programs that read the mouse get both directions of a diagonal wheel movement, a second button pressed while the first is held, and the back and forward buttons as buttons 8 and 9. Back and forward used to arrive as wheel up and down.
- On a fixed grid with its own cell size, mouse positions in pixels stay inside the terminal.
- Clicks reach the last column of a fixed terminal that is exactly as wide as its host while there is no history to scroll.
- Ctrl+Shift+C copies a selection made in a worker terminal while its surface is released.
