# @ghostty-webgpu/line-editor

## 0.0.6

### Patch Changes

- 05d821d: Use the published npm package name in the installation example.

## 0.0.5

### Patch Changes

- 38b9b5d: `read()` now waits for the terminal to finish the line before it returns or reports an abort. Output written immediately afterward stays visible, and Ctrl-C leaves the next prompt intact.
