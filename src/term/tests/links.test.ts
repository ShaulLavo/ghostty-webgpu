import { execFileSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { createLinkLineSnapshot as reference } from '../../../scripts/performance/link-map-reference.js'
import {
  LinkResolver,
  createLinkLineSnapshot,
  type LinkCell,
  type LinkDiscoveryCell,
  type LinkResolverError,
  type ProvidedLink,
} from '../links.js'

function seededRows(): LinkCell[][] {
  let seed = 0x3d46a2ed
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  const alphabet = ['', 'a', '界', '🙂', 'e\u0301', '\ud800', '\udfff', 'אב', '👩‍💻']
  return Array.from({ length: 250 }, () =>
    Array.from({ length: next() % 80 }, () => {
      if (next() % 4 === 0) return { continuation: true, text: '' }
      return { text: alphabet[next() % alphabet.length]! }
    }),
  )
}

describe('link boundary maps', () => {
  const fixed: LinkCell[][] = [
    [],
    [{ text: '' }],
    [{ continuation: true, text: '' }],
    [{ text: 'a' }, { text: '' }, { text: 'b' }],
    [{ text: 'e\u0301' }, { text: '界' }, { continuation: true, text: '' }, { text: '🙂' }],
    [
      { continuation: true, text: '' },
      { text: '🙂' },
      { continuation: true, text: '' },
      { continuation: true, text: '' },
    ],
  ]
  it.each(fixed.concat(seededRows()).map((line, index) => ({ line, index })))(
    'matches the independent scan for UTF-16 row $index',
    ({ line }) => {
      const snapshot = createLinkLineSnapshot(line)
      expect(snapshot).toEqual(reference(line))
      expect(Object.isFrozen(snapshot)).toBe(true)
      expect(Object.isFrozen(snapshot.cells)).toBe(true)
      expect(Object.isFrozen(snapshot.startCellByTextBoundary)).toBe(true)
      expect(Object.isFrozen(snapshot.endCellByTextBoundary)).toBe(true)
    },
  )

  it('bounds mapper work by cells plus UTF-16 text, not their product', () => {
    const output: unknown = JSON.parse(
      execFileSync('bun', ['scripts/performance/link-map-benchmark.ts'], { encoding: 'utf8' }),
    )
    expect(output).toMatchObject({ equalOutput: true })
    if (
      !output ||
      typeof output !== 'object' ||
      !('results' in output) ||
      !Array.isArray(output.results)
    )
      throw new Error('benchmark did not return results')
    for (const result of output.results) {
      expect(result.after).toBeGreaterThanOrEqual(result.columns)
      expect(result.after).toBeLessThanOrEqual(6 * (result.columns + result.textLength + 1))
    }
  })
})

function discoveryRow(text: string) {
  return {
    line: createLinkLineSnapshot(Array.from(text, (text) => ({ text }))),
    getOsc8: vi.fn(() => undefined),
    getLogicalLine: vi.fn(() => undefined),
  }
}

describe('keyboard link resolution', () => {
  const first = [{ row: 0, column: 0 }]
  const provided = (text: string) => ({ range: { start: 0, end: 0 }, text, activate: () => {} })
  const current = () => true

  it('checks OSC 8 before providers, then registration order before built-in URLs', async () => {
    const resolver = new LinkResolver()
    const row = discoveryRow('https://built-in.test')
    const osc8 = { range: { start: 0, end: 0 }, uri: 'https://osc.test' }
    const getOsc8 = vi.fn(() => osc8)
    const a = vi.fn(() => [provided('provider A')])
    const b = vi.fn(() => [provided('provider B')])
    const removeA = resolver.registerProvider({ provideLinks: a }).dispose
    const removeB = resolver.registerProvider({ provideLinks: b }).dispose

    const native = await resolver.findNext(first, () => ({ ...row, getOsc8 }), current)
    expect(native?.resolution.hit).toMatchObject({ source: 'osc8', uri: osc8.uri })
    expect(row.getLogicalLine).not.toHaveBeenCalled()
    expect(a).not.toHaveBeenCalled()
    expect(b).not.toHaveBeenCalled()

    const discover = () => resolver.findNext(first, () => row, current)
    expect((await discover())?.resolution.hit).toMatchObject({ text: 'provider A' })
    expect(b).not.toHaveBeenCalled()
    removeA()
    expect((await discover())?.resolution.hit).toMatchObject({ text: 'provider B' })
    removeB()
    expect((await discover())?.resolution.hit).toMatchObject({ uri: 'https://built-in.test' })
  })

  it('returns a winning candidate before evaluating a malformed candidate or pending provider', async () => {
    const onError = vi.fn()
    const resolver = new LinkResolver({ onError })
    const row = discoveryRow('abcd')
    const pending = vi.fn(() => new Promise<readonly ProvidedLink[]>(() => {}))
    resolver.registerProvider({
      provideLinks: () => [
        provided('winner'),
        { ...provided('invalid'), range: { start: 0, end: 9 } },
      ],
    })
    resolver.registerProvider({ provideLinks: pending })

    const found = await resolver.findNext(first, () => row, current)
    expect(found?.resolution.hit).toMatchObject({ text: 'winner' })
    expect(onError).not.toHaveBeenCalled()
    expect(pending).not.toHaveBeenCalled()
  })

  it('reports each live provider or candidate failure once per row and keeps scanning', async () => {
    const errors: LinkResolverError[] = []
    const resolver = new LinkResolver({
      onError: (error) => {
        errors.push(error)
      },
    })
    const row = discoveryRow(' '.repeat(100))
    const malformed = vi.fn(() => JSON.parse('{}'))
    const rejected = vi.fn(() => Promise.reject(new Error('provider failed')))
    const invalidCandidate = vi.fn(() => [
      { ...provided('invalid'), range: { start: 0, end: 100 } },
    ])
    const tokens = [malformed, rejected, invalidCandidate].map(
      (provideLinks) => resolver.registerProvider({ provideLinks }).token,
    )
    const cells = Array.from({ length: 200 }, (_, index) => ({
      row: Math.floor(index / 100),
      column: index % 100,
    }))

    await expect(resolver.findNext(cells, () => row, current)).resolves.toBeUndefined()
    expect(errors.map((error) => error.providerToken)).toEqual(tokens.concat(tokens))
    expect(errors[0]?.cause).toBeInstanceOf(TypeError)
    expect(errors[2]?.cause).toBeInstanceOf(RangeError)
    expect(malformed).toHaveBeenCalledTimes(2)
    expect(rejected).toHaveBeenCalledTimes(2)
    expect(invalidCandidate).toHaveBeenCalledTimes(2)
    expect(row.getLogicalLine).toHaveBeenCalledTimes(2)
  })

  it('reuses URL spans and provider results when discovery wraps to earlier columns', async () => {
    const resolver = new LinkResolver()
    const row = discoveryRow('https://a.test https://b.test trailing')
    const provider = vi.fn(() => [])
    resolver.registerProvider({ provideLinks: provider })
    const cells: readonly LinkDiscoveryCell[] = [
      { row: 0, column: 31 },
      { row: 0, column: 0 },
    ]

    const found = await resolver.findNext(cells, () => row, current)
    expect(found?.cell).toEqual(first[0])
    expect(found?.resolution.hit).toMatchObject({ uri: 'https://a.test' })
    expect(provider).toHaveBeenCalledTimes(1)
    expect(row.getLogicalLine).toHaveBeenCalledTimes(1)
  })
})
