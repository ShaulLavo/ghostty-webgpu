import {
  type AbiLayouts,
  type BridgeFunctions,
  GhosttyResult,
  PointTag,
  TerminalScreen,
} from './abi.js'
import { type WasmMemory, fieldOffset, requireLayout } from './memory.js'
import type { TerminalCursor, TerminalWorkingDirectory } from './types.js'

type Cell = Readonly<{ x: number; y: number }>
export type WorkingDirectoryLookup = (point: Cell) => TerminalWorkingDirectory | undefined

interface Anchor {
  readonly ref: number
  readonly guard: number
  readonly x: number
  readonly after: boolean
  directory: TerminalWorkingDirectory | undefined
}

interface ResolvedAnchor {
  readonly offset: number
  readonly directory: TerminalWorkingDirectory | undefined
}

interface DirectoryGrid {
  readonly screen: TerminalScreen
  readonly columns: number
  readonly rows: number
  readonly scrollbackLength: number
  readonly cursor: TerminalCursor
}

interface CoordinateOutput {
  readonly pointer: number
  readonly x: number
  readonly y: number
}

const anchorLimit = 1024
const unknownDirectory = (): undefined => undefined
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
const fileUri =
  /^file:\/\/(?:[a-z\d._-]+|\[[a-f\d:.]+\])?\/(?:[a-z\d._~!$&'()*+,;=:@/-]|%[a-f\d]{2})*$/i

export function readWorkingDirectory(bytes: Uint8Array): TerminalWorkingDirectory | undefined {
  // Native PWD truncates at 4096 bytes without exposing a truncation flag.
  if (bytes.length >= 4096) return undefined
  const uri = decoder.decode(bytes)
  if (!fileUri.test(uri) || /%00/i.test(uri) || !URL.canParse(uri)) return undefined
  return Object.freeze({ source: 'osc', uri })
}

function lookup(
  anchors: readonly ResolvedAnchor[],
  columns: number,
  totalRows: number,
): WorkingDirectoryLookup {
  return ({ x, y }) => {
    if (!Number.isInteger(x) || x < 0 || x >= columns) return undefined
    if (!Number.isInteger(y) || y < 0 || y >= totalRows) return undefined
    const offset = y * columns + x
    let low = 0
    let high = anchors.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (anchors[middle]!.offset <= offset) low = middle + 1
      else high = middle
    }
    return anchors[low - 1]?.directory
  }
}

export class WorkingDirectoryHistory {
  private readonly primary: Anchor[] = []
  private currentDirectory?: TerminalWorkingDirectory

  constructor(
    private readonly handle: number,
    private readonly memory: WasmMemory,
    private readonly layouts: AbiLayouts,
    private readonly bridge: BridgeFunctions,
  ) {}

  get current(): TerminalWorkingDirectory | undefined {
    return this.currentDirectory
  }

  report(
    directory: TerminalWorkingDirectory | undefined,
    { screen, columns, rows, scrollbackLength, cursor }: DirectoryGrid,
  ): void {
    if (screen !== TerminalScreen.Primary && this.current?.uri !== directory?.uri) {
      // The primary buffer has no cursor boundary for reports it did not receive.
      const open = this.primary.at(-1)
      if (open) open.directory = undefined
    }
    this.currentDirectory = directory
    if (screen !== TerminalScreen.Primary || columns < 2) return
    if (!directory && this.primary.length === 0) return

    const after = cursor.pendingWrap
    const x = cursor.x + Number(after)
    const next =
      directory && this.bridge.bridge_pwd_suffix_is_empty(this.handle, columns, rows, x, cursor.y)
        ? directory
        : undefined
    const offset = (scrollbackLength + cursor.y) * columns + x
    this.append(columns, offset, cursor, next)
  }

  private append(
    columns: number,
    offset: number,
    cursor: Cell & { pendingWrap: boolean },
    directory: TerminalWorkingDirectory | undefined,
  ): void {
    const anchors = this.primary
    if (anchors.length > 0) {
      this.withPositions((output) => this.trimForAppend(columns, offset, directory?.uri, output))
    }
    if (!directory && !anchors.at(-1)?.directory) return

    const anchor = this.createAnchor(cursor, directory)
    if (!anchor) {
      this.resetPositions()
      return
    }
    anchors.push(anchor)
    if (anchors.length > anchorLimit) this.free(anchors.splice(0, anchors.length - anchorLimit))
  }

  private trimForAppend(
    columns: number,
    offset: number,
    uri: string | undefined,
    output: CoordinateOutput,
  ): void {
    const anchors = this.primary
    const tail = this.resolveOffset(anchors.at(-1)!, columns, output)
    if (tail < 0 || tail >= offset) {
      const index = this.resolve(columns, output).findIndex((anchor) => anchor.offset >= offset)
      if (index !== -1) this.free(anchors.splice(index))
    }
    const start = anchors.at(-2)
    const confirmation = anchors.at(-1)
    if (!uri || start?.directory?.uri !== uri || confirmation?.directory?.uri !== uri) return

    const startOffset = this.resolveOffset(start, columns, output)
    const confirmationOffset = this.resolveOffset(confirmation, columns, output)
    if (startOffset < 0 || confirmationOffset <= startOffset) {
      this.resolve(columns, output)
      return
    }
    // Keep the first boundary and refresh the latest confirmation for prefix pruning.
    this.free(anchors.splice(-1))
  }

  snapshot(screen: TerminalScreen, columns: number, totalRows: number): WorkingDirectoryLookup {
    if (screen !== TerminalScreen.Primary || this.primary.length === 0) return unknownDirectory
    const anchors = this.withPositions((output) => this.resolve(columns, output))
    return lookup(anchors, columns, totalRows)
  }

  reset(): void {
    this.currentDirectory = undefined
    this.resetPositions()
  }

  resetPositions(): void {
    this.free(this.primary.splice(0))
  }

  private free(anchors: readonly Anchor[]): void {
    for (const { ref, guard } of anchors) {
      this.memory.exports.ghostty_tracked_grid_ref_free(ref)
      if (guard !== 0) this.memory.exports.ghostty_tracked_grid_ref_free(guard)
    }
  }

  private createAnchor(
    cursor: Cell & { pendingWrap: boolean },
    directory: TerminalWorkingDirectory | undefined,
  ): Anchor | undefined {
    const ref = this.track(cursor)
    if (ref === 0) return undefined
    // Prefix erasure may clip refs to (0, 0) without marking them invalid.
    const guard = cursor.x === 0 ? this.track({ x: 1, y: cursor.y }) : 0
    if (cursor.x === 0 && guard === 0) {
      this.memory.exports.ghostty_tracked_grid_ref_free(ref)
      return undefined
    }
    return { after: cursor.pendingWrap, directory, ref, guard, x: cursor.x }
  }

  private track({ x, y }: Cell): number {
    const { layouts, memory } = this
    const point = requireLayout(layouts, 'GhosttyPoint')
    const value = requireLayout(layouts, 'GhosttyPointValue')
    const coord = requireLayout(layouts, 'GhosttyPointCoordinate')
    const size = point.size + 4
    const pointer = memory.borrow(size)
    try {
      const out = pointer + point.size
      const coordinate = pointer + fieldOffset(point, 'value') + fieldOffset(value, 'coordinate')
      const view = memory.view
      view.setInt32(pointer + fieldOffset(point, 'tag'), PointTag.Active, true)
      view.setUint16(coordinate + fieldOffset(coord, 'x'), x, true)
      view.setUint32(coordinate + fieldOffset(coord, 'y'), y, true)
      const result = memory.exports.ghostty_terminal_grid_ref_track(this.handle, pointer, out)
      return result === GhosttyResult.Success ? memory.view.getUint32(out, true) : 0
    } finally {
      memory.release(pointer, size)
    }
  }

  private withPositions<T>(read: (output: CoordinateOutput) => T): T {
    const { layouts, memory } = this
    const coordinate = requireLayout(layouts, 'GhosttyPointCoordinate')
    const pointer = memory.borrow(coordinate.size)
    try {
      return read({
        pointer,
        x: fieldOffset(coordinate, 'x'),
        y: fieldOffset(coordinate, 'y'),
      })
    } finally {
      memory.release(pointer, coordinate.size)
    }
  }

  private resolve(columns: number, output: CoordinateOutput): ResolvedAnchor[] {
    const anchors = this.primary
    const resolved: ResolvedAnchor[] = []
    let remove = 0
    for (const [index, anchor] of anchors.entries()) {
      const offset = this.resolveOffset(anchor, columns, output)
      if (offset < 0) {
        resolved.length = 0
        remove = index + 1
        continue
      }
      if ((resolved.at(-1)?.offset ?? -1) >= offset) {
        resolved.length = 0
        remove = index
      }
      resolved.push({ directory: anchor.directory, offset })
    }
    if (remove > 0) this.free(anchors.splice(0, remove))
    return resolved
  }

  private resolveOffset(anchor: Anchor, columns: number, output: CoordinateOutput): number {
    const offset = this.position(anchor.ref, columns, output)
    if (offset < 0 || offset % columns !== anchor.x) return -1
    if (anchor.guard !== 0 && this.position(anchor.guard, columns, output) !== offset + 1) return -1
    return offset + Number(anchor.after)
  }

  private position(ref: number, columns: number, { pointer, x, y }: CoordinateOutput): number {
    const result = this.memory.exports.ghostty_tracked_grid_ref_point(ref, PointTag.Screen, pointer)
    if (result !== GhosttyResult.Success) return -1
    const view = this.memory.view
    return view.getUint32(pointer + y, true) * columns + view.getUint16(pointer + x, true)
  }
}
