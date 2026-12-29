# Install ghostty-webgpu

Use npm in your app. The package includes JavaScript, declarations, the worker and four Wasm files. You do not need Zig or a local Ghostty build.

```sh
npm install ghostty-webgpu
```

## Open a terminal

Start with the [README example](../README.md#start-with-npm) in a Vite app. For a fresh directory, run `npm init -y` and `npm install -D vite@8.3.1` as well. Give the host a height before opening. The terminal fits the grid and follows size changes.

The [main-thread example](../site/src/examples/minimal.ts) echoes input locally. The [worker example](../site/src/examples/worker.ts) uses the same function if the browser lacks worker support. To run it, save both files next to [main.ts](../site/src/examples/start-worker.ts) and put a monospace font in `public/mono.woff2`. Run `npx vite build` and `npx vite preview`. Type to check echo. Await disposal before reusing the worker host.

For a shell, remove local echo. Send both input and terminal replies to the PTY once. The [WebSocket client](../site/src/examples/websocket.ts) and [local Bun server](../site/src/examples/pty-server.ts) show how to limit pending output. For migration, see the [xterm.js guide](../site/src/content/docs/docs/start/xterm.mdx).

## Ship the Wasm files

Serve `ghostty-vt.wasm` and `bridge.wasm` as `application/wasm`. Serve module scripts as JavaScript. A router that returns the app's HTML for a missing file can produce a compilation error even with HTTP 200.

The main entry also uses `canvas-compose.wasm` for pixel rendering. Its default loader can try `canvas-compose-scalar.wasm` when SIMD validation fails. The first Canvas frames can fall back to `fillText`. Explicit `canvas2d-pixels` mode needs a working compositor. The worker uses GPU rendering and needs its own font URL or bytes.

### Vite 8.3.1

The production build needs no Ghostty plugin, asset imports or copy step. Set Vite's base to the URL where you serve the app, for example `npx vite build --base /projects/terminal/`. Vite emits a hashed core, bridge and worker script. It inlines the two small Canvas files as `data:` URLs. If your policy limits fetches to the same origin, use `--assetsInlineLimit 0` to emit files instead.

### Bun 1.4.4

A default `bun build index.html` leaves the module-relative URLs in the JavaScript and emits neither the Wasm files nor the worker. For a page served at `/projects/terminal/`, keep the bundled script two directories below the Wasm files. Place the worker and all its chunks next to that script.

```sh
bun build ./index.html --outdir dist --minify --public-path /projects/terminal/ \
  --chunk-naming 'assets/js/[name]-[hash].[ext]'
pkg=node_modules/ghostty-webgpu
cp "$pkg"/*.wasm dist/
# For the worker example, also copy its scripts and your font.
cp "$pkg"/dist/worker/entry.js "$pkg"/dist/worker/chunk-*.js dist/assets/js/
cp public/mono.woff2 dist/
```

Serve the contents of `dist/` at that URL. If your app uses a different directory layout, set the URLs explicitly.

## Preload Wasm for an always-open terminal

Only preload on pages that open a main-thread terminal on every visit and serve assets over HTTP/2 or newer. The browser can then fetch the core and bridge while it downloads your JavaScript.

In all 30 cold Chromium comparisons on simulated 4G over HTTP/2, the Vite quick start showed text and accepted typing sooner with preloads (median paired savings of 184 ms and 191 ms respectively, with median first text dropping from 1,040 to 851 ms), but on HTTP/1.1 first text took 74 ms longer.

For the single-page Vite app above, put this in `vite.config.ts`. Vite supplies the deployment base (including `--base /projects/terminal/`) and the hashed filenames on each build.

```ts title="vite.config.ts"
import type { UserConfig } from 'vite'

const attrs = { rel: 'preload', as: 'fetch', type: 'application/wasm', crossorigin: true }
let base: string
const wasm = new Set(['ghostty-vt.wasm', 'bridge.wasm'])

export default {
  plugins: [
    {
      name: 'preload-terminal',
      apply: 'build',
      configResolved(config) {
        base = config.base
      },
      transformIndexHtml(_, { bundle }) {
        return Object.values(bundle ?? {})
          .filter((file) => file.type === 'asset' && file.names.some((name) => wasm.has(name)))
          .map(({ fileName }) => ({ tag: 'link', attrs: { ...attrs, href: base + fileName } }))
      },
    },
  ],
} satisfies UserConfig
```

For other builds, put these links in `<head>` and match the URLs to the files your terminal fetches. Keep `crossorigin` even on the same origin so the browser can reuse each request.

```html
<link
  rel="preload"
  as="fetch"
  type="application/wasm"
  crossorigin
  href="/ghostty/ghostty-vt.wasm"
/>
<link rel="preload" as="fetch" type="application/wasm" crossorigin href="/ghostty/bridge.wasm" />
```

## Host assets yourself

To choose the URLs, copy the four Wasm files to `ghostty/` beside your page. For workers, put the matching `dist/worker/entry.js` and `dist/worker/chunk-*.js` in `ghostty/worker/`. Update them together. Keep the worker script on the page's origin.

Copy [hosted.ts](../site/src/examples/hosted.ts). Pass `mainAssets` to the main entry's `Terminal.create()`. For the worker, pass `{ ...workerAssets, fonts }` to the worker entry's `Terminal.create()`. The main override selects one compositor, so point it at the scalar file if needed. Use absolute URLs so nested routes and worker modules agree on the file locations.

A same-origin policy can allow Wasm compilation with `script-src 'self' 'wasm-unsafe-eval'`. Allow the worker in `worker-src`, fetches in `connect-src` and fonts in `font-src`. Check the [troubleshooting guide](troubleshooting.md#the-browser-fails-to-load-a-wasm-file) if startup fails.

## Server rendering

Render an empty, sized host on the server. Import the terminal in a browser effect. The [React example](../site/src/examples/react-terminal.ts) uses [minimal.ts](../site/src/examples/minimal.ts) and an abort signal so cleanup works while creation or opening is pending. Keep the terminal out of React state. Pass output to the terminal directly.

## Entry points

- `ghostty-webgpu` exports the main-thread terminal.
- `ghostty-webgpu/worker` exports the worker terminal and pool.
- `ghostty-webgpu/core` exports the headless runtime and sessions.
- `ghostty-webgpu/hotkeys` needs the optional `@shaulavo/hotkeys` peer.

Each Wasm file has a package export, for example `ghostty-webgpu/bridge.wasm`. To work on the package itself, see [development](development.md).
