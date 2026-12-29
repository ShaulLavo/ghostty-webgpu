import type { RowBidiMapper } from '../../bidi/row.js'
import { loadBidiMapper } from '../../bidi/loader.js'
import type {
  RenderStateSource,
  RendererMetrics,
  WebGpuTerminalRendererOptions,
  RendererGridSize,
} from '../shared/types.js'
import { isSoftwareWebGpuAdapter } from './adapter.js'
import { FrameCoordinator } from '../shared/frame-coordinator.js'
import { DeviceOwner, type DeviceLease } from './device-owner.js'
import { createGhosttyError } from '../../core/error.js'
import { captureRenderAcknowledgement } from '../shared/displayed-frame.js'
import {
  addOverlayRows,
  captureGpuFrame,
  collectRowsToRebuild,
  createConfiguredZigFrameBuilder,
  cursorEquals,
  synchronizeCursorBlink,
} from '../shared/gpu-frame.js'
import { clearBacking, prepareBacking, releaseBacking } from '../shared/surface.js'
import { FrameObserver, type PreparedFrame } from '../shared/frame-observer.js'
import { RenderStateDirty } from '../../core/abi.js'
import type { ZigFrameBuilder } from '../../core/zig-frame.js'
import { buildZigFrame } from '../shared/atlas/zig-glyphs.js'
import type { LigatureFinder } from '../shared/ligatures/finder.js'
import { type RenderCursorSnapshot, type RenderRow } from '../../core/types.js'
import type { TerminalFittedFont } from '../../term/types.js'
import type { GlyphAtlas } from '../shared/atlas/atlas.js'
import type { CanvasGlyphRasterizer } from '../shared/atlas/canvas-rasterizer.js'
import type { SharedAtlasSync, SharedGlyphAtlas } from './shared-atlas.js'
import { acquireSharedAtlas, releaseSharedAtlas } from './atlas-registry.js'
import type { AtlasGpuTextures } from './gpu-textures.js'
import { renderCursorState, type InactiveCursorStyle, ligatureCursor } from '../shared/cursor.js'
import { fittedFontEquals } from '../../term/fit-math.js'
import {
  browserRenderClock,
  canonicalRendererTheme,
  copyFittedFont,
  fittedFontGeometryEquals,
  mergeRendererTheme,
  normalizeRendererGrid,
} from '../shared/config.js'
import { type CanonicalRendererTheme, type RendererTheme } from '../shared/instances/types.js'
import { RenderScheduler, seedBlinkPhase, type BlinkPhase } from '../shared/scheduler.js'
import { textPassGlyphCapacity, WebGpuTextPass, type TextPassCopy } from './text-pass.js'
import { WebGpuUnavailableError, type WebGpuUnavailableReason } from './unavailable.js'

export { WebGpuUnavailableError, type WebGpuUnavailableReason }

interface PreparedRenderer {
  readonly context: GPUCanvasContext
  readonly font: TerminalFittedFont
  readonly format: GPUTextureFormat
  readonly grid: RendererGridSize
}

interface ValidatedRenderer {
  readonly font: TerminalFittedFont
  readonly grid: RendererGridSize
}

interface ReplacementResources {
  readonly atlasTextures: AtlasGpuTextures
  readonly textPass: WebGpuTextPass
}

async function defaultDeviceFactory(
  adapterPolicy: 'hardware' | 'any',
  signal: AbortSignal,
  gpu = navigator.gpu,
): Promise<GPUDevice> {
  if (!gpu) throw new WebGpuUnavailableError('api', 'WebGPU is unavailable')
  let adapter: GPUAdapter | null
  try {
    adapter = await gpu.requestAdapter({
      powerPreference: 'high-performance',
    })
  } catch (cause) {
    throw new WebGpuUnavailableError('adapter', 'WebGPU adapter request failed', { cause })
  }
  signal.throwIfAborted()
  if (!adapter) {
    throw new WebGpuUnavailableError('adapter', 'WebGPU requestAdapter returned null')
  }
  if (adapterPolicy === 'hardware' && isSoftwareWebGpuAdapter(adapter)) {
    throw new WebGpuUnavailableError(
      'adapter',
      'Automatic WebGPU selection requires a hardware adapter',
    )
  }
  try {
    return await adapter.requestDevice()
  } catch (cause) {
    throw new WebGpuUnavailableError('adapter', 'WebGPU device request failed', { cause })
  }
}

function requireContext(canvas: HTMLCanvasElement | OffscreenCanvas): GPUCanvasContext {
  const context = canvas.getContext('webgpu')
  if (context) return context
  throw new WebGpuUnavailableError('context', 'Unable to create a WebGPU canvas context')
}

function alignedBytesPerRow(width: number): number {
  return Math.ceil((width * 4) / 256) * 256
}

function validateRenderer(options: WebGpuTerminalRendererOptions): ValidatedRenderer {
  return {
    font: copyFittedFont(options.font),
    grid: normalizeRendererGrid({
      columns: options.columns,
      rows: options.rows,
    }),
  }
}

function prepareRenderer(
  options: WebGpuTerminalRendererOptions,
  validated: ValidatedRenderer,
): PreparedRenderer {
  const gpu = canvasGpu(options.canvas)
  if (!gpu) throw new WebGpuUnavailableError('api', 'WebGPU is unavailable')
  const format = gpu.getPreferredCanvasFormat()
  return { ...validated, context: requireContext(options.canvas), format }
}

