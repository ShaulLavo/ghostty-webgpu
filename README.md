# ghostty-webgpu

Ghostty's unpatched `libghostty-vt` compiled to WebAssembly, paired with a Zig frame builder and automatic WebGPU, WebGL2, Canvas 2D, and DOM fallback. Published on npm at `0.3.36` and synced weekly with upstream Ghostty.

| Benchmark              | ghostty-webgpu             | vs. xterm.js 6.0, ghostty-web 0.4, Wraith 0.6.1, Restty 0.3                                                             |
| ---------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Linux PC CPU, 34 cells | 26 wins, 5 even, 3 losses  | 0.71x median whole-browser CPU vs. best competitor                                                                      |
| M1 Mac CPU, 34 cells   | 24 wins, 9 even, 1 loss    | 0.77x median whole-browser CPU vs. best competitor                                                                      |
| M1 Mac CPU energy      | 20 wins, 4 even, 10 losses | Wraith leads several full-screen redraws                                                                                |
| Download, Brotli       | 269.2 KiB main auto        | 3.3x smaller than Wraith 879.0 KiB, 2.1x smaller than Restty 559.3 KiB; xterm.js 84.1 and ghostty-web 146.1 are smaller |

```sh
bun add ghostty-webgpu
```

```ts
import { Terminal } from 'ghostty-webgpu'

const terminal = await Terminal.create()
await terminal.open(document.getElementById('terminal')!)
terminal.onData(({ bytes }) => terminal.write(bytes))
terminal.write('hello from ghostty\r\n')
```

Give `#terminal` a CSS height. Import `ghostty-webgpu/worker` for dedicated or pooled `OffscreenCanvas` workers.

[Live demo and site](https://ghostty.shaulavo.dev/) · [Docs](https://ghostty.shaulavo.dev/docs/) · [Full benchmarks](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/benchmarks.md) · [Overview and architecture](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/overview.md) · [MIT license](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/LICENSE)
