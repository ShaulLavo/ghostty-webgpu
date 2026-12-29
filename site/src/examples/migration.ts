import type { Terminal as Xterm } from '@xterm/xterm'
import type { Terminal } from 'ghostty-webgpu'

type XtermMember =
  | keyof Xterm
  | `options.${keyof Xterm['options']}`
  | `buffer.active.${keyof Xterm['buffer']['active']}`

export const migration = [
  ['write', 'write', 'Main-thread parsing finishes before write returns. Await worker writes.'],
  ['writeln', 'writeln', 'Append a carriage return and line feed.'],
  ['onData', 'onData', 'Forward bytes to the PTY, including terminal replies.'],
  ['onBinary', 'onData', 'The same listener receives binary mouse reports.'],
  ['onResize', 'onResize', 'Both events carry cols and rows.'],
  ['onTitleChange', 'on', "Subscribe to 'title' for the new title."],
  ['onBell', 'on', "Subscribe to 'bell'."],
  ['onRender', 'onFrame', 'Read the submitted row numbers from the rows array.'],
  ['options.theme', 'setTheme', 'Use RGB objects and a 256-entry palette.'],
  ['options.fontFamily', 'setFont', 'Pass family and size together or change either one.'],
  ['options.cursorStyle', 'setCursor', 'Pass style and blink together or change either one.'],
  ['buffer.active.length', 'lineCount', 'Count retained history and active rows.'],
  ['buffer.active.getLine', 'readLines', 'The start row is inclusive and the end is exclusive.'],
  [
    'getSelection',
    'getSelection',
    'Choose plain, VT or HTML. An empty selection returns undefined.',
  ],
  ['select', 'selectRange', 'Pass start and end points with inclusive x and y coordinates.'],
  ['selectAll', 'selectAll', 'Select all retained rows.'],
  ['scrollLines', 'scrollBy', 'Scroll by a row delta.'],
  ['scrollToLine', 'scrollToRow', 'Scroll to a retained row.'],
  ['input', 'sendInput', 'Send raw bytes or text. Use paste for bracketed paste.'],
  ['loadAddon', 'use', 'Install a native extension.'],
  ['registerLinkProvider', 'registerLinkProvider', 'Supply a native link provider.'],
  ['attachCustomKeyEventHandler', 'connectInput', 'Claim or pass input on the main thread.'],
  ['focus', 'focus', 'Focus the terminal input.'],
  ['blur', 'blur', 'Remove focus from the input.'],
  ['dispose', 'dispose', 'Await disposal on the worker entry.'],
] as const satisfies readonly (readonly [XtermMember, keyof Terminal, string])[]
