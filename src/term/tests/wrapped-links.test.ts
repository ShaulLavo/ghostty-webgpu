import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProjectedLinkSession, linkCellsForRow } from '../link-snapshot.js'
import { createLinkLineSnapshot, type LinkDiscoveryCell } from '../links.js'
import { TerminalSession } from '../session.js'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
})

async function setup(worker: boolean, output: string, activateUri?: (uri: string) => void) {
  const links = { activateUri }
  const session = await TerminalSession.create<Event>({
    appearance: { grid: { columns: 12, rows: 3 } },
    links,
  })
  cleanups.push(() => session.dispose())
  session.write(output)
  session.renderState.update()
  const getProjection = () => ({ generation: 1, layout: 1, revision: session.revision })
  const host = createProjectedLinkSession<Event>({
    ...links,
    getProjection,
    resolveLinkSnapshot: (request) =>
      structuredClone(session.resolveLinkSnapshot(request, getProjection)),
    resolveLinkDiscovery: (request) =>
      structuredClone(session.resolveLinkDiscovery(request, getProjection)),
  })
  cleanups.push(() => host.dispose())
  const api = worker ? host : session
  const rows = session.renderState.readTextRows!({ dirtyOnly: false })
  const line = (row: number) => linkCellsForRow(rows.find((item) => item.y === row)!)
  return {
    api,
    session,
    resolve: (row: number, column: number) => api.resolveLink({ row, column, line: line(row) }),
    discover: (cell: LinkDiscoveryCell) => {
      if (worker) return host.findNextLink([cell])
      return session.findNextLink(
        [cell],
        () => createLinkLineSnapshot(line(cell.row)),
        () => true,
      )
    },
  }
}

describe.each([{ worker: false }, { worker: true }])(
  'wrapped links (worker=$worker)',
  ({ worker }) => {
    it('activates the whole URL on every row and excludes enclosing punctuation', async () => {
      const uri = 'https://example.test/abc'
      const open = vi.fn()
      const { api, resolve, discover } = await setup(worker, `界 (${uri}).`, open)
      const viewportRanges = [
        { row: 0, start: 4, end: 11 },
        { row: 1, start: 0, end: 11 },
        { row: 2, start: 0, end: 3 },
      ]
      expect(api.canActivateLink()).toBe(true)
      for (const { row, start, end } of viewportRanges) {
        const result = await resolve(row, start)
        expect(result.hit).toMatchObject({
          source: 'url',
          uri,
          text: uri,
          row,
          range: { start, end },
          viewportRanges,
        })
        expect(api.canActivateLink(result.hit)).toBe(true)
        await expect(api.activateLink(result, new Event('click'))).resolves.toBe(true)
        expect(open).toHaveBeenLastCalledWith(uri, expect.any(Event))
      }
      expect((await resolve(2, 4)).hit).toBeUndefined()
      const found = await discover({ row: 1, column: 3 })
      expect(found?.resolution.hit).toMatchObject({ source: 'url', uri, viewportRanges })
    })

    it('skips logical reads for an unwrapped OSC 8 hit even with providers', async () => {
      const { api, session, resolve, discover } = await setup(
        worker,
        '\x1b]8;;https://hidden.test\x07label\x1b]8;;\x07',
      )
      const read = vi.spyOn(session, 'readLogicalLine')
      const provideLinks = vi.fn(() => [])
      api.registerLinkProvider({ provideLinks })
      expect((await resolve(0, 1)).hit?.text).toBe('label')
      expect((await discover({ row: 0, column: 1 }))?.resolution.hit?.text).toBe('label')
      expect(provideLinks).not.toHaveBeenCalled()
      expect(read).not.toHaveBeenCalled()
    })

    it('keeps a contiguous OSC 8 label across soft wraps and stops at plain text', async () => {
      const uri = 'https://hidden.test'
      const label = 'ab界cdefghijklmnop'
      const { api, resolve, discover } = await setup(
        worker,
        `123456789 \x1b]8;;${uri}\x07${label}\x1b]8;;\x07 gap`,
      )
      const provideLinks = vi.fn(() => [])
      api.registerLinkProvider({ provideLinks })
      const viewportRanges = [
        { row: 0, start: 10, end: 11 },
        { row: 1, start: 0, end: 11 },
        { row: 2, start: 0, end: 3 },
      ]
      const hit = { source: 'osc8', uri, text: label, viewportRanges }
      for (const { row, start, end } of viewportRanges) {
        expect((await resolve(row, end)).hit).toMatchObject({ ...hit, row, range: { start, end } })
      }
      expect((await discover({ row: 1, column: 1 }))?.resolution.hit).toMatchObject(hit)
      expect(provideLinks).not.toHaveBeenCalled()
      expect((await resolve(2, 4)).hit).toBeUndefined()
    })

    it('excludes the OSC 8 margin spacer before a wide glyph', async () => {
      const { resolve, discover } = await setup(
        worker,
        '123456789 \x1b]8;;https://hidden.test\x07a界b\x1b]8;;\x07',
      )
      const viewportRanges = [
        { row: 0, start: 10, end: 10 },
        { row: 1, start: 0, end: 2 },
      ]
      for (const { row, start, end } of viewportRanges) {
        const hit = { text: 'a界b', range: { start, end }, viewportRanges }
        expect((await resolve(row, start)).hit).toMatchObject(hit)
        expect((await discover({ row, column: start }))?.resolution.hit).toMatchObject(hit)
      }
      expect((await resolve(0, 11)).hit).toBeUndefined()
      expect(await discover({ row: 0, column: 11 })).toBeUndefined()
    })

    it('keeps provider priority and distinguishes a registered provider from a URI opener', async () => {
      const { api, resolve } = await setup(worker, 'https://example.test')
      expect(api.canActivateLink()).toBe(false)
      const registration = api.registerLinkProvider({
        provideLinks: () => [{ range: { start: 1, end: 2 }, activate: () => {} }],
      })
      expect(api.canActivateLink()).toBe(true)
      const provided = await resolve(1, 1)
      expect(provided.hit?.source).toBe('provider')
      expect(api.canActivateLink(provided.hit)).toBe(true)
      const url = await resolve(1, 0)
      expect(url.hit?.source).toBe('url')
      expect(api.canActivateLink(url.hit)).toBe(false)
      registration.dispose()
      expect(api.canActivateLink()).toBe(false)
    })

    it('clips the viewport ranges when the URL starts in scrollback', async () => {
      const uri = 'https://example.test/abcde'
      const { resolve } = await setup(worker, `${uri}\r\nnext`)
      expect((await resolve(0, 2)).hit).toMatchObject({
        uri,
        viewportRanges: [
          { row: 0, start: 0, end: 11 },
          { row: 1, start: 0, end: 1 },
        ],
      })
    })

    it('never joins hard line breaks or opens a prefix beyond the logical line budget', async () => {
      const { resolve } = await setup(worker, 'https://host\r\npath')
      expect((await resolve(0, 0)).hit).toMatchObject({ uri: 'https://host' })
      expect((await resolve(1, 0)).hit).toBeUndefined()
      const long = await setup(worker, 'x'.repeat(12 * 1024) + ' https://example.test')
      expect((await long.resolve(1, 2)).hit).toBeUndefined()
    })
  },
)