function canvasGpu(canvas: WebGpuTerminalRendererOptions['canvas']) {
  if ('ownerDocument' in canvas && canvas.ownerDocument?.defaultView)
    return canvas.ownerDocument.defaultView.navigator.gpu
  return navigator.gpu
}

const devices = new WeakMap<GPU, { automatic: DeviceOwner; explicit: DeviceOwner }>()

function deviceOwners(canvas: WebGpuTerminalRendererOptions['canvas']) {
  const gpu = canvasGpu(canvas)
  if (!gpu || gpu === navigator.gpu)
    return { automatic: hardwareDeviceOwner, explicit: defaultDeviceOwner }
  let owners = devices.get(gpu)
  if (!owners) {
    owners = {
      automatic: new DeviceOwner((signal) => defaultDeviceFactory('hardware', signal, gpu)),
      explicit: new DeviceOwner((signal) => defaultDeviceFactory('any', signal, gpu)),
    }
    devices.set(gpu, owners)
  }
  return owners
}

const defaultDeviceOwner = new DeviceOwner((signal) => defaultDeviceFactory('any', signal))
// Automatic selection cannot borrow an explicit software device.
const hardwareDeviceOwner = new DeviceOwner((signal) => defaultDeviceFactory('hardware', signal))
let defaultFrameCoordinator: FrameCoordinator | undefined
function sharedFrameCoordinator(): FrameCoordinator {
  return (defaultFrameCoordinator ??= new FrameCoordinator(browserRenderClock()))
}

export class WebGpuTerminalRenderer {
  private readonly bidi?: RowBidiMapper
  private zigBuilder?: ZigFrameBuilder
  private readonly ligatures?: LigatureFinder
  private sharedAtlas: SharedGlyphAtlas
  private atlasUploadedBytesValue = 0
  private atlasUploadOperationsValue = 0
  private atlasVersion = -1
  private readonly previousAtlasMetrics = { cacheHits: 0, cacheMisses: 0, evictions: 0 }
  private atlasTextures: AtlasGpuTextures
  private readonly canvas: HTMLCanvasElement | OffscreenCanvas
  private readonly context: GPUCanvasContext
  private cursor?: RenderCursorSnapshot
  private readonly textBlinkEnabled: boolean
  private readonly immediate: boolean
  private cursorBlinkPreference: boolean
  private cursorPhaseVisible = true
  private textPhaseVisible = true
  private device: GPUDevice
  private focused = false
  private inactiveCursorStyle?: InactiveCursorStyle
  private readonly replacementDeviceOwner: DeviceOwner
  private readonly ended = new AbortController()
  private deviceLease: DeviceLease
  private readonly coordinator?: FrameCoordinator
  private deviceGeneration = 1
  private disposed = false
  private font: TerminalFittedFont
  private format: GPUTextureFormat
  private grid: RendererGridSize
  private frameFailed = false
  private needsFullRebuild = true
  private backed: boolean
  private readonly frames: FrameObserver
  private readonly overlayRows = new Set<number>()
  private readonly onError?: (cause: unknown) => void
  private readonly renderState: RenderStateSource
  private restorePromise?: Promise<void>
  private readonly retiredReleases = new Set<Promise<void>>()
  private deviceUnavailable = false
  private readonly unsubscribeRenderRequest?: () => void
  private readonly scheduler: RenderScheduler
  private textPass: WebGpuTextPass
  private theme: CanonicalRendererTheme
  private themeInput: RendererTheme
  private readonly atlasMetricsSnapshot = {
    cacheHits: 0,
    cacheMisses: 0,
    evictions: 0,
    pages: 0,
  }
  private atlasMetricsOverrides?: Partial<typeof this.atlasMetricsSnapshot>
  private readonly metricsValue: RendererMetrics
  readonly backend = 'webgpu' as const
  readonly desynchronized = false

  get metrics(): RendererMetrics {
    return this.metricsValue
  }

