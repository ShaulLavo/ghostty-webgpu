import { FormatterFormat, FormatterOption, GhosttyResult, TerminalData } from './abi.js'
import { assertGhosttyResult, createGhosttyError } from './error.js'
import { requireLayout } from './memory.js'
import { readNativeBuffer } from './native-buffer.js'
import type { GhosttyTerminal } from './terminal.js'
import type { TerminalSelectionFormatOptions } from './types.js'
import { TerminalSelectionFormat } from './types.js'

const decoder = new TextDecoder()

function nativeFormatterFormat(format: TerminalSelectionFormatOptions['format']): FormatterFormat {
  switch (format) {
    case undefined:
    case TerminalSelectionFormat.plain:
      return FormatterFormat.Plain
    case TerminalSelectionFormat.vt:
      return FormatterFormat.Vt
    case TerminalSelectionFormat.html:
      return FormatterFormat.Html
    default:
      throw createGhosttyError('terminal.getSelection', `Unknown format: ${String(format)}`)
  }
}

// A nonzero selection is a borrowed range snapshot; zero formats the installed selection.
export function readSelectionText(
  terminal: GhosttyTerminal,
  options: TerminalSelectionFormatOptions,
  selection = 0,
): string | undefined {
  const format = nativeFormatterFormat(options.format)
  const { memory, layouts, exports } = terminal.runtime
  const size = 4 + requireLayout(layouts, 'GhosttySelection').size
  const pointer = memory.borrow(size)
  let formatter = 0
  try {
    const range = selection || pointer + 4
    if (selection === 0) {
      const result = exports.ghostty_terminal_get(terminal.handle, TerminalData.Selection, range)
      if (result === GhosttyResult.NoValue) return undefined
      assertGhosttyResult('ghostty_terminal_get(SELECTION)', result)
    }
    assertGhosttyResult(
      'ghostty_formatter_terminal_new',
      exports.ghostty_formatter_terminal_new(0, pointer, terminal.handle),
    )
    formatter = memory.takeOpaque(pointer, 'ghostty_formatter_terminal_new')
    assertGhosttyResult(
      'ghostty_formatter_set(SELECTION)',
      exports.ghostty_formatter_set(formatter, FormatterOption.Selection, range),
    )
    const settings: readonly [FormatterOption, number][] = [
      [FormatterOption.Emit, format],
      [FormatterOption.Unwrap, Number(options.unwrap ?? true)],
      [FormatterOption.Trim, Number(options.trim ?? true)],
    ]
    for (const [option, value] of settings) {
      memory.view.setUint32(pointer, value, true)
      assertGhosttyResult(
        'ghostty_formatter_set',
        exports.ghostty_formatter_set(formatter, option, pointer),
      )
    }
    const bytes = readNativeBuffer(memory, 'ghostty_formatter_format_buf', (buffer, length, out) =>
      exports.ghostty_formatter_format_buf(formatter, buffer, length, out),
    )
    if (!bytes) return undefined
    return decoder.decode(bytes)
  } finally {
    if (formatter !== 0) exports.ghostty_formatter_free(formatter)
    memory.release(pointer, size)
  }
}
