import { onTestFinished } from 'vitest'

export function loadFont(
  doc: Document,
  name: string,
  url: string,
  descriptors?: FontFaceDescriptors,
) {
  const { FontFace } = doc.defaultView as Window & typeof globalThis
  return new FontFace(name, `url(${url})`, descriptors).load()
}

export function addFace(doc: Document, face: FontFace) {
  doc.fonts.add(face)
  onTestFinished(() => void doc.fonts.delete(face))
}

export async function addFont(
  doc: Document,
  name: string,
  url: string,
  descriptors?: FontFaceDescriptors,
) {
  addFace(doc, await loadFont(doc, name, url, descriptors))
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
