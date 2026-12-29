import { createElement } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { TerminalPane } from '../src/examples/react-terminal.js'

const host = document.querySelector('main')!
const font = new URL('./mono.woff2', document.baseURI).href

async function start() {
  if (location.search === '?worker') return import('../src/examples/start-worker.js')
  return import('../src/examples/start.js')
}

async function hosted() {
  const { mainAssets, workerAssets } = await import('../src/examples/hosted.js')
  const { Terminal } = await import('ghostty-webgpu')
  const { Terminal: Worker } = await import('ghostty-webgpu/worker')
  const local = await Terminal.create({ ...mainAssets, rendererMode: 'canvas2d-pixels' })
  await local.open(host)
  local.dispose()
  const worker = await Worker.create({
    ...workerAssets,
    fonts: [{ family: 'Mono', source: { url: font } }],
  })
  await worker.open(host)
  await worker.dispose()
}

if (location.search === '?react') {
  const pane = createElement(TerminalPane)
  let root = hydrateRoot(host, pane)
  Object.assign(window, {
    unmount: () => root.unmount(),
    remount() {
      root = createRoot(host)
      root.render(pane)
    },
  })
} else {
  host.replaceChildren()
  Object.assign(window, { hosted })
  void start().then(({ terminal }) => Object.assign(window, { echoTerminal: terminal }))
}
