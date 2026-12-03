---
'ghostty-webgpu': patch
---

`outputTiming` keeps the real `drawnAt` and `presentedAt` of a frame that arrives several quiet periods after the output stops. A drawn frame now waits for its presentation, and a pending frame is given up only 2 s after the output went quiet instead of after two more quiet periods.
