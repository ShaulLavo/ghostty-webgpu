const identities = new WeakMap<FontFace | FontFaceSet, number>()
let nextIdentity = 0

function identityOf(resource: FontFace | FontFaceSet): number {
  let identity = identities.get(resource)
  if (identity === undefined) {
    identity = ++nextIdentity
    identities.set(resource, identity)
  }
  return identity
}

/** The document that owns a page canvas; a worker canvas has none. */
export function canvasDocument(canvas: HTMLCanvasElement | OffscreenCanvas): Document | undefined {
  return 'ownerDocument' in canvas ? canvas.ownerDocument : undefined
}

/** The font faces a canvas draws with: its document's set, or the worker's global set. */
export function fontResources(
  canvas: HTMLCanvasElement | OffscreenCanvas,
): FontFaceSet | undefined {
  const owner = canvasDocument(canvas)
  if (owner) return owner.fonts
  const fonts: unknown = Reflect.get(globalThis, 'fonts')
  if (typeof FontFaceSet !== 'undefined' && fonts instanceof FontFaceSet) return fonts
  if (typeof document !== 'undefined') return document.fonts
}

/** Unique to one font set. Changes when a face is added, removed, replaced or finishes loading. */
export function resourceIdentity(resources: FontFaceSet): string {
  const faces = JSON.stringify(
    Array.from(resources, (face) => {
      return [
        identityOf(face),
        face.status,
        face.family,
        face.style,
        face.weight,
        face.stretch,
        face.unicodeRange,
        face.featureSettings,
        face.variationSettings,
        face.ascentOverride,
        face.descentOverride,
        face.lineGapOverride,
        Reflect.get(face, 'sizeAdjust'),
        face.display,
      ]
    }),
  )
  return `${identityOf(resources)}:${faces}`
}
