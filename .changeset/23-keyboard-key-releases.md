---
'ghostty-webgpu': patch
---

Programs that ask for key releases through the Kitty keyboard protocol now get them for Shift, Control, Alt, Super, Caps Lock and Num Lock during composition. When the terminal loses focus, held keys are released with the modifiers that are still down.
