export interface MacEditingKey {
  readonly code: string
  readonly modifier: 'Alt' | 'Meta'
  readonly text: string
}

/** The "natural text editing" defaults of Ghostty on macOS. They bypass the VT key protocols. */
export const macEditingKeys: readonly MacEditingKey[] = [
  { code: 'ArrowLeft', modifier: 'Meta', text: '\x01' },
  { code: 'ArrowRight', modifier: 'Meta', text: '\x05' },
  { code: 'Backspace', modifier: 'Meta', text: '\x15' },
  { code: 'ArrowLeft', modifier: 'Alt', text: '\x1bb' },
  { code: 'ArrowRight', modifier: 'Alt', text: '\x1bf' },
]

/** The text Ghostty sends for this chord on macOS; any further modifier leaves it unbound. */
export function macEditingText(event: KeyboardEvent): string | undefined {
  if (event.ctrlKey || event.shiftKey || event.altKey === event.metaKey) return undefined
  const modifier = event.metaKey ? 'Meta' : 'Alt'
  return macEditingKeys.find((key) => key.code === event.code && key.modifier === modifier)?.text
}
