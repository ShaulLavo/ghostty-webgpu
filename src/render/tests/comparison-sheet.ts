import { page } from 'vitest/browser'

export type ComparisonPanel = readonly [label: string, pixels: ImageData]

/**
 * Shows a labelled reference/candidate pair side by side for `capture`, then removes it and
 * restores the viewport. Callers keep their own screenshot call so its saved path stays authored.
 */
export async function withComparisonSheet(
  reference: ComparisonPanel,
  candidate: ComparisonPanel,
  capture: (sheet: HTMLElement) => Promise<void>,
): Promise<void> {
  const section = document.createElement('section')
  section.style.cssText = 'display:flex;width:max-content;background:#000;color:#fff;gap:8px'
  for (const [label, pixels] of [reference, candidate]) {
    const figure = document.createElement('figure')
    figure.style.margin = '0'
    const caption = document.createElement('figcaption')
    caption.textContent = label
    const canvas = document.createElement('canvas')
    canvas.width = pixels.width
    canvas.height = pixels.height
    canvas.getContext('2d')!.putImageData(pixels, 0, 0)
    figure.append(caption, canvas)
    section.append(figure)
  }
  const viewport = { width: window.innerWidth, height: window.innerHeight }
  const [, pixels] = reference
  await page.viewport(pixels.width * 2 + 40, pixels.height + 80)
  document.body.append(section)
  try {
    await capture(section)
  } finally {
    section.remove()
    await page.viewport(viewport.width, viewport.height)
  }
}
