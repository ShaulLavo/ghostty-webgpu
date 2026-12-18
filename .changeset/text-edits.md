---
'ghostty-webgpu': patch
---

Fix text input that was lost or stuck. A shortcut or editing key that the input method leaves alone
during a composition now sends the composed text and then the key. On Android, Backspace after a
swiped word deletes that word. Word deletes from soft keyboards and keys without a `code` reach the
terminal. The hotkeys add-on no longer reports Shift for a shifted character that started no chord.
