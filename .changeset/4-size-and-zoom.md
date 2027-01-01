---
'ghostty-webgpu': patch
---

Size and zoom:

- `autoFit` keeps the last column and row when the cells fit the host exactly, also at fractional browser zoom.
- Page terminals with a fixed grid redraw at the right resolution when the display scale changes.
- Worker terminals with a fixed grid use the cell width, height and pixel ratio you set, even if the display scale changes while they open. A later font or scale change still measures the cells again.
- Changing the font size of a worker terminal with a fixed grid no longer shows half-written synchronized output.
- Programs that ask for size reports get them before your `resize` listeners run. In `ghostty-webgpu/core`, size queries and saved state stay correct when a callback throws during a resize.
- In right-to-left pages the grid starts at the left edge, in line with the input field, links and search marks.
- File names keep their working directory after a program switches between 80 and 132 columns or clears the alternate screen.
