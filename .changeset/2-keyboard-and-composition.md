---
'ghostty-webgpu': patch
---

Keyboard and composition:

- Pasting during composition no longer leaves unfinished text on screen or stops the arrow keys, Backspace and Enter.
- With `bidi`, composed text and the input method's window follow the cursor you see. Composed text hides while the cursor is scrolled out of view.
- Programs that ask for key releases through the Kitty keyboard protocol get them for Shift, Control, Alt, Super, Caps Lock and Num Lock during composition. When the terminal loses focus, held keys are released with the modifiers that are still down.
- Pressing Shift, Control, Alt or Super alone in a Kitty program no longer clears the selection or jumps to the bottom, so Ctrl+Shift+C works there.
