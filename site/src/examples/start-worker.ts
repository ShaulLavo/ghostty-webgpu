import { mountWorker } from './worker.js'

const host = document.getElementById('terminal')!
const font = new URL('./mono.woff2', document.baseURI)
export const terminal = await mountWorker(host, font.href)
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) void terminal.dispose()
})
