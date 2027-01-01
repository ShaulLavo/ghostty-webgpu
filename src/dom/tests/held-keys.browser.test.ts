import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Terminal as WorkerTerminal } from '../../../dist/worker/index.js'
import { GhosttyRuntime } from '../../core/runtime.js'
import { InputDecision } from '../../extensions/types.js'
import { RendererMode } from '../../render/shared/types.js'
import { requireWorkerWebGl } from '../../render/tests/worker-webgl-capability.js'
import { testFontUrl } from '../../tests/fonts.js'
import type { TerminalOutputReady } from '../../worker/protocol.js'
import type { InputPlatform } from '../input.js'
import { Terminal } from '../terminal.js'
import { inputFixture } from './input-fixture.js'

let runtime: GhosttyRuntime
beforeAll(async () => {
  runtime = await GhosttyRuntime.create()
})
afterAll(() => runtime.dispose())

const a = { code: 'KeyA', key: 'a' }
const s = { code: 'KeyS', key: 's' }
const shift = { code: 'ShiftLeft', key: 'Shift', shiftKey: true }
const command = { code: 'MetaLeft', key: 'Meta' }
const altGraph = { ctrlKey: true, altKey: true, modifierAltGraph: true }
/** What browsers can report for any key while an input method is active. */
const hidden = { key: 'Process', keyCode: 229 }
const separator = { code: 'NumpadDecimal', key: ',' }

type Press = readonly [down: KeyboardEventInit, up: KeyboardEventInit]
const pairs: readonly {
  readonly name: string
  readonly platform?: InputPlatform
  readonly flags?: number
  readonly key: Press
  readonly shifted?: boolean
  readonly pressed: string
  readonly released: string
}[] = [
  {
    name: 'keypad Left that Shift turned into 4',
    key: [
      { code: 'Numpad4', key: 'ArrowLeft' },
      { code: 'Numpad4', key: '4', shiftKey: true },
    ],
    shifted: true,
    pressed: '\x1b[57417u',
    released: '\x1b[57417;2:3u',
  },
  {
    name: 'keypad Left that Shift turned into 4, with alternate keys reported',
    flags: 31,
    key: [
      { code: 'Numpad4', key: 'ArrowLeft' },
      { code: 'Numpad4', key: '4', shiftKey: true },
    ],
    shifted: true,
    pressed: '\x1b[57417u',
    released: '\x1b[57417;2:3u',
  },
  {
    name: 'keypad Left with its name hidden',
    key: [
      { code: 'Numpad4', key: 'ArrowLeft' },
      { code: 'Numpad4', ...hidden },
    ],
    pressed: '\x1b[57417u',
    released: '\x1b[57417;1:3u',
  },
  {
    name: 'a W position remapped to Backspace, with its name hidden',
    key: [
      { code: 'KeyW', key: 'Backspace' },
      { code: 'KeyW', ...hidden },
    ],
    pressed: '\x1b[127u',
    released: '\x1b[127;1:3u',
  },
  {
    name: 'a W position that stopped being Backspace',
    key: [
      { code: 'KeyW', key: 'Backspace' },
      { code: 'KeyW', key: 'w' },
    ],
    pressed: '\x1b[127u',
    released: '\x1b[127;1:3u',
  },
  {
    name: 'a keypad comma',
    key: [separator, separator],
    pressed: '\x1b[57416u',
    released: '\x1b[57416;1:3u',
  },
  {
    name: 'a keypad comma with its name hidden',
    key: [separator, { ...separator, ...hidden }],
    pressed: '\x1b[57416u',
    released: '\x1b[57416;1:3u',
  },
  {
    name: 'AltGr text with its name hidden',
    platform: 'windows',
    key: [
      { code: 'KeyQ', key: '@', ...altGraph },
      { code: 'KeyQ', ...hidden, ...altGraph },
    ],
    pressed: '\x1b[64u',
    released: '\x1b[64;1:3u',
  },
]

/** A worker terminal learns after the key whether it sent anything. */
const acknowledged = () => new Promise((resolve) => setTimeout(resolve))

const endings = ['a key up', 'a key up while composing', 'blur'] as const

