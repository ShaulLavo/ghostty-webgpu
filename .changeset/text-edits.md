---
'ghostty-webgpu': patch
---

Send word deletes that the browser reports only as an edit, as it does for keys without a `code`.
Control with a V key remapped to Backspace or Delete deletes instead of pasting. The hotkeys add-on
no longer reports Shift for a shifted character that started no chord.
In Firefox on a Mac, Option as Alt sends `ESC b` for Option+B instead of `b`.
