import { Motion, Recall } from './model.js'

export interface KeyStroke {
  readonly key: string
  readonly ctrl?: boolean
  readonly alt?: boolean
  readonly shift?: boolean
  readonly meta?: boolean
}

/** Editing actions a key stroke can map to. */
export const Action = {
  ...Motion,
  ...Recall,
  backspace: 'backspace',
  delete: 'delete',
  killWord: 'kill-word',
  killStart: 'kill-start',
  killEnd: 'kill-end',
  yank: 'yank',
  search: 'search',
  cancelSearch: 'cancel-search',
  clear: 'clear',
  eof: 'eof',
  interrupt: 'interrupt',
  complete: 'complete',
  submit: 'submit',
  newline: 'newline',
} as const
export type Action = (typeof Action)[keyof typeof Action]
export type EditCommand =
  | { readonly kind: Action }
  | { readonly kind: 'insert'; readonly text: string }

const plain: Readonly<Record<string, Action>> = {
  ArrowLeft: Action.left,
  ArrowRight: Action.right,
  Home: Action.start,
  End: Action.end,
  ArrowUp: Action.previous,
  ArrowDown: Action.next,
  Backspace: Action.backspace,
  Delete: Action.delete,
  Enter: Action.submit,
  Tab: Action.complete,
  Escape: Action.cancelSearch,
}
const control: Readonly<Record<string, Action>> = {
  a: Action.start,
  e: Action.end,
  b: Action.left,
  f: Action.right,
  w: Action.killWord,
  u: Action.killStart,
  k: Action.killEnd,
  y: Action.yank,
  l: Action.clear,
  d: Action.eof,
  c: Action.interrupt,
  r: Action.search,
  g: Action.cancelSearch,
  ArrowLeft: Action.wordLeft,
  ArrowRight: Action.wordRight,
}
const alt: Readonly<Record<string, Action>> = {
  b: Action.wordLeft,
  f: Action.wordRight,
  Enter: Action.newline,
}

export function keyCommand(stroke: KeyStroke): EditCommand | undefined {
  if (stroke.meta || (stroke.ctrl && stroke.alt)) return undefined
  if (stroke.shift && (stroke.ctrl || stroke.alt)) return undefined
  if (stroke.key === 'Enter' && stroke.shift) return { kind: Action.newline }
  if (stroke.shift && [...stroke.key].length !== 1) return undefined
  if (stroke.ctrl)
    return action(control[stroke.key.length === 1 ? stroke.key.toLowerCase() : stroke.key])
  if (stroke.alt) return action(alt[stroke.key])
  const command = plain[stroke.key]
  if (command) return { kind: command }
  if ([...stroke.key].length === 1 && stroke.key >= ' ') return { kind: 'insert', text: stroke.key }
  return undefined
}

function action(kind: Action | undefined): EditCommand | undefined {
  return kind ? { kind } : undefined
}
