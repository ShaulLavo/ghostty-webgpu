# ghostty-webgpu

Ghostty's unpatched `libghostty-vt` compiled to WebAssembly, paired with a Zig frame builder and automatic WebGPU, WebGL2, Canvas 2D, and DOM fallback.

| Benchmark              | ghostty-webgpu             | vs. xterm.js 6.0, ghostty-web 0.4, Wraith 0.6.1, Restty 0.3                                                             |
| ---------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Linux PC CPU, 34 cells | 26 wins, 5 even, 3 losses  | 0.71x median whole-browser CPU vs. best competitor                                                                      |
| M1 Mac CPU, 34 cells   | 24 wins, 9 even, 1 loss    | 0.77x median whole-browser CPU vs. best competitor                                                                      |
| M1 Mac CPU energy      | 20 wins, 4 even, 10 losses | Wraith leads several full-screen redraws                                                                                |
| Download, Brotli       | 269.2 KiB main auto        | 3.3x smaller than Wraith 879.0 KiB, 2.1x smaller than Restty 559.3 KiB; xterm.js 84.1 and ghostty-web 146.1 are smaller |

## Start with npm

In a Vite app, give the terminal room to draw. Add this to `index.html` and put the TypeScript below in `main.ts`.

```sh
npm install ghostty-webgpu
```

```html
<div id="terminal" style="height: 20rem"></div>
<script type="module" src="./main.ts"></script>
```

```ts
import { Terminal } from 'ghostty-webgpu'

const terminal = await Terminal.create()
await terminal.open(document.getElementById('terminal')!)
terminal.onData(({ bytes, origin }) => {
  if (origin === 'input') terminal.write(bytes)
})
terminal.writeln('Hello from Ghostty.')
terminal.focus()
```

Run `npx vite build` and `npx vite preview`. Type into the terminal to see local echo. For a shell, forward all input and replies to the PTY and write its output back. Call `terminal.dispose()` when the view closes.

[Bundlers, workers and React](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/use-in-your-app.md) · [Moving from xterm.js](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/site/src/content/docs/docs/start/xterm.mdx) · [PTY example](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/site/src/examples/websocket.ts)

[Live demo and site](https://ghostty.shaulavo.dev/) · [Docs](https://ghostty.shaulavo.dev/docs/) · [Full benchmarks](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/benchmarks.md) · [Overview and architecture](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/docs/overview.md) · [MIT license](https://github.com/ShaulLavo/ghostty-webgpu/blob/main/LICENSE)
