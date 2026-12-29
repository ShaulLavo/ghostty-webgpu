import { PointTag } from './abi.js'
import { assertGhosttyResult } from './error.js'
import { requireLayout } from './memory.js'
import { NativeSearch, type SearchHit } from './search.js'
import type { GhosttyTerminal } from './terminal.js'

// Ghostty 4344d66 feeds active pages backwards into a forward matcher. The viewport
// traverses the same pages forwards. History owns every start before the first such page.
function firstPageRow(terminal: GhosttyTerminal): number {
  const { memory, layouts, exports } = terminal.runtime
  const point = requireLayout(layouts, 'GhosttyPoint')
  const ref = requireLayout(layouts, 'GhosttyGridRef')
  const length = point.size + ref.size
  const input = memory.borrow(length)
  const output = input + point.size
  try {
    memory.view.setInt32(input + point.fields.tag!.offset, PointTag.Active, true)
    assertGhosttyResult('search.boundary', exports.ghostty_terminal_grid_ref(terminal.handle, input, output))
    return terminal.scrollbackLength - memory.view.getUint16(output + ref.fields.y!.offset, true)
  } finally {
    memory.release(input, length)
  }
}

function firstStart(length: number, at: (i:number)=>SearchHit, row: number): number {
  let low = 0
  let high = length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (at(mid).start.y < row) low = mid + 1
    else high = mid
  }
  return low
}

export class SearchBoundary {
  private prefix = 0
  private active = 0
  private initialized = false

  constructor(private readonly terminal: GhosttyTerminal, private readonly query:string, readonly native: NativeSearch) {}

  get count(): number {
    return this.native.count - this.prefix + this.active
  }

  refresh(): void {
    // Before the first tick the total is exactly the native active prefix. On edits
    // sample it again without ticking or retaining a second history search.
    const sample = this.initialized ? new NativeSearch(this.terminal, this.query) : this.native
    try {
      this.atBottom(sample, () => {
        this.prefix = sample.count
        const boundary = firstPageRow(this.terminal)
        this.active = sample.withMatches(true, (length, at) => length - firstStart(length, at, boundary))
      })
    } finally {
      if (sample !== this.native) sample.dispose()
    }
    if (this.initialized || !this.terminal.viewportActive) this.native.feed()
    this.initialized = true
  }

  at(index:number): SearchHit {
    if (index >= this.active) {
      return this.native.withMatches(false, (_, at) => at(this.prefix + index - this.active))
    }
    return this.atBottom(this.native, () => this.native.withMatches(true, (length,at) => at(length - 1 - index)))
  }

  private atBottom<T>(search:NativeSearch, read:()=>T): T {
    const restore = this.terminal.viewportActive ? undefined : this.terminal.scrollbar.offset
    try {
      if (restore !== undefined) this.terminal.scrollToBottom()
      search.feed()
      return read()
    } finally {
      if (restore !== undefined) this.terminal.scrollToRow(restore)
    }
  }
}
