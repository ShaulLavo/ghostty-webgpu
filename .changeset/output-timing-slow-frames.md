---
'ghostty-webgpu': patch
---

`outputTiming` keeps the real `drawnAt` and `presentedAt` of a frame that arrives several quiet periods after the output stops. A drawn frame now waits for its presentation. A pending frame is given up after the terminal spends 2 s visible since the output went quiet, whatever `quietMs` is, instead of after two more quiet periods. Time hidden does not count toward the 2 s, and a released render hold starts them again. A write made by an `outputTiming` listener now keeps the next burst's `firstOutputAt` at or before its `lastOutputAt`, and disposing the terminal or removing the last listener cancels the tracker's pending animation frame.
