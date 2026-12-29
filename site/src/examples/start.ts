import { mountTerminal } from './minimal.js'

export const terminal = await mountTerminal(document.getElementById('terminal')!)
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) terminal.dispose()
})
