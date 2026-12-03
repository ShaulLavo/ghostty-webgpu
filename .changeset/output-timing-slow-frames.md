---
'ghostty-webgpu': patch
---

`outputTiming` keeps the real `drawnAt` and `presentedAt` of a frame that arrives several quiet periods after the output stops. A drawn frame now waits for its presentation. A pending frame is given up 2 s after the output went quiet, whatever `quietMs` is, instead of after two more quiet periods. The 2 s start again when the terminal is shown after being hidden and when a render hold releases the output. A write made by an `outputTiming` listener now keeps the next burst's `firstOutputAt` at or before its `lastOutputAt`, and disposing the terminal or removing the last listener cancels the tracker's pending animation frame.
