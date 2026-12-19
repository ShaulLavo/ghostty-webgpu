import { expect, test } from 'vitest'
import { keyLetter, terminalKeyCode } from '../../index.js'

test('the public key code follows remaps and keeps keypad keys distinct', () => {
  const code = (key: string, code: string, keyCode = 0) => terminalKeyCode({ key, code, keyCode })
  expect(code('Backspace', 'CapsLock')).toBe('Backspace')
  expect(code('Backspace', 'KeyV')).toBe('Backspace')
  expect(code('Enter', 'NumpadEnter')).toBe('NumpadEnter')
  expect(code('ArrowLeft', 'Numpad4')).toBe('NumpadLeft')
  expect(code('Unidentified', 'Numpad5', 12)).toBe('NumpadBegin')
  expect(code('Enter', '')).toBe('')
})

test('the public shortcut letter follows the layout and falls back only for missing or composing codes', () => {
  expect(keyLetter({ code: 'Period', keyCode: 86 })).toBe('V')
  expect(keyLetter({ code: 'KeyV', keyCode: 75 })).toBe('K')
  expect(keyLetter({ code: 'KeyV', keyCode: 8 })).toBeUndefined()
  expect(keyLetter({ code: 'KeyV', keyCode: 0 })).toBe('V')
  expect(keyLetter({ code: 'KeyV', keyCode: 229 })).toBe('V')
})
