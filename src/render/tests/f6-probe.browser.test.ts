import { expect, it } from 'vitest'

// Temporary probe: does losing a worker WebGL context right after a committed frame stall the page?
const workerSource = `
let gl
onmessage = ({ data: { canvas, mode } }) => {
  if (mode === 'draw') { gl.clearColor(0.9, 0.3, 0.6, 1); gl.clear(gl.COLOR_BUFFER_BIT); postMessage('drawn'); return }
  if (mode === 'lose') { gl.getExtension('WEBGL_lose_context').loseContext(); postMessage('lost'); return }
  gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true })
  const draw = (r) => { gl.clearColor(r, 0.3, 0.6, 1); gl.clear(gl.COLOR_BUFFER_BIT) }
  const lose = () => { gl.getExtension('WEBGL_lose_context').loseContext(); postMessage('lost') }
  draw(0.1)
  requestAnimationFrame(() => {
    draw(0.5)
    if (mode === 'race') setTimeout(lose, 0)
    else if (mode === 'raf') requestAnimationFrame(lose)
    else if (mode === 'msg') postMessage('ready')
    else requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(lose, 100)))
  })
}
`
const workerUrl = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }))

function frames(count: number): Promise<number> {
  const start = performance.now()
  return new Promise((resolve) => {
    const step = (left: number) => {
      if (left === 0) return resolve(performance.now() - start)
      requestAnimationFrame(() => step(left - 1))
    }
    step(count)
  })
}

async function cycle(mode: string): Promise<number> {
  const canvas = document.createElement('canvas')
  canvas.width = 480
  canvas.height = 96
  document.body.append(canvas)
  await frames(2)
  const offscreen = canvas.transferControlToOffscreen()
  const worker = new Worker(workerUrl)
  await new Promise<void>((resolve) => {
    worker.onmessage = ({ data }) => {
      if (data === 'ready') worker.postMessage({ mode: 'draw' })
      else if (data === 'drawn') worker.postMessage({ mode: 'lose' })
      else resolve()
    }
    worker.postMessage({ canvas: offscreen, mode }, [offscreen])
  })
  worker.terminate()
  canvas.remove()
  return frames(3)
}

for (const mode of ['race', 'raf', 'msg', 'settled']) {
  it(`f6 probe ${mode}`, async () => {
    const gaps: number[] = []
    for (let i = 0; i < 40; i++) gaps.push(await cycle(mode))
    const stalls = gaps.filter((gap) => gap > 3000)
    console.log(
      `F6PROBE ${mode} stalls=${stalls.length}/40 max=${Math.round(Math.max(...gaps))} ${stalls.map(Math.round).join(',')}`,
    )
    expect(gaps.length).toBe(40)
  }, 900_000)
}
