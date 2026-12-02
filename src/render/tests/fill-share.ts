import { page } from 'vitest/browser'

// Fraction of the element's CSS-scale screenshot whose RGB is within 4 of `rgb` on every channel.
export async function fillShare(element: Element, rgb: readonly number[]): Promise<number> {
  const image = new Image()
  image.src = `data:image/png;base64,${await page.screenshot({ element, save: false, scale: 'css' })}`
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d')!
  context.drawImage(image, 0, 0)
  const data = context.getImageData(0, 0, canvas.width, canvas.height).data
  let matching = 0
  for (let offset = 0; offset < data.length; offset += 4) {
    if (rgb.every((value, channel) => Math.abs(data[offset + channel]! - value) <= 4)) matching++
  }
  return matching / (data.length / 4)
}