describe.each([false, true])('worker %s', (worker) => {
  describe.each(endings)('on %s', (ending) => {
    it.each(pairs)('releases $name as the key it was', async (pair) => {
      const { platform = 'linux', flags = 11, key, shifted, pressed, released } = pair
      using input = await inputFixture(runtime, platform, {}, { worker })
      input.session.write(`\x1b[>${flags}u`)
      input.key('keydown', key[0])
      expect(input.output).toEqual([pressed])
      if (shifted) input.key('keydown', shift)
      const composing = ending === 'a key up while composing'
      if (composing) input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
      input.output.length = 0
      if (ending === 'blur') input.controller.interrupt()
      else input.key('keyup', { ...key[1], isComposing: composing })
      expect(input.output[0]).toBe(released)
    })
  })

  it('releases a key macOS hid the release of before its next press', async () => {
    using input = await inputFixture(runtime, 'mac', {}, { worker })
    input.session.write('\x1b[>11u')
    input.key('keydown', { ...command, metaKey: true })
    input.key('keydown', { ...s, metaKey: true })
    input.key('keyup', command)
    await acknowledged()
    input.output.length = 0
    input.key('keydown', s)
    input.key('keyup', s)
    input.controller.interrupt()
    expect(input.output).toEqual(['\x1b[115;1:3u', '\x1b[115u', '\x1b[115;1:3u'])
  })

  it('releases a key macOS hid the release of when its next press composes', async () => {
    using input = await inputFixture(runtime, 'mac', {}, { worker })
    input.session.write('\x1b[>11u')
    input.key('keydown', { ...command, metaKey: true })
    input.key('keydown', { ...s, metaKey: true })
    input.key('keyup', command)
    await acknowledged()
    input.output.length = 0
    input.textarea.dispatchEvent(new CompositionEvent('compositionstart'))
    input.key('keydown', { ...s, isComposing: true })
    input.key('keyup', { ...s, isComposing: true })
    expect(input.output).toEqual(['\x1b[115;1:3u'])
  })

  it.each(['a key up', 'blur'])('releases a key first seen repeating, on %s', async (ending) => {
    using input = await inputFixture(runtime, 'linux', {}, { worker })
    input.session.write('\x1b[>11u')
    input.key('keydown', { ...a, repeat: true })
    input.key('keydown', { ...a, repeat: true })
    await acknowledged()
    if (ending === 'blur') input.controller.interrupt()
    else input.key('keyup', a)
    expect(input.output).toEqual(['\x1b[97;1:2u', '\x1b[97;1:2u', '\x1b[97;1:3u'])
  })

  it('releases keypad Left before its repeats become 4', async () => {
    using input = await inputFixture(runtime, 'linux', {}, { worker })
    const four = { code: 'Numpad4', key: '4', shiftKey: true }
    input.session.write('\x1b[>11u')
    input.key('keydown', { code: 'Numpad4', key: 'ArrowLeft' })
    input.key('keydown', { code: 'Numpad4', key: 'ArrowLeft', repeat: true })
    input.key('keydown', shift)
    await acknowledged()
    input.output.length = 0
    input.key('keydown', { ...four, repeat: true })
    input.key('keydown', { ...four, repeat: true })
    input.key('keyup', four)
    expect(input.output).toEqual([
      '\x1b[57417;2:3u',
      '\x1b[57403;2:2u',
      '\x1b[57403;2:2u',
      '\x1b[57403;2:3u',
    ])
  })

  it('owes no release for a Command key that sent nothing', async () => {
    using input = await inputFixture(runtime, 'mac', {}, { worker })
    input.key('keydown', { ...command, metaKey: true })
    input.key('keydown', { ...s, metaKey: true })
    input.key('keyup', command)
    await acknowledged()
    input.session.write('\x1b[>11u')
    input.key('keydown', s)
    input.key('keyup', s)
    expect(input.output).toEqual(['\x1b[115u', '\x1b[115;1:3u'])
  })

  it('sends no release for a silent key whose repeats become another key', async () => {
    using input = await inputFixture(runtime, 'mac', {}, { worker })
    input.key('keydown', { ...command, metaKey: true })
    input.key('keydown', { ...s, metaKey: true })
    input.key('keyup', command)
    input.session.write('\x1b[>11u')
    // A worker terminal has not answered yet.
    input.key('keydown', { code: 'KeyS', key: 'Backspace', repeat: true })
    await acknowledged()
    input.key('keydown', { code: 'KeyS', key: 'Backspace', repeat: true })
    await acknowledged()
    input.key('keyup', { code: 'KeyS', key: 'Backspace' })
    expect(input.output).toEqual(['\x1b[127;1:2u', '\x1b[127;1:2u', '\x1b[127;1:3u'])
  })

  it.each(['a key up', 'blur'])('owes no release for a silent repeat, on %s', async (ending) => {
    using input = await inputFixture(runtime, 'linux', {}, { worker })
    input.key('keydown', shift)
    await acknowledged()
    input.key('keydown', { ...shift, repeat: true })
    input.session.write('\x1b[>11u')
    if (ending === 'blur') input.controller.interrupt()
    else input.key('keyup', { ...shift, shiftKey: false })
    expect(input.output).toEqual([])
  })

  it.each(['a key up', 'blur'])('owes no release for a silent Shift, on %s', async (ending) => {
    using input = await inputFixture(runtime, 'linux', {}, { worker })
    input.session.write('\x1b[>3u')
    input.key('keydown', shift)
    await acknowledged()
    input.session.write('\x1b[>11u')
    if (ending === 'blur') input.controller.interrupt()
    else input.key('keyup', { ...shift, shiftKey: false })
    expect(input.output).toEqual([])
  })

  it('still releases a key whose repeats sent nothing', async () => {
    using input = await inputFixture(runtime, 'mac', {}, { worker })
    input.key('keydown', s)
    input.key('keydown', { ...command, metaKey: true })
    input.key('keydown', { ...s, metaKey: true, repeat: true })
    await acknowledged()
    input.session.write('\x1b[>11u')
    input.key('keyup', s)
    expect(input.output).toEqual(['s', '\x1b[115;1:3u'])
  })

  it('releases a key that sent nothing until it repeated', async () => {
    using input = await inputFixture(runtime, 'mac', {}, { worker })
    input.key('keydown', { ...command, metaKey: true })
    input.key('keydown', { ...s, metaKey: true })
    await acknowledged()
    input.session.write('\x1b[>11u')
    input.key('keydown', { ...s, metaKey: true, repeat: true })
    await acknowledged()
    input.key('keyup', { ...s, metaKey: true })
    expect(input.output).toEqual(['\x1b[115;9:2u', '\x1b[115;9:3u'])
  })

  it.each([
    { name: 'A', down: a, up: { code: 'KeyA', key: 'A', shiftKey: true }, sent: '97:65;2' },
    {
      name: 'Equal',
      down: { code: 'Equal', key: '=' },
      up: { code: 'Equal', key: '+', shiftKey: true },
      sent: '61:43;2',
    },
    {
      name: 'the French 1 key after Shift went up',
      down: { code: 'Digit1', key: '1', shiftKey: true },
      up: { code: 'Digit1', key: '&' },
      sent: '49;1',
    },
    {
      name: 'A under a hidden name',
      down: a,
      up: { ...a, ...hidden, shiftKey: true },
      sent: '97;2',
    },
  ])('reports what $name types on its release', async ({ down, up, sent }) => {
    using input = await inputFixture(runtime, 'linux', {}, { worker })
    input.session.write('\x1b[>15u')
    input.key('keydown', down)
    input.output.length = 0
    input.key('keyup', up)
    expect(input.output).toEqual([`\x1b[${sent}:3u`])
  })

  it('reports the letter under Option when Option is Alt', async () => {
    const hooks = { macOptionIsMeta: () => true }
    using input = await inputFixture(runtime, 'mac', hooks, { worker })
    input.session.write('\x1b[>15u')
    input.key('keydown', { code: 'KeyD', key: '∂', altKey: true })
    input.output.length = 0
    input.key('keyup', { code: 'KeyD', key: 'Î', altKey: true, shiftKey: true })
    expect(input.output).toEqual(['\x1b[100:68;4:3u'])
  })

  it('releases a key whose press moved focus away and back', async () => {
    let interrupt: (() => void) | undefined
    const claimKey = () => {
      interrupt?.()
      return false
    }
    using input = await inputFixture(runtime, 'linux', {}, { worker, claimKey })
    input.session.write('\x1b[>11u')
    interrupt = () => input.controller.interrupt()
    input.key('keydown', { ...a, ctrlKey: true })
    interrupt = undefined
    input.controller.interrupt()
    expect(input.output).toEqual(['\x1b[97;5u', '\x1b[97;5:3u'])
  })
})

