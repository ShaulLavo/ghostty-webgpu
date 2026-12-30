import type { WorkerFontFace } from './protocol.js'

/** Structured cloning drops frozen descriptors; restore readonly values at the receiving boundary. */
export function freezeWorkerValue<Value>(value: Value): Value {
  if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) return value
  if (Object.isFrozen(value)) return value
  for (const child of Object.values(value)) freezeWorkerValue(child)
  return Object.freeze(value)
}

export function snapshotFace({ family, source, descriptors }: WorkerFontFace): WorkerFontFace {
  return {
    family,
    source: 'url' in source ? { url: source.url } : { bytes: new Uint8Array(source.bytes) },
    descriptors: descriptors && { ...descriptors },
  }
}

// Transfer a private copy so the browser does not serialize and copy the bytes again.
export function transferFace(face: WorkerFontFace, transfer: Transferable[]): WorkerFontFace {
  if ('url' in face.source) return face
  const bytes = new Uint8Array(face.source.bytes)
  transfer.push(bytes.buffer)
  return { ...face, source: { bytes } }
}

function sameDescriptors(left?: FontFaceDescriptors, right?: FontFaceDescriptors): boolean {
  if (left === right) return true
  for (const key of Object.keys(left ?? {}).concat(Object.keys(right ?? {}))) {
    const name = key as keyof FontFaceDescriptors
    if (left?.[name] !== right?.[name]) return false
  }
  return true
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false
  const a = new DataView(left.buffer, left.byteOffset, left.byteLength)
  const b = new DataView(right.buffer, right.byteOffset, right.byteLength)
  const word = Uint32Array.BYTES_PER_ELEMENT
  let offset = 0
  for (; offset + word <= left.byteLength; offset += word)
    if (a.getUint32(offset) !== b.getUint32(offset)) return false
  for (; offset < left.byteLength; offset++) if (left[offset] !== right[offset]) return false
  return true
}

export function sameFace(left: WorkerFontFace, right: WorkerFontFace): boolean {
  if (left === right) return true
  if (left.family !== right.family) return false
  if (!sameDescriptors(left.descriptors, right.descriptors)) return false
  const a = left.source
  const b = right.source
  if ('url' in a) return 'url' in b && a.url === b.url
  return !('url' in b) && sameBytes(a.bytes, b.bytes)
}
