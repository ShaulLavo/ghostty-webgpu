import { fileURLToPath } from 'node:url'
import type { ExpectedCase } from '@waffle-os/runtime/testing/page-runner/framework'

export const macKeybindingsFile = fileURLToPath(
  new URL('../../../src/dom/tests/mac-keybindings.browser.test.ts', import.meta.url),
)

export const macKeybindingsCases = [
  {
    file: macKeybindingsFile,
    fullName: 'preserves synchronous key hook ordering and screen-reader browser defaults',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:32:0',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName:
      'main macOS core without a keymap > sends the Ghostty line-editing text in legacy mode',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:105:0',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName:
      'main macOS core without a keymap > sends the Ghostty line-editing text in kitty mode',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:105:1',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName:
      'main macOS core without a keymap > leaves Command+letter to the browser and types nothing',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:123:0',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName:
      'main macOS core without a keymap > still reports Command+letter to a program that asked for modified keys',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:136:0',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName:
      'worker macOS core without a keymap > sends the Ghostty line-editing text in legacy mode',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:105:2',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName:
      'worker macOS core without a keymap > sends the Ghostty line-editing text in kitty mode',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:105:3',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName:
      'worker macOS core without a keymap > leaves Command+letter to the browser and types nothing',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:123:1',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName:
      'worker macOS core without a keymap > still reports Command+letter to a program that asked for modified keys',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:136:1',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName: 'keeps typing the letter for Super on Linux',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:149:0',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName: 'keeps linux keys on the VT encoder path',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:173:0',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName: 'keeps windows keys on the VT encoder path',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:173:1',
    timeoutMs: 15000,
    retries: 0,
  },
  {
    file: macKeybindingsFile,
    fullName: 'honors claims, disabled input, composition, extra modifiers, and key hooks',
    sourceKey: 'src/dom/tests/mac-keybindings.browser.test.ts:207:0',
    timeoutMs: 15000,
    retries: 0,
  },
] satisfies readonly ExpectedCase[]
