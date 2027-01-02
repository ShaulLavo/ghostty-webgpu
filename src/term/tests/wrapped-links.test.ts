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
