import type { RowBidiMapper } from '../../bidi/row.js'
import type { RendererTextFrameSnapshot } from '../../render/shared/types.js'
import { SearchPhase, type TerminalSearchEvent } from '../../term/search-types.js'
import type { TerminalElements } from '../elements.js'
import type { TerminalSubmittedFrame, TerminalSubmittedSnapshot } from '../submitted-frame.js'
import { SearchOverlay } from './search-overlay.js'

export class HostFrame {
  snapshot?: RendererTextFrameSnapshot
  mapper?: RowBidiMapper
  private overlay?: SearchOverlay
  private publicFrameSource?: TerminalSubmittedSnapshot
  private publicFrame?: TerminalSubmittedFrame
  private workerCanvasSize?: {
    readonly canvas: HTMLCanvasElement
    readonly width: number
    readonly height: number
  }

  publicView(frame: TerminalSubmittedSnapshot | undefined): TerminalSubmittedFrame | undefined {
    if (!frame) return undefined
    if (frame === this.publicFrameSource) return this.publicFrame
    this.publicFrameSource = frame
    this.publicFrame = Object.freeze({
      frame: frame.frame,
      nativeRevision: frame.nativeRevision,
      snapshotVersion: frame.snapshotVersion,
      layout: frame.layout,
      grid: frame.grid,
      font: frame.font,
      padding: frame.padding,
      theme: frame.theme,
      cursor: frame.cursor,
      paintedCursor: frame.paintedCursor,
      selection: frame.selection,
      scrollbar: frame.scrollbar,
    })
    return this.publicFrame
  }

  accept(
    snapshot: RendererTextFrameSnapshot,
    summary: TerminalSubmittedSnapshot | undefined,
    elements: TerminalElements | undefined,
    worker: boolean,
  ): void {
    this.snapshot = snapshot
    if (this.overlay) this.paintSearch(elements, summary)
    const canvas = elements?.canvas
    if (summary && canvas && worker) {
      const width = summary.grid.columns * summary.font.cssCellWidth
      const height = summary.grid.rows * summary.font.cssCellHeight
      const previous = this.workerCanvasSize
      const widthChanged = previous?.canvas !== canvas || previous?.width !== width
      const heightChanged = previous?.canvas !== canvas || previous?.height !== height
      if (widthChanged) canvas.style.width = `${width}px`
      if (heightChanged) canvas.style.height = `${height}px`
      if (widthChanged || heightChanged) this.workerCanvasSize = { canvas, width, height }
    }
  }

  /**
   * What to report once listeners ran during a frame. They can draw a newer one, or close the
   * document, which replaces the summary by one without row patches.
   */
  reported(
    accepted: TerminalSubmittedSnapshot | undefined,
    latest: TerminalSubmittedSnapshot | undefined,
  ): TerminalSubmittedSnapshot | undefined {
    return latest?.frame === accepted?.frame ? accepted : latest
  }

  search(
    event: TerminalSearchEvent,
    elements: TerminalElements | undefined,
    summary: TerminalSubmittedSnapshot | undefined,
  ): void {
    if (event.phase !== SearchPhase.complete && event.phase !== SearchPhase.searching)
      return this.clearSearch()
    this.overlay ??= new SearchOverlay(event)
    this.overlay.result = event
    this.paintSearch(elements, summary)
  }

  paintSearch(
    elements: TerminalElements | undefined,
    summary: TerminalSubmittedSnapshot | undefined,
  ): void {
    this.overlay?.paint(elements?.root, summary, this.snapshot, this.mapper)
  }

  clearSearch(): void {
    this.overlay?.dispose()
    this.overlay = undefined
  }

  detach(): void {
    this.snapshot = undefined
    this.publicFrameSource = undefined
    this.publicFrame = undefined
    this.workerCanvasSize = undefined
    this.mapper = undefined
    this.overlay?.dispose()
  }
}
