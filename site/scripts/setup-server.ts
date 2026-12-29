import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { TerminalPane } from '../src/examples/react-terminal.js'

const pane = renderToString(createElement(TerminalPane))
await Bun.write(
  'index.html',
  `<!doctype html><main id="terminal" style="height:320px">${pane}</main><script type="module" src="./scripts/setup-client.ts"></script>`,
)