it.each(['plain', 'https://unrelated.test'])(
  'uses submitted text for built-in URLs while providers see %s',
  async (native) => {
    const { session } = await setup(false, native)
    const uri = 'https://a.b'
    const line = Array.from(uri, (text) => ({ text }))
    const provideLinks = vi.fn(() => [])
    session.registerLinkProvider({ provideLinks })
    const cell = { column: 0, row: 0 }
    expect((await session.resolveLink({ ...cell, line })).hit).toMatchObject({ uri })
    const found = await session.findNextLink(
      [cell],
      () => createLinkLineSnapshot(line),
      () => true,
    )
    expect(found?.resolution.hit).toMatchObject({ uri })
    expect(provideLinks).toHaveBeenCalledWith(
      expect.objectContaining({ text: uri }),
      cell.row,
      expect.objectContaining({ logicalLine: expect.objectContaining({ text: native }) }),
    )
  },
)

it.each([20_000, 60_000])(
  'keeps %i wrapped cells out of provider-free worker replies',
  async (size) => {
    const session = await TerminalSession.create({
      appearance: { grid: { columns: 100, rows: 3 } },
    })
    cleanups.push(() => session.dispose())
    const uri = 'https://example.test/path'
    session.write('x'.repeat(size - 10) + ' ' + uri + ' https://second.test')
    session.renderState.update()
    const projection = { generation: 1, layout: 1, revision: session.revision }
    const getProjection = () => projection
    const request = { column: 0, row: 2, projection }
    const snapshot = (column: number) =>
      structuredClone(session.resolveLinkSnapshot({ ...request, column }, getProjection))
    expect(snapshot(0)).toMatchObject({ urls: [{ uri }] })
    expect(snapshot(0)?.logical).toBeUndefined()
    expect(snapshot(90)).toMatchObject({ urls: [] })
    const batch = structuredClone(
      session.resolveLinkDiscovery({ rows: [1, 2], projection }, getProjection),
    )
    expect(batch?.rows.map((row) => row.urls?.map((url) => url.uri))).toEqual([
      [uri],
      [uri, 'https://second.test'],
    ])
    expect(batch?.rows.every((row) => row.logical === undefined)).toBe(true)
    const full = session.resolveLinkSnapshot(
      { ...request, includeLogicalLine: true },
      getProjection,
    )
    expect(full?.logical?.line.cells.length).toBeGreaterThan(size)
  },
)
