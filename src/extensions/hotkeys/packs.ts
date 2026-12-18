import type { Binding, Platform } from '@shaulavo/hotkeys'
import { macEditingKeys } from '../../dom/mac-editing-keys.js'

function defaults(
  modifier: string,
  clipboardModifier: string,
  scrollModifier: string,
): readonly Binding[] {
  const bindings: readonly Binding[] = [
    { keys: `${clipboardModifier}+C`, command: 'terminal.copy' },
    { keys: `${clipboardModifier}+A`, command: 'terminal.selectAll' },
    {
      keys: `${clipboardModifier}+K`,
      command: 'terminal.clear',
      context: 'Terminal && mode == normal',
    },
    { keys: `${modifier}+=`, command: 'terminal.fontSizeIncrease' },
    { keys: `${modifier}+Shift++`, command: 'terminal.fontSizeIncrease' },
    { keys: `${modifier}+-`, command: 'terminal.fontSizeDecrease' },
    { keys: `${modifier}+0`, command: 'terminal.fontSizeReset' },
    { keys: `${scrollModifier}+Home`, command: 'terminal.scrollToTop' },
    { keys: `${scrollModifier}+End`, command: 'terminal.scrollToBottom' },
    { keys: `${scrollModifier}+PageUp`, command: 'terminal.scrollPageUp' },
    { keys: `${scrollModifier}+PageDown`, command: 'terminal.scrollPageDown' },
  ]
  return bindings.map((binding) => ({ context: 'Terminal', source: 'default', ...binding }))
}

// Core sends these too; binding them keeps a host's shallower binding from taking the chord.
const macTextBindings: readonly Binding[] = macEditingKeys.map(({ code, modifier, text }) => ({
  keys: `${modifier}+${code}`,
  command: 'terminal.sendKeystroke',
  args: { text },
  context: 'Terminal && screenReader == off',
  source: 'default',
}))

const macPromptBindings: readonly Binding[] = ['Meta', 'Meta+Shift'].flatMap((modifiers) => [
  {
    keys: `${modifiers}+ArrowUp`,
    command: 'terminal.scrollToPreviousPrompt',
    context: 'Terminal',
    source: 'default',
  },
  {
    keys: `${modifiers}+ArrowDown`,
    command: 'terminal.scrollToNextPrompt',
    context: 'Terminal',
    source: 'default',
  },
])

export const ghosttyKeymap: Record<Platform, readonly Binding[]> = {
  mac: defaults('Meta', 'Meta', 'Meta').concat(macTextBindings, macPromptBindings),
  linux: defaults('Ctrl', 'Ctrl+Shift', 'Shift'),
  windows: defaults('Ctrl', 'Ctrl+Shift', 'Shift'),
}

const controlLetters = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', (letter) => `Ctrl+${letter}`)
const readlineKeys = [
  'Alt+B',
  'Alt+F',
  'Alt+D',
  'Alt+Backspace',
  'Alt+Delete',
  'Alt+C',
  'Alt+L',
  'Alt+U',
  'Alt+T',
  'Alt+Y',
  'Alt+R',
  'Alt+<',
  'Alt+>',
  'Alt+.',
  'Alt+_',
  'Alt+?',
  'Alt+/',
  'Alt+\\',
  'Alt+#',
  'Alt+*',
  'Alt+~',
]

export const terminalShellKeysPack: readonly Binding[] = controlLetters
  .concat(readlineKeys)
  .map((keys) => ({
    keys,
    command: 'terminal.sendKeystroke',
    args: { keystroke: keys },
    context: 'Terminal',
    source: 'pack',
  }))