it('releases a key after its input owner moved focus away and back', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'width:360px;height:180px'
  document.body.append(host)
  const terminal = await Terminal.create({
    runtime: { kind: 'borrowed', runtime },
    rendererMode: RendererMode.canvas2dFillText,
  })
  onTestFinished(() => {
    terminal.dispose()
    host.remove()
  })
  await terminal.open(host)
  const output: string[] = []
  terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  terminal.connectInput(() => {
    terminal.blur()
    terminal.focus()
    return InputDecision.pass
  })
  terminal.write('\x1b[>11u')
  terminal.focus()
  terminal.textarea!.dispatchEvent(new KeyboardEvent('keydown', { ...a, cancelable: true }))
  terminal.blur()
  expect(output).toEqual(['\x1b[97u', '\x1b[97;1:3u'])
})

async function fencedWorker(platformName: 'MacIntel' | 'Linux x86_64') {
  await requireWorkerWebGl()
  const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platformName)
  const host = document.createElement('div')
  host.style.cssText = 'width:360px;height:180px'
  document.body.append(host)
  const terminal = await WorkerTerminal.create({
    assets: {
      bridge: new URL('../../../bridge.wasm', import.meta.url).href,
      wasm: new URL('../../../ghostty-vt.wasm', import.meta.url).href,
    },
    fonts: [{ family: 'HeldKeysTest', source: { url: testFontUrl } }],
    workerUrl: new URL('../../../dist/worker/entry.js', import.meta.url),
  })
  const { port1, port2 } = new MessageChannel()
  onTestFinished(async () => {
    port1.close()
    await terminal.dispose()
    host.remove()
    platform.mockRestore()
  })
  await terminal.open(host)
  const output: string[] = []
  terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  const ready = new Promise<TerminalOutputReady>((resolve) => {
    port1.onmessage = ({ data }: MessageEvent<TerminalOutputReady>) => {
      if (data.type === 'ready') resolve(data)
    }
  })
  await terminal.attachOutputPort(port2)
  const identity = await ready
  const textarea = host.querySelector('textarea')!
  const key = (type: string, init: KeyboardEventInit) =>
    textarea.dispatchEvent(new KeyboardEvent(type, { cancelable: true, ...init }))

  // The worker handles nothing after the fence until output 1 arrives.
  const fence = terminal.fenceOutput(1)
  const resume = async (reporting: Promise<unknown>) => {
    port1.postMessage({ ...identity, type: 'output', sequence: 1, data: new Uint8Array([120]) })
    await fence
    await reporting
    await terminal.readLines(0, 1)
  }
  return { terminal, key, output, resume }
}

it('sends no release for a silent Command key before a late worker answers', async () => {
  const { terminal, key, output, resume } = await fencedWorker('MacIntel')
  key('keydown', { ...command, metaKey: true })
  key('keydown', { ...s, metaKey: true })
  key('keyup', command)
  const reporting = terminal.write('\x1b[>11u')
  key('keydown', s)
  await resume(reporting)
  key('keyup', s)
  await terminal.readLines(0, 1)
  expect(output).toEqual(['\x1b[115u', '\x1b[115;1:3u'])
})

it('releases 4 when keypad Left became 4 before the worker answered', async () => {
  const { terminal, key, output, resume } = await fencedWorker('Linux x86_64')
  const four = { code: 'Numpad4', key: '4', shiftKey: true }
  key('keydown', { code: 'Numpad4', key: 'ArrowLeft' })
  const reporting = terminal.write('\x1b[>11u')
  key('keydown', shift)
  key('keydown', { ...four, repeat: true })
  await resume(reporting)
  key('keyup', four)
  await terminal.readLines(0, 1)
  expect(output).toEqual(['\x1b[D', '\x1b[57441;2u', '\x1b[57403;2:2u', '\x1b[57403;2:3u'])
})
