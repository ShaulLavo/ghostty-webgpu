---
'ghostty-webgpu': patch
---

Handle Mac and AltGr keys as Ghostty does, and send a multi-line edit once.

On macOS, Command with a letter no longer types the letter. Cmd+Left, Cmd+Right, Cmd+Backspace,
Option+Left and Option+Right now send Ghostty's line-editing text without the hotkeys add-on, in
main and worker terminals. `TerminalKeyInput` gains an optional `macos` field that selects this
encoding.

On Windows, AltGr characters such as `@` reach the program as text. On Windows and Linux, a number
pad whose decimal key types a comma sends a comma. In Chromium, text with line
breaks inserted as a single edit is no longer sent twice.
