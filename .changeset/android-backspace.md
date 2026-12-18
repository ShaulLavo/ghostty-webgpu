---
'ghostty-webgpu': patch
---

Fix Backspace with Android keyboards. After typed, swiped or clipboard text, HeliBoard's Backspace
did nothing, and neither did the first Backspace after a word swiped on Google's keyboard. A
composition that an undo interrupts no longer blocks the keys after it, and one that a line break
interrupts is no longer lost.
