import { afterEach, expect, it, vi } from 'vitest'
import { Terminal } from '../../../dom/terminal.js'
import { attachTerminalHotkeys } from '../index.js'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
  vi.restoreAllMocks()
})

async function fixture() {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  const host = document.createElement('div')
  host.style.cssText = 'width:480px;height:160px'
  document.body.append(host)
  const terminal = await Terminal.create({ rendererMode: 'canvas2d-fill-text' })
  cleanups.push(
    () => host.remove(),
    () => terminal.dispose(),
  )
  attachTerminalHotkeys(terminal)
  await terminal.open(host)
  const output: string[] = []
  terminal.onData(({ bytes }) => output.push(new TextDecoder().decode(bytes)))
  function stroke(init: KeyboardEventInit) {
    const press = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    terminal.textarea!.dispatchEvent(press)
    terminal.textarea!.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, ...init }))
    return press
  }
  return { terminal, output, stroke }
}

it('jumps between prompts with Command+Up and Down, and sends nothing', async () => {
  const f = await fixture()
  for (const command of ['one', 'two', 'three']) {
    f.terminal.write(`\x1b]133;A\x07${command}> \x1b]133;B\x07run\r\n\x1b]133;C\x07`)
    f.terminal.write('output\r\n'.repeat(30))
  }
  const top = () => {
    const { offset } = f.terminal.geometry().scrollbar
    return f.terminal.readLines(offset, offset + 1)[0]?.text.trim()
  }
  const up = { key: 'ArrowUp', code: 'ArrowUp', metaKey: true }
  const down = { key: 'ArrowDown', code: 'ArrowDown', metaKey: true }

  expect(f.stroke(up).defaultPrevented).toBe(true)
  expect(top()).toBe('three> run')
  f.stroke({ ...up, shiftKey: true })
  expect(top()).toBe('two> run')
  f.stroke({ ...down, shiftKey: true })
  expect(top()).toBe('three> run')
  f.stroke(up)
  f.stroke(up)
  f.stroke(up)
  expect(top()).toBe('one> run')
  f.stroke(down)
  expect(top()).toBe('two> run')
  expect(f.output).toEqual([])
})

it('stays in place on Command+Up when the shell marks no prompts', async () => {
  const f = await fixture()
  f.terminal.write('line\r\n'.repeat(60))
  const before = f.terminal.geometry().scrollbar
  f.stroke({ key: 'ArrowUp', code: 'ArrowUp', metaKey: true })
  expect(f.terminal.geometry().scrollbar).toEqual(before)
  expect(f.output).toEqual([])
})