  private constructor(
    options: WebGpuTerminalRendererOptions,
    lease: DeviceLease,
    replacementDeviceOwner: DeviceOwner,
    prepared: PreparedRenderer,
    bidi?: RowBidiMapper,
  ) {
    this.metricsValue = this.createMetricsObject()
    this.canvas = options.canvas
    this.context = prepared.context
    const device = lease.device
    this.device = device
    this.deviceLease = lease
    this.replacementDeviceOwner = replacementDeviceOwner
    this.coordinator = options.frameCoordinator
    if (!this.coordinator && !options.deviceFactory && !options.schedulerClock)
      this.coordinator = sharedFrameCoordinator()
    this.bidi = bidi
    this.renderState = options.renderState
    this.ligatures = options.ligatures
    this.onError = options.onError
    this.grid = prepared.grid
    this.font = prepared.font
    this.themeInput = mergeRendererTheme(options.theme)
    this.theme = canonicalRendererTheme(this.themeInput)
    this.textBlinkEnabled = options.textBlink ?? false
    this.immediate = options.presentation === 'immediate'
    this.cursorBlinkPreference = options.cursorBlink ?? false
    this.frames = new FrameObserver(options)
    this.backed = this.frames.startsBacked
    this.frames.resize(this.grid.rows)
    this.format = prepared.format
    this.resizeCanvas()
    this.sharedAtlas = acquireSharedAtlas(this.font, this, this.canvas)
    let atlasTextures: AtlasGpuTextures | undefined
    let textPass: WebGpuTextPass | undefined
    let scheduler: RenderScheduler | undefined
    try {
      if (this.backed) this.configureContext(device)
      atlasTextures = this.sharedAtlas.acquireTextures(device)
      this.atlasTextures = atlasTextures
      textPass = this.createTextPass()
      this.textPass = textPass
      this.textPass.syncAtlas(this.atlasTextures)
      this.atlasVersion = this.sharedAtlas.textureVersion(device)
      scheduler = new RenderScheduler({
        textBlink: options.textBlink,
        clock: options.schedulerClock ?? this.coordinator ?? browserRenderClock(),
        onFrame: () => this.drawReporting(),
        presentation: options.presentation,
      })
      this.scheduler = scheduler
      this.setReducedMotion(options.reducedMotion ?? false)
      this.frames.activateCanvasImage()
      this.scheduler.schedule()
      this.watchDeviceLoss(device, this.deviceGeneration)
      this.unsubscribeRenderRequest = this.renderState.subscribeRenderRequest?.(() =>
        this.scheduler.schedule(),
      )
    } catch (cause) {
      this.frames.dispose()
      scheduler?.dispose()
      textPass?.destroy()
      if (atlasTextures) this.sharedAtlas.releaseTextures(device)
      releaseSharedAtlas(this.sharedAtlas, this)
      throw cause
    }
  }

  private get atlas(): GlyphAtlas {
    return this.sharedAtlas.atlas
  }

  private get rasterizer(): CanvasGlyphRasterizer {
    return this.sharedAtlas.rasterizer
  }

  /** An abort before the device arrives ends the start without claiming the canvas. */
  static async create(
    options: WebGpuTerminalRendererOptions,
    signal?: AbortSignal,
  ): Promise<WebGpuTerminalRenderer> {
    const { deviceFactory } = options
    const bidi = options.bidi ? await loadBidiMapper() : undefined
    const validated = validateRenderer(options)
    const owners = deviceOwners(options.canvas)
    let owner = options.adapterPolicy === 'hardware' ? owners.automatic : owners.explicit
    if (deviceFactory) owner = new DeviceOwner(() => deviceFactory())
    if (options.deviceOwner) owner = options.deviceOwner
    const replacementOwner =
      options.replacementDeviceOwner ??
      (deviceFactory || options.deviceOwner ? owner : owners.explicit)
    const lease = await owner.acquire(signal)
    let prepared: PreparedRenderer | undefined
    try {
      signal?.throwIfAborted()
      textPassGlyphCapacity(lease.device, validated.grid.columns * validated.grid.rows)
      prepared = prepareRenderer(options, validated)
      return new WebGpuTerminalRenderer(options, lease, replacementOwner, prepared, bidi)
    } catch (cause) {
      try {
        prepared?.context.unconfigure()
      } catch {}
      await lease.release()
      throw cause
    }
  }

  [releaseBacking](): void {
    if (!this.backed) return
    this.backed = false
    this.frames.resize()
    this.coordinator?.flushOwner(this)
    // Notifications can prepare a new backing while the old group drains.
    if (this.backed || this.disposed) return
    this.unconfigureContext()
    clearBacking(this.canvas)
  }

  [prepareBacking](): boolean {
    this.coordinator?.flushOwner(this)
    if (this.disposed || this.frames.demand?.released) return false
    if (this.deviceUnavailable) {
      void this.restoreDevice(this.deviceGeneration).catch(() => {})
      return false
    }
    if (!this.backed) {
      this.needsFullRebuild = true
      try {
        this.backed = true
        this.resizeCanvas()
        this.configureContext(this.device)
      } catch (cause) {
        this[releaseBacking]()
        this.reportFrameFailure(cause)
        return false
      }
    }
    return this.frames.prepare(this.scheduler, () => this.coordinator?.flushOwner(this))
  }

  get canPaint(): boolean {
    return this.scheduler.canPaint
  }

  get hasPendingFrame(): boolean {
    return this.scheduler.hasPendingFrame
  }

  get hasPendingTimer(): boolean {
    return this.scheduler.hasPendingTimer
  }

  [seedBlinkPhase](phase: BlinkPhase): void {
    this.scheduler.seedBlinkPhase(phase)
  }

  clearTextureAtlas(): void {
    this.resetAtlasResources()
    if (this.disposed) return
    this.invalidateAll()
  }

  notifySelectionChange(): void {
    this.invalidateAll()
  }

  notifyScroll(): void {
    this.refreshRows(0, this.grid.rows - 1)
  }

  notifyWrite(): void {
    this.resetCursorBlink()
    this.scheduler.scheduleWrite()
    // A peer's frame callback runs inside the shared frame; submit before returning.
    if (this.immediate) this.coordinator?.flushOwner(this)
  }

  paintPending(): boolean {
    if (!this.backed && this.canPaint && !this.frames.demand?.released)
      return this[prepareBacking]()
    if (!this.scheduler.hasPendingFrame) return false
    this.scheduler.flush()
    return true
  }

