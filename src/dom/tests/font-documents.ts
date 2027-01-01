import { onTestFinished } from 'vitest'

export async function addFont(doc: Document, name: string, url: string) {
  const { FontFace } = doc.defaultView as Window & typeof globalThis
  const face = new FontFace(name, `url(${url})`)
  doc.fonts.add(await face.load())
  onTestFinished(() => void doc.fonts.delete(face))
}

export function container(doc: Document) {
  const host = doc.createElement('div')
  host.style.cssText = 'width:360px;height:160px'
  doc.body.append(host)
  onTestFinished(() => host.remove())
  return host
}

export function iframeDocument() {
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'width:400px;height:200px'
  document.body.append(iframe)
  onTestFinished(() => iframe.remove())
  return iframe.contentDocument!
}
