---
'ghostty-webgpu': patch
---

Programs that ask for key releases through the Kitty keyboard protocol now get a release when you let go of a held key during composition. If Shift turns keypad Left into 4, the release follows the last key that repeated. When the terminal loses focus, it releases held keys with the modifiers from the latest key event.