  refreshRows(startRow: number, endRow: number): void {
    addOverlayRows(this.overlayRows, this.grid.rows, startRow, endRow)
    this.scheduler.schedule()
  }

  schedule(): void {
    this.scheduler.schedule()
  }

  setCursorBlinkEnabled(enabled: boolean): void {
    if (this.cursorBlinkPreference === enabled) return
    this.cursorBlinkPreference = enabled
    this.synchronizeCursorBlink()
  }

  setReducedMotion(reduced: boolean): void {
    this.scheduler.textBlink?.setReducedMotion(reduced)
  }

  setDocumentVisible(visible: boolean): void {
    this.scheduler.setDocumentVisible(visible)
  }

  setFocused(focused: boolean): void {
    if (this.focused === focused) return
    this.addCursorRow(this.cursor)
    this.focused = focused
    this.scheduler.setFocused(focused)
  }

  setInactiveCursorStyle(style: InactiveCursorStyle | undefined): void {
    if (this.inactiveCursorStyle === style) return
    this.addCursorRow(this.cursor)
    this.inactiveCursorStyle = style
    this.scheduler.schedule()
  }

  setFont(font: TerminalFittedFont): void {
    const next = copyFittedFont(font)
    if (fittedFontEquals(this.font, next)) return
    const geometryChanged = !fittedFontGeometryEquals(this.font, next)
    this.coordinator?.flushOwner(this)
    if (this.disposed) return
    this.switchSharedAtlas(next)
    this.font = next
    if (geometryChanged) this.rebuildGeometryResources()
    this.invalidateAll()
  }

  setTheme(theme: Partial<RendererTheme>): void {
    this.themeInput = mergeRendererTheme({ ...this.themeInput, ...theme })
    this.theme = canonicalRendererTheme(this.themeInput)
    this.invalidateAll()
  }

  resize(grid: RendererGridSize): void {
    this.coordinator?.flushOwner(this)
    if (this.disposed) return
    const next = normalizeRendererGrid(grid)
    if (this.gridEquals(next)) return
    textPassGlyphCapacity(this.device, next.columns * next.rows)
    for (const row of this.overlayRows) {
      if (row >= next.rows) this.overlayRows.delete(row)
    }
    this.grid = next
    this.resizeCanvas()
    this.replaceTextPass()
    this.frames.resize(this.grid.rows)
    this.repaintNow()
  }

