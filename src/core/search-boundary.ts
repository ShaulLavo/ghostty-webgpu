import { CellPin } from './cell-pin.js'
import { PointTag } from './abi.js'
import { assertGhosttyResult } from './error.js'
import { requireLayout } from './memory.js'
import { NativeSearch, type SearchHit } from './search.js'
import type { GhosttyTerminal } from './terminal.js'

// Ghostty 4344d66 feeds active pages backwards into a forward matcher. The viewport
// traverses the same pages forwards. History owns every start before the first such page.
function editableWrap(
  terminal: GhosttyTerminal,
  row: number,
  top: number,
  length: number,
): boolean {
  if (row <= 0 || length < 2) return false
  // An editable suffix may reach across several full rows of the same wrapped line.
  let remaining = length - 1
  for (let y = top - 1; y >= row - 1; y--) {
    const line = terminal.readLines(y, y + 1, { trimRight: false })[0]
    if (!line?.wrapped) return false
    if (y === row - 1) return true
    remaining -= line.text.length
    if (remaining <= 0) return false
  }
  return false
}

function activePage(terminal: GhosttyTerminal, query: string) {
  const { memory, layouts, exports } = terminal.runtime
  const point = requireLayout(layouts, 'GhosttyPoint')
  const ref = requireLayout(layouts, 'GhosttyGridRef')
  const length = point.size + ref.size
  const input = memory.borrow(length)
  const output = input + point.size
  try {
    memory.view.setInt32(input + point.fields.tag!.offset, PointTag.Active, true)
    assertGhosttyResult(
      'search.boundary',
      exports.ghostty_terminal_grid_ref(terminal.handle, input, output),
    )
    const top = terminal.scrollbackLength
    const row = top - memory.view.getUint16(output + ref.fields.y!.offset, true)
    const { columns, rows } = terminal.size
    return {
      row,
      columns,
      rows,
      screen: terminal.activeScreen,
      pageAddress: memory.view.getUint32(output + ref.fields.node!.offset, true),
      editableWrap: editableWrap(terminal, row, top, query.length),
    }
  } finally {
    memory.release(input, length)
  }
}

function firstStart(length: number, at: (i: number) => SearchHit, row: number): number {
  let low = 0
  let high = length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (at(mid).start.y < row) low = mid + 1
    else high = mid
  }
  return low
}

type ActivePage = ReturnType<typeof activePage>

export class SearchBoundary {
  private page?: ActivePage
  private origin?: CellPin
  private history = 0
  private active = 0
  private search?: NativeSearch

  constructor(
    private readonly terminal: GhosttyTerminal,
    private readonly query: string,
  ) {}

  get native(): NativeSearch {
    return this.search!
  }

  get count(): number {
    return this.history + this.active
  }

  private canResume(page: ActivePage): boolean {
    const last = this.page
    return (
      last !== undefined &&
      !last.editableWrap &&
      !page.editableWrap &&
      last.columns === page.columns &&
      last.rows === page.rows &&
      last.screen === page.screen &&
      last.row === page.row &&
      last.pageAddress === page.pageAddress &&
      this.origin?.point()?.y === 0
    )
  }

  refresh(): void {
    const page = activePage(this.terminal, this.query)
    const restart = !this.canResume(page)
    if (restart) {
      this.dispose()
      this.search = new NativeSearch(this.terminal, this.query)
      this.origin = new CellPin(this.terminal, { x: 0, y: 0 }, PointTag.Screen)
      this.history = 0
    }
    this.page = page
    this.atBottom(() => {
      this.active = this.native.withMatches(
        true,
        (length, at) => length - firstStart(length, at, page.row),
      )
    })
    // Consume the initial overlapping history node before a write can move the boundary.
    if (restart) this.step()
    if (!this.terminal.viewportActive) this.native.feed()
  }

  step(): void {
    const search = this.native
    const before = search.count
    if (search.status === 'running') search.tick()
    else search.feed()
    this.history += search.count - before
  }

  at(index: number): SearchHit {
    if (index >= this.active) {
      return this.native.withMatches(false, (length, at) => at(length - this.count + index))
    }
    const read = () => this.native.withMatches(true, (length, at) => at(length - 1 - index))
    if (this.terminal.viewportActive) return read()
    const hit = this.atBottom(read)
    this.native.feed()
    return hit
  }

  private atBottom<T>(read: () => T): T {
    const restore = this.terminal.viewportActive ? undefined : this.terminal.scrollbar.offset
    try {
      if (restore !== undefined) this.terminal.scrollToBottom()
      this.native.feed()
      return read()
    } finally {
      if (restore !== undefined) this.terminal.scrollToRow(restore)
    }
  }

  dispose(): void {
    this.search?.dispose()
    this.origin?.dispose()
    this.origin = undefined
    this.search = undefined
  }
}
