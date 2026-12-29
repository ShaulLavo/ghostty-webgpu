import { SearchPhase, type TerminalApi } from 'ghostty-webgpu'

export async function findErrors(terminal: TerminalApi) {
  const subscription = terminal.on('search', ({ phase, count, index }) => {
    if (phase !== SearchPhase.complete) return
    console.log(index === null ? 'No matches' : `Match ${index + 1} of ${count}`)
  })

  try {
    await terminal.search('error')
  } catch (cause) {
    subscription.dispose()
    throw cause
  }
  return {
    next: () => terminal.searchNext(),
    previous: () => terminal.searchPrevious(),
    close() {
      subscription.dispose()
      return terminal.clearSearch()
    },
  }
}