  async capturePixels(): Promise<Uint8Array> {
    this.coordinator?.flushOwner(this)
    if (this.atlas.hasEvictions(this)) {
      this.needsFullRebuild = true
      this.scheduler.flush()
    }
    this.syncSharedAtlas()
    const width = this.canvas.width
    const height = this.canvas.height
    const bytesPerRow = alignedBytesPerRow(width)
    const output = this.device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    })
    let mapped = false
    let texture: GPUTexture | undefined
    try {
      texture = this.device.createTexture({
        format: this.format,
        size: [width, height],
        usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT,
      })
      const command = this.encodeAtlasFrame(texture.createView(), {
        texture,
        buffer: output,
        bytesPerRow,
        size: [width, height],
      })
      try {
        this.device.queue.submit([command])
        this.textPass.uploadsSubmitted()
        this.sharedAtlas.frameSubmitted(this, this.device)
      } catch (cause) {
        this.sharedAtlas.frameFailed(this, this.device)
        throw cause
      }
      await output.mapAsync(GPUMapMode.READ)
      mapped = true
      const sourcePixels = new Uint8Array(output.getMappedRange())
      const pixels = new Uint8Array(width * height * 4)
      for (let row = 0; row < height; row += 1) {
        const start = row * bytesPerRow
        const source = sourcePixels.subarray(start, start + width * 4)
        pixels.set(source, row * width * 4)
      }
      return pixels
    } finally {
      if (mapped) output.unmap()
      output.destroy()
      texture?.destroy()
    }
  }

  async simulateDeviceLoss(): Promise<void> {
    await this.restoreDevice(this.deviceGeneration)
  }

  dispose(): Promise<void> {
    if (!this.disposed) {
      this.disposed = true
      this.ended.abort()
      this.frames.dispose()
      this.coordinator?.flushOwner(this)
      this.deviceGeneration += 1
      this.unsubscribeRenderRequest?.()
      this.scheduler.dispose()
      this.syncAtlasMetrics()
      this.zigBuilder?.dispose()
      this.textPass.destroy()
      this.sharedAtlas.releaseTextures(this.device)
      releaseSharedAtlas(this.sharedAtlas, this)
      this.unconfigureContext()
    }
    return Promise.all([this.deviceLease.release(), this.restorePromise])
      .then(() => Promise.all(this.retiredReleases))
      .then(() => {})
  }

  private configureContext(device: GPUDevice): void {
    this.context.configure({
      alphaMode: 'premultiplied',
      device,
      format: this.format,
      usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT,
    })
  }

  private switchSharedAtlas(font: TerminalFittedFont): void {
    this.coordinator?.flushOwner(this)
    if (this.disposed) return
    const previous = this.sharedAtlas
    const next = acquireSharedAtlas(font, this, this.canvas)
    let textures: AtlasGpuTextures | undefined
    try {
      textures = next.acquireTextures(this.device)
      this.textPass.syncAtlas(textures)
    } catch (cause) {
      if (textures) next.releaseTextures(this.device)
      releaseSharedAtlas(next, this)
      throw cause
    }
    const counts = previous.metrics(this)
    this.previousAtlasMetrics.cacheHits += counts.cacheHits
    this.previousAtlasMetrics.cacheMisses += counts.cacheMisses
    this.previousAtlasMetrics.evictions += counts.evictions
    previous.releaseTextures(this.device)
    releaseSharedAtlas(previous, this)
    this.sharedAtlas = next
    this.atlasTextures = textures
    this.atlasVersion = next.textureVersion(this.device)
    this.zigBuilder?.clearGlyphs()
  }

  private syncSharedAtlas(): SharedAtlasSync {
    const sync = this.sharedAtlas.sync(this.device)
    this.atlasUploadedBytesValue += sync.uploadedBytes
    this.atlasUploadOperationsValue += sync.uploadOperations
    const version = this.sharedAtlas.textureVersion(this.device)
    if (version === this.atlasVersion) return sync
    this.atlasVersion = version
    this.atlasTextures = this.sharedAtlas.textures(this.device)
    this.textPass.syncAtlas(this.atlasTextures)
    return sync
  }

  private createTextPass(device: GPUDevice = this.device): WebGpuTextPass {
    return new WebGpuTextPass({
      textBlink: this.textBlinkEnabled,
      device,
      format: this.format,
      height: this.grid.rows * this.font.deviceCellHeight,
      instanceCount: this.grid.columns * this.grid.rows,
      width: this.grid.columns * this.font.deviceCellWidth,
    })
  }

  // A failed paint is this terminal's error; a shared frame or worker must not see it.
  private drawReporting(): void {
    if (!this.onError) return this.drawFrame()
    try {
      this.drawFrame()
    } catch (cause) {
      this.frames.demand?.fail(cause)
      this.onError(cause)
    }
  }

  private drawFrame(): void {
    if (!this.backed) return
    if (this.disposed) return
    if (this.atlas.hasEvictions(this)) this.needsFullRebuild = true
    this.coordinator?.flushOwner(this)
    if (this.disposed || !this.backed) return
    if (this.deviceUnavailable) {
      void this.restoreDevice(this.deviceGeneration).catch(() => {})
      return
    }
    // An oversized canvas texture invalidates every command in its queue submit, siblings' too.
    const limit = this.device.limits.maxTextureDimension2D
    if (this.canvas.width > limit || this.canvas.height > limit) {
      this.reportFrameFailure(
        createGhosttyError(
          'renderer.canvas',
          `The ${this.canvas.width}x${this.canvas.height} canvas exceeds this GPU's ${limit} pixel texture limit`,
        ),
      )
      return
    }
    const damage = this.renderState.update()
    if (this.renderState.hasSnapshot === false) return
    const cursor = this.renderState.readCursor()
    this.updateCursor(cursor)
    this.synchronizeCursorBlink()
    const phaseVisible = this.frames.cursorVisible(this.scheduler)
    if (this.cursorPhaseVisible !== phaseVisible) this.addCursorRow(cursor)
    this.cursorPhaseVisible = phaseVisible
    try {
      this.drawZigFrame(damage)
    } catch (cause) {
      this.reportFrameFailure(cause)
    }
  }

  private reportFrameFailure(cause: unknown): void {
    this.needsFullRebuild = true
    this.frames.demand?.fail(cause)
    if (this.frameFailed) return
    this.frameFailed = true
    this.coordinator?.flushPending()
    if (!this.disposed) this.onError?.(cause)
  }

  private retryCoordinatedFrame(cause: unknown): void {
    const retry = !this.frameFailed
    this.reportFrameFailure(cause)
    if (retry && !this.disposed) this.scheduler.schedule()
  }

  private drawZigFrame(damage: RenderStateDirty): void {
    const textBlink = this.scheduler.textBlink
    const phaseChanged = textBlink !== undefined && this.textPhaseVisible !== textBlink.visible
    const phaseOnly =
      !this.needsFullRebuild && damage === RenderStateDirty.False && this.overlayRows.size === 0
    if (!this.renderState.createFrameBuilder)
      throw createGhosttyError('frame_builder', 'The GPU renderer requires a native frame builder')
    if (
      !this.needsFullRebuild &&
      damage === RenderStateDirty.False &&
      this.overlayRows.size === 0 &&
      !phaseChanged
    ) {
      this.coordinator?.flushPending()
      if (!this.disposed) this.frames.notifyCleanUpdate(this.renderState)
      return
    }
    let builder = this.zigBuilder
    if (!builder || builder.columns !== this.grid.columns || builder.rows !== this.grid.rows) {
      this.zigBuilder = undefined
      builder?.dispose()
      builder = createConfiguredZigFrameBuilder(
        this.renderState,
        this.renderState.createFrameBuilder,
        this.grid,
        this.ligatures,
        this.bidi,
      )
      this.zigBuilder = builder
      this.needsFullRebuild = true
    }
    const options = {
      cellWidth: this.deviceCellWidth,
      cellHeight: this.deviceCellHeight,
      theme: this.theme,
      cursor: renderCursorState(
        this.cursor,
        this.cursorPhaseVisible,
        this.focused ? undefined : this.inactiveCursorStyle,
      ),
      full: this.needsFullRebuild,
      stableRows: this.textPass.drawCount === 2,
      overlayRows: this.overlayRows,
      ligatureCursor: this.ligatures
        ? ligatureCursor(this.cursor, this.focused ? undefined : this.inactiveCursorStyle)
        : undefined,
    }
    const status = phaseOnly
      ? 0
      : buildZigFrame(builder, this.atlas, this.rasterizer, options, this)
    if (status !== 0) {
      throw createGhosttyError(
        'frame_builder',
        `The native frame could not be built after atlas recovery (status ${status})`,
      )
    }
    if (textBlink) {
      textBlink.setNeeded(builder.blinkingRows > 0)
      this.textPhaseVisible = textBlink.visible
    }
    const updates = phaseOnly ? [] : builder.changedRanges()
    const rebuiltRows = phaseOnly ? 0 : builder.rowRebuilds
    const atlasSync = this.syncSharedAtlas()
    const operations = this.textPass.uploadFrame(builder, updates)
    const textPhaseChanged = textBlink ? this.textPass.setTextVisible(this.textPhaseVisible) : false
    if (
      !textPhaseChanged &&
      !options.full &&
      this.overlayRows.size === 0 &&
      !atlasSync.textureChanged &&
      atlasSync.uploadedBytes === 0 &&
      operations === 0 &&
      this.textPass.frameUploadedBytes === 0
    ) {
      this.acceptUnchangedFrame(
        damage,
        updates.map((update) => update.row),
      )
      return
    }

    if (!this.coordinator) {
      try {
        this.submitAtlasFrame(this.context.getCurrentTexture().createView())
      } catch (cause) {
        this.reportFrameFailure(cause)
        if (this.disposed || !this.backed) return
        // Retry once in this turn; an acquired canvas texture presents empty after an abandoned submit.
        this.submitAtlasFrame(this.context.getCurrentTexture().createView())
      }
      let rows: readonly RenderRow[] | undefined
      if (this.frames.requiresFullRows) {
        rows = options.full
          ? this.renderState.readRows({ packed: true })
          : this.rowsToRebuild(damage)
      }
      const frame = this.captureFrame(
        rows,
        updates.map((update) => update.row),
      )
      try {
        if (damage !== RenderStateDirty.False) this.renderState.acknowledge()
        this.recordFrame(rebuiltRows, operations)
        this.metricsValue.zigFrames += 1
        this.needsFullRebuild = false
        this.frameFailed = false
        this.overlayRows.clear()
        frame?.accept()
      } finally {
        frame?.discard()
      }
      frame?.notify('drawn')
      return
    }
    let command: GPUCommandBuffer
    try {
      command = this.encodeAtlasFrame(this.context.getCurrentTexture().createView())
    } catch (cause) {
      this.reportFrameFailure(cause)
      if (this.disposed || !this.backed) return
      command = this.encodeAtlasFrame(this.context.getCurrentTexture().createView())
    }
    let rows: readonly RenderRow[] | undefined
    if (this.frames.requiresFullRows) {
      rows = options.full ? this.renderState.readRows({ packed: true }) : this.rowsToRebuild(damage)
    }
    const textPass = this.textPass
    const frameDevice = this.device
    const frameAtlas = this.sharedAtlas
    let frame: PreparedFrame | undefined
    try {
      frame = this.captureFrame(
        rows,
        updates.map((update) => update.row),
      )
    } catch (cause) {
      frameAtlas.frameFailed(this, frameDevice)
      this.retryCoordinatedFrame(cause)
      return
    }
    const acknowledge =
      this.renderState[captureRenderAcknowledgement]?.() ??
      this.renderState.acknowledge.bind(this.renderState)
    this.coordinator.submit({
      owner: this,
      device: frameDevice,
      command,
      commit: () => {
        frameAtlas.frameSubmitted(this, frameDevice)
        if (this.disposed) {
          frame?.discard()
          return
        }
        try {
          textPass.acceptFrame()
          if (damage !== RenderStateDirty.False) acknowledge()
          this.recordFrame(rebuiltRows, operations)
          this.metricsValue.zigFrames += 1
          this.needsFullRebuild = false
          this.frameFailed = false
          this.overlayRows.clear()
          frame?.accept()
        } finally {
          frame?.discard()
        }
      },
      notify: () => {
        if (!this.disposed) frame?.notify('drawn')
      },
      failed: (cause) => {
        frameAtlas.frameFailed(this, frameDevice)
        frame?.discard()
        this.retryCoordinatedFrame(cause)
      },
    })
  }

  private encodeAtlasFrame(view: GPUTextureView, copy?: TextPassCopy): GPUCommandBuffer {
    this.sharedAtlas.beginFrame(this, this.device)
    try {
      return this.textPass.encode(view, copy)
    } catch (cause) {
      this.sharedAtlas.frameFailed(this, this.device)
      throw cause
    }
  }

  private submitAtlasFrame(view: GPUTextureView): void {
    this.sharedAtlas.beginFrame(this, this.device)
    try {
      this.textPass.submit(view)
      this.sharedAtlas.frameSubmitted(this, this.device)
    } catch (cause) {
      this.sharedAtlas.frameFailed(this, this.device)
      throw cause
    }
  }

  private acceptUnchangedFrame(damage: RenderStateDirty, changed: readonly number[]): void {
    const rows = this.frames.requiresFullRows ? this.rowsToRebuild(damage) : undefined
    const frame = this.captureFrame(rows, changed)
    try {
      if (damage !== RenderStateDirty.False) this.renderState.acknowledge()
      frame?.accept()
    } finally {
      frame?.discard()
    }
    // Settle peer submissions before observers can mutate their native state.
    this.coordinator?.flushPending()
    if (!this.disposed) frame?.notify('retained')
  }

  private get deviceCellHeight(): number {
    return this.font.deviceCellHeight
  }

  private get deviceCellWidth(): number {
    return this.font.deviceCellWidth
  }

  private addCursorRow(cursor: RenderCursorSnapshot | undefined): void {
    if (!cursor?.visible) return
    const row = cursor?.viewport?.y
    if (row === undefined) return
    if (row < 0 || row >= this.grid.rows) return
    this.overlayRows.add(row)
  }

  private captureFrame(
    rows: readonly RenderRow[] | undefined,
    changed: readonly number[] = rows?.map((row) => row.y) ?? [],
  ): PreparedFrame | undefined {
    return captureGpuFrame(
      this.frames,
      this.renderState,
      this.bidi,
      this.cursor,
      this.cursorPhaseVisible,
      this.focused ? undefined : this.inactiveCursorStyle,
      rows,
      changed,
    )
  }

  private gridEquals(grid: RendererGridSize): boolean {
    return this.grid.columns === grid.columns && this.grid.rows === grid.rows
  }

  private synchronizeCursorBlink(): void {
    synchronizeCursorBlink(this.scheduler, this.cursor, this.cursorBlinkPreference)
  }

  private updateCursor(cursor: RenderCursorSnapshot): void {
    const previous = this.cursor
    if (previous && cursorEquals(previous, cursor)) return
    this.addCursorRow(previous)
    this.addCursorRow(cursor)
    this.cursor = cursor
  }

  private invalidateAll(): void {
    this.frames.invalidate()
    this.needsFullRebuild = true
    this.scheduler.schedule()
  }

  private resetCursorBlink(): void {
    this.scheduler.setCursorBlinkEnabled(false)
    this.synchronizeCursorBlink()
  }

  // Assigning the canvas size wiped the backbuffer; a scheduled frame would
  // present it empty once before repainting.
  private repaintNow(): void {
    this.needsFullRebuild = true
    this.scheduler.flush()
  }

  private resetAtlasResources(): void {
    this.coordinator?.flushOwner(this)
    if (this.disposed) return
    this.zigBuilder?.clearGlyphs()
    this.sharedAtlas.invalidate()
  }

  private rebuildGeometryResources(): void {
    this.coordinator?.flushOwner(this)
    if (this.disposed) return
    this.resizeCanvas()
    if (this.backed && !this.deviceUnavailable) this.configureContext(this.device)
    this.replaceTextPass()
    this.frames.resize(this.grid.rows)
  }

  private createMetricsObject(): RendererMetrics {
    const read = <K extends keyof typeof this.atlasMetricsSnapshot>(key: K): number => {
      if (!this.disposed) this.syncAtlasMetrics()
      return this.atlasMetricsOverrides?.[key] ?? this.atlasMetricsSnapshot[key]
    }
    const write = <K extends keyof typeof this.atlasMetricsSnapshot>(
      key: K,
      value: number,
    ): void => {
      this.atlasMetricsSnapshot[key] = value
      if (this.disposed) {
        delete this.atlasMetricsOverrides?.[key]
        return
      }
      this.atlasMetricsOverrides ??= {}
      this.atlasMetricsOverrides[key] = value
    }
    return {
      zigFrames: 0,
      get atlasCacheHits() {
        return read('cacheHits')
      },
      set atlasCacheHits(value: number) {
        write('cacheHits', value)
      },
      get atlasCacheMisses() {
        return read('cacheMisses')
      },
      set atlasCacheMisses(value: number) {
        write('cacheMisses', value)
      },
      get atlasEvictions() {
        return read('evictions')
      },
      set atlasEvictions(value: number) {
        write('evictions', value)
      },
      get atlasPages() {
        return read('pages')
      },
      set atlasPages(value: number) {
        write('pages', value)
      },
      atlasUploadedBytes: 0,
      atlasUploadOperations: 0,
      deviceRestores: 0,
      draws: 0,
      instanceUploadOperations: 0,
      rebuiltRows: 0,
      submittedFrames: 0,
      uploadedBytes: 0,
    }
  }

  private syncAtlasMetrics(): void {
    const atlasMetrics = this.sharedAtlas.metrics(this)
    this.atlasMetricsSnapshot.cacheHits =
      this.previousAtlasMetrics.cacheHits + atlasMetrics.cacheHits
    this.atlasMetricsSnapshot.cacheMisses =
      this.previousAtlasMetrics.cacheMisses + atlasMetrics.cacheMisses
    this.atlasMetricsSnapshot.evictions =
      this.previousAtlasMetrics.evictions + atlasMetrics.evictions
    this.atlasMetricsSnapshot.pages = atlasMetrics.pages
  }

  private recordFrame(rebuiltRows: number, instanceUploadOperations: number): void {
    this.atlasMetricsOverrides = undefined
    this.metricsValue.atlasUploadedBytes = this.atlasUploadedBytesValue
    this.metricsValue.atlasUploadOperations = this.atlasUploadOperationsValue
    this.metricsValue.draws += this.textPass.drawCount
    this.metricsValue.instanceUploadOperations += instanceUploadOperations
    this.metricsValue.rebuiltRows += rebuiltRows
    this.metricsValue.submittedFrames += 1
    this.metricsValue.uploadedBytes += this.textPass.frameUploadedBytes
  }

  private replaceTextPass(): void {
    this.coordinator?.flushOwner(this)
    if (this.disposed) return
    const replacement = this.createTextPass()
    replacement.syncAtlas(this.atlasTextures)
    this.textPass.destroy()
    this.textPass = replacement
  }

  private resizeCanvas(): void {
    if (!this.backed) return
    const logicalWidth = this.grid.columns * this.font.cssCellWidth
    const logicalHeight = this.grid.rows * this.font.cssCellHeight
    this.canvas.width = this.grid.columns * this.deviceCellWidth
    this.canvas.height = this.grid.rows * this.deviceCellHeight
    if (!('style' in this.canvas)) return
    this.canvas.style.width = `${logicalWidth}px`
    this.canvas.style.height = `${logicalHeight}px`
  }

  private rowsToRebuild(damage: RenderStateDirty): readonly RenderRow[] {
    return collectRowsToRebuild(this.renderState, damage, this.needsFullRebuild, this.overlayRows)
  }

  private restoreDevice(expectedGeneration: number): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (expectedGeneration !== this.deviceGeneration) return Promise.resolve()
    if (this.restorePromise) return this.restorePromise
    this.frames.invalidate()
    this.deviceUnavailable = true
    const attempt = this.performDeviceRestore(expectedGeneration)
    this.restorePromise = attempt
    void attempt.then(
      () => this.clearRestorePromise(attempt),
      () => this.clearRestorePromise(attempt),
    )
    return attempt
  }

  private async performDeviceRestore(expectedGeneration: number): Promise<void> {
    const replacement = await this.requestReplacement()
    if (!replacement) return
    if (this.disposed || expectedGeneration !== this.deviceGeneration) {
      await replacement.release()
      return
    }
    let resources: ReplacementResources
    try {
      resources = this.prepareReplacement(replacement.device)
    } catch (cause) {
      await replacement.release()
      this.reportFrameFailure(cause)
      return
    }
    if (this.disposed || expectedGeneration !== this.deviceGeneration) {
      resources.textPass.destroy()
      this.sharedAtlas.releaseTextures(replacement.device)
      this.unconfigureContext()
      await replacement.release()
      return
    }
    const previous = this.deviceLease
    this.textPass.destroy()
    this.sharedAtlas.releaseTextures(this.device)
    this.device = replacement.device
    this.deviceLease = replacement
    this.textPass = resources.textPass
    this.atlasVersion = this.sharedAtlas.textureVersion(replacement.device)
    this.atlasTextures = resources.atlasTextures
    this.deviceGeneration += 1
    this.deviceUnavailable = false
    const release = previous.release()
    this.retiredReleases.add(release)
    const forget = () => this.retiredReleases.delete(release)
    void release.then(forget, forget)
    this.needsFullRebuild = true
    this.metricsValue.deviceRestores += 1
    this.watchDeviceLoss(replacement.device, this.deviceGeneration)
    this.scheduler.schedule()
  }

  private prepareReplacement(device: GPUDevice): ReplacementResources {
    let textPass: WebGpuTextPass | undefined
    let atlasTextures: AtlasGpuTextures | undefined
    try {
      textPassGlyphCapacity(device, this.grid.columns * this.grid.rows)
      atlasTextures = this.sharedAtlas.acquireTextures(device)
      textPass = this.createTextPass(device)
      textPass.syncAtlas(atlasTextures)
      if (this.backed) this.configureContext(device)
      return { atlasTextures, textPass }
    } catch (cause) {
      textPass?.destroy()
      if (atlasTextures) this.sharedAtlas.releaseTextures(device)
      this.unconfigureContext()
      throw cause
    }
  }

  private async requestReplacement(): Promise<DeviceLease | undefined> {
    try {
      this.deviceLease.retire()
      return await this.replacementDeviceOwner.acquire(this.ended.signal)
    } catch (cause) {
      if (!this.disposed) this.reportFrameFailure(cause)
      return undefined
    }
  }

  private clearRestorePromise(attempt: Promise<void>): void {
    if (this.restorePromise !== attempt) return
    this.restorePromise = undefined
    // A caller may retry in the rejection handler before this attempt has unwound.
    this.frames.demand?.wake()
  }

  private unconfigureContext(): void {
    try {
      this.context.unconfigure()
    } catch {}
  }

  private watchDeviceLoss(device: GPUDevice, generation: number): void {
    const owner = new WeakRef(this)
    void device.lost.then(
      () => {
        void owner
          .deref()
          ?.restoreDevice(generation)
          .catch(() => {})
      },
      () => {},
    )
  }
}
