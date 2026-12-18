---
'ghostty-webgpu': patch
---

On macOS, the Command keys that Ghostty uses for itself no longer reach the program. Cmd+Up and
Cmd+Down typed `A` and `B` in bash, and Cmd with Home, End, Page Up, Page Down or Enter also sent
escape sequences. With the hotkeys add-on, Cmd+Up and Cmd+Down now jump between the prompts a shell
marks with OSC 133. `scrollByPrompt(delta)` does the same from code.
