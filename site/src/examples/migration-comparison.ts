export const migrationComparison = [
  { from: 'new Terminal(opts)', to: 'await Terminal.create(opts)' },
  {
    from: 'term.onData(text => send(encoder.encode(text)))',
    to: 'term.onData(({ bytes }) => send(bytes))',
  },
  { from: 'term.open(host)', to: 'await term.open(host)' },
  { from: 'term.resize(cols, rows)', to: 'term.setAppearance({ grid: { columns: cols, rows } })' },
  { from: 'term.buffer.active.getLine(i)', to: 'term.readLines(i, i + 1)' },
] as const

export const migrationRendererOption = "{ rendererMode: 'canvas2d-pixels' }"
