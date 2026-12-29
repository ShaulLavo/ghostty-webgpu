import { SearchOverlay } from './search-overlay.js'
import { SearchPhase, type TerminalSearchEvent } from '../term/search-types.js'
import { loadBidiMapper } from '../bidi/loader.js'
import type { SelectionCoordinates, SelectionPoint } from '../core/selection.js'
import { createExtensionDispatch, ExtensionManager } from '../extensions/manager.js'
import {
  TerminalInputType,
  type Extension,
  type ExtensionHandle,
  type TerminalInputHandler,
} from '../extensions/types.js'
import type {
  ReadLinesOptions,
  TerminalGeometry,
  TerminalTextMeasurement,
  TerminalLine,
  TerminalLogicalLine,
  TerminalScrollbar,
  TerminalSelectionFormatOptions,
  TerminalWorkingDirectory,
} from '../core/types.js'
import type { RendererFrameSnapshot, RendererTextFrameSnapshot } from '../render/shared/types.js'
import type { InactiveCursorStyle } from '../render/shared/cursor.js'
import { bindCanvasImage, bindStartupBackend, CanvasImageRelay } from './canvas-image.js'
import {
  attachCanvasImage,
  observeDisplayedFrame,
  startupBackend,
  startupCanvas,
  wakeStartupHandoff,
} from '../render/shared/displayed-frame.js'
import { TerminalInputRouter } from './terminal-host-input-router.js'
import { observeDocumentLoss, observeOpeningLoss } from './terminal-visibility.js'
import { liveDocument, moveLocal, type StagedRenderer } from './move.js'
import { TerminalHostInput } from './terminal-host-input.js'
import { TerminalHostPointer } from './terminal-host-pointer.js'
import { TerminalHostEvents } from './terminal-host-events.js'
import { TerminalHostSurface } from './terminal-host-surface.js'
import {
  browserOutputTimingClock,
  outputTimingLimits,
  OutputTimingTracker,
  type OutputTimingLimits,
} from './output-timing.js'
import type { LinkProvider, LinkProviderRegistration } from '../term/links.js'
import type { LocalTerminalExecution } from './execution-local.js'
import { TerminalWriteQueue } from './write-queue.js'
import type { TerminalBatchedWriteOptions } from './write-queue.js'
import type {
  TerminalSubmittedFrame,
  TerminalSubmittedSnapshot,
  TerminalSubmittedText,
} from './submitted-frame.js'
import type { SurfaceRelease } from '../render/shared/surface.js'
import type { SurfaceResult, TerminalApi, TerminalResult } from './terminal-api.js'
import type { WorkerTerminalExecution } from '../worker/execution.js'
import { TerminalWorkerError, workerError } from '../transport/worker-errors.js'
import type {
  TerminalAppearance,
  TerminalAppearanceOptions,
  TerminalColorScheme,
  TerminalCursorSettings,
  TerminalFittedFont,
  TerminalFontSettings,
  TerminalGrid,
  TerminalInputData,
  TerminalInputResult,
  TerminalKeyInput,
  TerminalMutationResult,
  TerminalSessionSubscription,
  TerminalTheme,
} from '../term/types.js'
import { TerminalHostAccessibility } from './terminal-host-accessibility.js'
import { createDomClipboardPolicyAdapter } from './clipboard.js'
import { CleanupStack, invokeCleanup, type Cleanup } from './cleanup.js'
import {
  createTerminalElements,
  type TerminalElements,
  type TerminalElementsOptions,
} from './elements.js'
import {
  fitTerminalFont,
  gridEquals,
  fittedFontEquals,
  fittedFontSettingsEqual,
  terminalPixelRatio,
  type TerminalFitEnvironment,
  type TerminalFitMeasurementResult,
  type TerminalFitResult,
} from './fit.js'
import type { LigatureFinder, TerminalLigatures } from '../render/shared/ligatures/finder.js'
import { createTerminalScrollbar, type TerminalScrollbarController } from './scrollbar.js'
import type {
  GhosttyWebGpuRenderer,
  GhosttyWebGpuRendererFactory,
  GhosttyWebGpuTerminalEventMap,
  GhosttyWebGpuTerminalEventType,
  GhosttyWebGpuTerminalDiagnostics,
  GhosttyWebGpuTerminalLifecycle,
  GhosttyWebGpuTerminalFromSessionOptions,
  TerminalHostOptions,
  GhosttyWebGpuTerminalListener,
  GhosttyWebGpuTerminalOptions,
  GhosttyWebGpuTerminalScrollbarOptions,
  GhosttyWebGpuTerminalSubscription,
  TerminalInputModes,
  TerminalInputConnection,
  TerminalGeneratedInput,
} from './types.js'
import { RendererMode } from '../render/shared/types.js'
import { TerminalLifecycle } from './types.js'

const defaultScrollbarWidth = 12

function scrollbarWidth(value: number | undefined): number {
  if (value === undefined) return defaultScrollbarWidth
  if (Number.isFinite(value) && value > 0) return value
  throw new RangeError('scrollbarWidth must be a finite positive number')
}

function openAbortError(parent: HTMLElement): Error {
  const DomException = parent.ownerDocument.defaultView?.DOMException
  if (DomException) return new DomException('Terminal open was cancelled', 'AbortError')
  const error = new Error('Terminal open was cancelled')
  error.name = 'AbortError'
  return error
}

// Renderers leave default cells transparent; the root fills the grid, padding and fit remainder.
function applyRootBackground(root: HTMLElement, appearance: TerminalAppearance): void {
  const { r, g, b } = appearance.rendererTheme.background
  root.style.backgroundColor = `rgb(${r} ${g} ${b} / ${appearance.backgroundOpacity})`
}

function subscriptionCleanup(subscription: TerminalSessionSubscription): Cleanup {
  return () => subscription.dispose()
}

export class TerminalHost<Mode extends 'sync' | 'async' = 'sync'> implements TerminalApi<Mode> {
  private searchOverlay?: SearchOverlay
  private searchMapper?: Awaited<ReturnType<typeof loadBidiMapper>>
  private readonly commands: LocalTerminalExecution['commands'] | WorkerTerminalExecution
  private readonly accessibility: TerminalHostAccessibility
  private readonly surface: TerminalHostSurface
  private publicFrameSource?: TerminalSubmittedSnapshot
  private publicFrame?: TerminalSubmittedFrame
  private readonly autoFit: boolean
  private readonly cleanup = new CleanupStack()
  private binding = new CleanupStack()
  private moving?: AbortController
  private readonly movable: boolean
  private readonly compositorAsset?: string | URL
  private elementsValue?: TerminalElements
  private fittedFont?: TerminalFittedFont
  private workerCanvasSize?: {
    readonly canvas: HTMLCanvasElement
    readonly width: number
    readonly height: number
  }
  private readonly canvasImages = new CanvasImageRelay((cause) =>
    this.reportError(cause, 'renderer.canvasImage'),
  )
  private readonly fitEnvironment?: Partial<TerminalFitEnvironment>
  private extensions?: ExtensionManager
  private readonly extensionDispatch = createExtensionDispatch()
  private readonly events = new TerminalHostEvents(
    {
      appearance: () => this.execution.appearance,
      grid: () => this.execution.grid,
      lifecycle: () => this.stateValue,
    },
    this.extensionDispatch,
  )
  private generation = 0
  private readonly input: TerminalHostInput
  private readonly inputRouter = new TerminalInputRouter({
    dispatch: this.extensionDispatch,
    isOpen: () => this.stateValue === TerminalLifecycle.open,
    reportError: (cause, operation) => this.reportError(cause, operation),
  })
  private inactiveCursorStyle?: InactiveCursorStyle
  private lastFrame?: RendererTextFrameSnapshot
  private layoutCommitted = false
  private readonly padding
  private readonly pointer: TerminalHostPointer
  private renderer?: GhosttyWebGpuRenderer
  private readonly rendererFactory?: GhosttyWebGpuRendererFactory
  private readonly bidi: boolean
  private readonly textBlink: boolean
  private readonly ligatures: TerminalLigatures | undefined
  private ligatureFinder?: Promise<LigatureFinder | undefined>
  private readonly rendererMode: GhosttyWebGpuTerminalOptions['rendererMode']
  private readonly presentation: GhosttyWebGpuTerminalOptions['presentation']
  private readonly outputTimingLimits: OutputTimingLimits
  private outputTimingTracker?: OutputTimingTracker
  private timedWorkerWrite?: { readonly sequence: number; readonly control: number }
  private scrollbar?: TerminalScrollbarController
  private readonly scrollbarOptions?: GhosttyWebGpuTerminalScrollbarOptions | false
  private readonly scrollbarWidthValue: number
  private stateValue: GhosttyWebGpuTerminalLifecycle = TerminalLifecycle.created
  private readonly writeQueue: TerminalWriteQueue<TerminalMutationResult>

  protected constructor(
    protected readonly execution: LocalTerminalExecution | WorkerTerminalExecution,
    options: TerminalHostOptions,
    defaultRendererFactory?: GhosttyWebGpuRendererFactory,
  ) {
    this.movable =
      execution.kind === 'sync' &&
      options.autoFit !== false &&
      !options.elements &&
      !options.rendererFactory
    this.commands = execution.kind === 'sync' ? execution.commands : execution
    bindCanvasImage(this, this.canvasImages)
    bindStartupBackend(this, () => this.resolveStartupBackend())
    this.cleanup.add(() => this.events.disposeText())
    this.accessibility = new TerminalHostAccessibility(
      options.accessibility,
      options.accessibleLabel,
      {
        frame: () => this.execution.submittedFrame,
        visible: () => this.surface.foreground,
        onError: (cause, operation) => this.reportError(cause, operation),
      },
    )
    this.autoFit = options.autoFit !== false
    const propose = typeof options.autoFit === 'function' ? options.autoFit : undefined
    this.compositorAsset = options.compositorAsset
    this.fitEnvironment = options.fitEnvironment
    this.input = new TerminalHostInput(
      {
        copySelection: options.copySelection,
        inputHooks: options.inputHooks,
        keyboard: options.keyboard,
      },
      {
        execution,
        claimKey: this.inputRouter.claimKey,
        claimText: this.inputRouter.claimText,
        elements: () => this.elementsValue,
        font: () => this.fittedFont,
        isPresent: () =>
          this.stateValue === TerminalLifecycle.open ||
          this.stateValue === TerminalLifecycle.opening,
        lastFrame: () => this.lastFrame,
        noteInput: () => this.writeQueue.noteInput(),
        onError: (cause, operation) => this.reportError(cause, operation),
        setDocumentVisible: (visible) => {
          this.surface.setForeground(visible)
          this.accessibility.visibilityChanged(visible)
        },
        setFocused: (focused) => this.handleFocused(focused),
        setReducedMotion: (reduced) => this.renderer?.setReducedMotion?.(reduced),
      },
    )
    this.padding = options.padding
    this.pointer = new TerminalHostPointer(
      {
        execution,
        pointer:
          propose && execution.kind === 'sync' ? execution.controlledPointer() : execution.pointer,
        elements: () => this.elementsValue,
        layoutCommitted: () => this.layoutCommitted,
        onError: (cause, operation) => this.reportError(cause, operation),
        hooks: options.pointerHooks,
        releaseText: () => this.input.releaseText(),
        scrollbar: () => this.scrollbar,
        onTouchScroll: () => this.scrollbar?.notifyActivity(),
        wakeHandoff: () => this.wakeStartupHandoff(),
      },
      options.linkActivationModifier,
    )
    this.rendererFactory = options.rendererFactory ?? defaultRendererFactory
    this.bidi = options.bidi ?? false
    this.textBlink = options.textBlink ?? false
    this.ligatures = options.ligatures
    this.rendererMode = options.rendererMode
    this.presentation = options.presentation
    this.outputTimingLimits = outputTimingLimits(options.outputTiming)
    this.writeQueue = new TerminalWriteQueue(
      (data) => this.writeParsed(data, true),
      options.writeQueue,
    )
    this.scrollbarOptions = options.scrollbar
    this.scrollbarWidthValue =
      options.scrollbar === false ? 0 : scrollbarWidth(options.scrollbar?.width)

    const initialGrid = this.autoFit ? undefined : { ...options.appearance?.grid }
    this.surface = new TerminalHostSurface(execution, {
      autoFit: this.autoFit,
      propose,
      renderWhenOffscreen: options.renderWhenOffscreen === true,
      environment: this.fitEnvironment,
      scrollbarWidth: this.scrollbarWidthValue,
      elements: () => this.elementsValue,
      padding: this.padding,
      applyFit: (result) => this.applyFit(result),
      commitFixed: () => {
        if (!this.fittedFont) throw new Error('Fixed terminal layout requires a measured font')
        this.commitFixedFont(this.fittedFont, initialGrid)
      },
      clearAtlas: () => this.renderer?.clearTextureAtlas?.(),
      fixedRatio: () => this.fittedFont?.pixelRatio,
      measureFixedFont: () => this.measureFixedFont(execution.appearance.font),
      flush: () => this.writeQueue.flush(),
      visibilityChanged: (visible) => this.outputTimingTracker?.visibilityChanged(visible),
      visibilityConfirmed: () => this.wakeStartupHandoff(),
      report: (cause, operation) => this.reportError(cause, operation),
    })
    const elements = options.elements
    if (elements) {
      this.elementsValue = elements
      this.binding.add(() => elements.dispose())
    }
    try {
      if (this.execution.kind === 'sync')
        this.execution.commands.setClipboardWritePolicy(
          createDomClipboardPolicyAdapter({
            onError: (cause, operation) => this.reportError(cause, operation),
            policy: options.clipboardWrite,
          }),
        )
      if (options.extensions?.length) this.extensionManager().install(options.extensions)
    } catch (cause) {
      // The original failure is what the caller sees; a teardown rejection would only mask it.
      void Promise.resolve(this.dispose()).catch(() => {})
      throw cause
    }
  }

  use<Api = void>(extension: Extension<Api>): TerminalResult<Mode, ExtensionHandle<Api>> {
    if (this.execution.kind === 'async') {
      return this.result(
        Promise.resolve().then(() => {
          this.ensureActive()
          return this.extensionManager().use(extension)
        }),
      )
    }
    this.ensureActive()
    return this.result(this.extensionManager().use(extension))
  }

  connectInput(handler: TerminalInputHandler): TerminalResult<Mode, TerminalInputConnection> {
    if (this.execution.kind === 'async') {
      return this.result(
        Promise.resolve().then(() => {
          this.ensureActive()
          throw workerError('capability', 'connectInput', { actor: 'worker' })
        }),
      )
    }
    this.ensureActive()
    return this.result(this.inputRouter.connect(handler))
  }

  private extensionManager(): ExtensionManager {
    this.extensions ??= new ExtensionManager({
      dispatch: this.extensionDispatch,
      terminal: this,
      registerLinkProvider: (provider) => this.registerLinkProvider(provider),
      onError: (cause, operation) => this.events.emitError(cause, operation),
    })
    return this.extensions
  }

  get inputModes(): TerminalInputModes {
    this.ensureActive()
    if (this.execution.kind !== 'sync')
      throw workerError('capability', 'inputModes', { actor: 'worker' })
    return {
      alternateScreen: this.execution.alternateScreen,
      mouseReporting: this.execution.pointer.mouseTracking(),
    }
  }

  static fromWorker(
    execution: WorkerTerminalExecution,
    options: GhosttyWebGpuTerminalFromSessionOptions,
  ): TerminalHost<'async'> {
    return new TerminalHost<'async'>(execution, options)
  }

  private emptyInputResult(): TerminalResult<Mode, TerminalInputResult> {
    const empty = new Uint8Array()
    return this.result(this.execution.kind === 'async' ? Promise.resolve(empty) : empty)
  }

  private result<Value>(value: Value | Promise<Value>): TerminalResult<Mode, Value> {
    return value as TerminalResult<Mode, Value>
  }

  get appearance(): TerminalAppearance {
    this.ensureActive()
    return this.execution.appearance
  }

  get canvas(): HTMLCanvasElement | undefined {
    return this.elementsValue?.canvas
  }

  get diagnostics(): GhosttyWebGpuTerminalDiagnostics {
    return Object.freeze({
      hasPendingFrame: this.hasPendingFrame,
      hasPendingLinkResolution: this.hasPendingLinkResolution,
      hasPendingTimer: this.hasPendingTimer,
      lifecycle: this.stateValue,
      pointerOwner: this.pointer.owner,
      pressedButtonCount: this.pointer.pressedButtonCount,
      rendererBackend:
        this.execution.kind === 'async' ? this.execution.backend : this.renderer?.backend,
      desynchronized: this.renderer?.desynchronized === true,
      scrollbarVisible: this.scrollbar?.visible === true,
    })
  }

  get element(): HTMLDivElement | undefined {
    return this.elementsValue?.root
  }

  get hasPendingFrame(): boolean {
    if (this.execution.kind === 'async') return this.execution.hasPendingRequest
    return this.renderer?.hasPendingFrame === true || this.surface.fit?.hasPendingFrame === true
  }

  get hasPendingLinkResolution(): boolean {
    return this.pointer.hasPendingResolution
  }

  get hasPendingTimer(): boolean {
    if (this.renderer?.hasPendingTimer === true) return true
    if (this.scrollbar?.hasPendingTimer === true) return true
    return this.pointer.hasPendingAutoscroll
  }

  get lifecycle(): GhosttyWebGpuTerminalLifecycle {
    return this.stateValue
  }

  get pendingWriteBytes(): number {
    return this.writeQueue.pendingBytes
  }

  protected get hasPendingWrites(): boolean {
    return this.writeQueue.hasPendingWrites
  }

  get textarea(): HTMLTextAreaElement | undefined {
    return this.elementsValue?.textarea
  }

  open(parent: HTMLElement): Promise<void> {
    return new Promise((resolve, reject) => {
      this.openIn(parent, reject).then(resolve, reject)
    })
  }

  private async openIn(parent: HTMLElement, cancel: (cause: Error) => void): Promise<void> {
    this.ensureCreated()
    this.stateValue = TerminalLifecycle.opening
    const generation = this.nextGeneration()
    const opening = new AbortController()
    let renderer: GhosttyWebGpuRenderer | undefined
    try {
      const elements = this.installElements(parent)
      observeOpeningLoss({ root: elements.root, signal: opening.signal }, () => {
        elements.dispose({ documentClosing: true })
        void Promise.resolve(this.dispose()).catch(() => {})
        // WebKit never resumes an `await` in a removed frame, so the caller is told from here.
        cancel(openAbortError(parent))
      })
      applyRootBackground(elements.root, this.execution.appearance)
      this.subscribeToSession()
      const bidiMapper = this.bidi ? await loadBidiMapper() : undefined
      const initialFit = this.prepareInitialFit(elements)
      const initialAppearance = this.execution.appearance
      renderer = await this.createRenderer(elements, initialAppearance, initialFit?.result)
      if (!this.isOpening(generation) || elements.signal.aborted) {
        throw openAbortError(parent)
      }
      if (renderer) this.installRenderer(renderer)
      renderer = undefined
      this.reconcileRendererAppearance(elements, initialAppearance)
      this.attachPresentation(elements, bidiMapper, initialAppearance, initialFit)
      this.stateValue = TerminalLifecycle.open
      // A listener can close the document, and an open terminal then retires its presentation.
      opening.abort()
      this.events.emit('open', elements.root)
      this.events.flushPending()
      if (this.surface.controlled) this.surface.fitNow()
    } catch (cause) {
      if (renderer)
        invokeCleanup(
          () => renderer?.dispose(),
          () => {},
        )
      const cancelled = !this.isOpening(generation)
      await Promise.resolve(this.dispose()).catch(() => {})
      if (cancelled) throw openAbortError(parent)
      throw cause
    } finally {
      opening.abort()
    }
  }

  protected async movePresentation(
    parent: HTMLElement,
    factory: GhosttyWebGpuRendererFactory,
    signal?: AbortSignal,
  ): Promise<void> {
    this.ensureOpen()
    const execution = this.execution
    if (execution.kind !== 'sync' || !this.movable)
      throw new Error('Moving requires a local, auto-fit terminal with built-in rendering')
    if (this.moving) throw new Error('A terminal move is already in progress')
    const move = new AbortController()
    this.moving = move
    const cancel = () => move.abort(signal?.reason)
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      signal?.throwIfAborted()
      const source = this.elementsValue
      if (source && !liveDocument(source.root.ownerDocument)) this.losePresentation(source, true)
      this.checkMove(move.signal)
      const bidi = this.bidi ? await loadBidiMapper() : undefined
      const ligatures = await this.ligatureFinder
      await moveLocal(parent, execution, factory, move.signal, {
        source,
        environment: this.fitEnvironment,
        padding: this.padding,
        getScrollbarWidth: () => this.scrollbarWidthValue,
        check: () => this.checkMove(move.signal),
        flush: () => this.writeQueue.flush(),
        options: (elements, appearance, font) => {
          applyRootBackground(elements.root, appearance)
          return this.rendererOptions(elements, appearance, font, ligatures, true)
        },
        rollback: () => {
          if (this.elementsValue && this.stateValue === TerminalLifecycle.open) {
            this.runUiOperation('move.rollback', () => execution.restoreBacking())
          }
        },
        commit: (elements, staged, fit) => this.commitMove(elements, staged, fit, bidi),
      })
    } finally {
      signal?.removeEventListener('abort', cancel)
      this.moving = undefined
    }
  }

  private checkMove(signal: AbortSignal): void {
    signal.throwIfAborted()
    this.ensureOpen()
    const execution = this.execution
    if (
      execution.kind !== 'sync' ||
      execution.renderHeld ||
      execution.surface.preparing ||
      execution.surface.released ||
      this.input.busy ||
      !this.pointer.canAdoptCanvas ||
      this.scrollbar?.dragging
    )
      throw new Error('Terminal presentation is busy')
  }

  private commitMove(
    elements: TerminalElements,
    staged: StagedRenderer,
    fit: TerminalFitResult,
    bidiMapper: Awaited<ReturnType<typeof loadBidiMapper>> | undefined,
  ): void {
    const execution = this.execution
    if (execution.kind !== 'sync') throw new Error('Local terminal required')
    const appearance = execution.appearance
    const previous = this.binding
    const renderer = execution.detachRenderer()
    this.binding = new CleanupStack()
    this.binding.add(() => elements.dispose())
    this.elementsValue = elements
    this.fittedFont = fit.font
    this.layoutCommitted = true
    execution.commitLayout(fit.font, fit.padding)
    this.input.retire()
    this.surface.cover(elements)
    observeDocumentLoss(elements, () => this.losePresentation(elements, true))
    try {
      try {
        staged.commit()
      } finally {
        previous.dispose((cause) => this.events.emitError(cause, 'dispose'))
        renderer?.dispose()
        this.scrollbar = undefined
      }
      if (elements.signal.aborted) return
      execution.focus.setFocused(false)
      if (elements.signal.aborted) return
      if (!elements.root.isConnected) throw new Error('Terminal destination was removed')
      this.attachPresentation(elements, bidiMapper, appearance)
      if (elements.signal.aborted) return
      if (!elements.root.isConnected) throw new Error('Terminal destination was removed')
      this.renderer?.setInactiveCursorStyle?.(this.inactiveCursorStyle)
      this.surface.received(elements, () => {
        const dispose = this.surface.installFit(elements)
        if (elements.signal.aborted) return dispose()
        this.binding.add(dispose)
        this.renderer?.refreshRows?.(0, this.execution.grid.rows - 1)
      })
    } catch (cause) {
      // The switch is irreversible. An unbound terminal remains available for recovery.
      this.losePresentation(elements)
      this.reportError(cause, 'move')
    }
  }

  private losePresentation(elements: TerminalElements, documentClosing = false): void {
    if (this.elementsValue !== elements || this.stateValue !== TerminalLifecycle.open) return
    this.input.interrupt()
    if (this.elementsValue !== elements) return
    if (documentClosing) elements.dispose({ documentClosing })
    this.retirePresentation()
    if (this.execution.kind === 'sync') this.execution.focus.setFocused(false)
  }

  private retirePresentation(): void {
    if (this.execution.kind !== 'sync') return
    this.binding.dispose((cause) => this.events.emitError(cause, 'dispose'))
    this.scrollbar = undefined
    this.elementsValue = undefined
    this.fittedFont = undefined
    this.lastFrame = undefined
    this.layoutCommitted = false
    this.execution.detachRenderer()?.dispose()
  }

  private attachPresentation(
    elements: TerminalElements,
    bidiMapper: Awaited<ReturnType<typeof loadBidiMapper>> | undefined,
    initialAppearance: TerminalAppearance,
    initialFit?: TerminalFitMeasurementResult,
  ): void {
    if (this.movable && !this.surface.concealed)
      observeDocumentLoss(elements, () => this.losePresentation(elements, true))
    this.binding.add(this.surface.attach(elements))
    this.accessibility.visibilityChanged(this.surface.foreground)
    this.binding.add(() => this.accessibility.dispose())
    this.accessibility.attach(elements)
    this.installScrollbar(elements, initialFit?.result.scrollbarWidth)
    this.input.attach(elements, (cleanup) => this.binding.add(cleanup))
    const initialFitResult =
      initialFit &&
      this.execution.appearance === initialAppearance &&
      gridEquals(this.execution.grid, initialFit.result.grid)
        ? initialFit.result
        : undefined
    if (!this.surface.concealed)
      this.binding.add(
        this.surface.installFit(elements, initialFitResult, initialFit?.desiredPadding),
      )
    this.binding.add(() => this.pointer.dispose())
    this.searchMapper = bidiMapper
    this.pointer.attach(elements, bidiMapper)
    this.replayLastFrame()
  }

  on<TType extends GhosttyWebGpuTerminalEventType>(
    type: TType,
    listener: GhosttyWebGpuTerminalListener<TType>,
  ): GhosttyWebGpuTerminalSubscription {
    this.ensureActive()
    if (type !== 'outputTiming') return this.events.on(type, listener)
    this.outputTimingTracker ??= this.createOutputTimingTracker()
    const subscription = this.events.on(type, listener)
    return {
      dispose: () => {
        subscription.dispose()
        this.releaseOutputTiming()
      },
    }
  }

  // The last listener leaving drops recorded input and any open burst.
  private releaseOutputTiming(): void {
    if (this.events.hasListeners('outputTiming')) return
    this.outputTimingTracker?.dispose()
    this.outputTimingTracker = undefined
    this.timedWorkerWrite = undefined
  }

  onData(listener: GhosttyWebGpuTerminalListener<'data'>): GhosttyWebGpuTerminalSubscription {
    return this.on('data', listener)
  }

  onResize(listener: GhosttyWebGpuTerminalListener<'resize'>): GhosttyWebGpuTerminalSubscription {
    return this.on('resize', listener)
  }

  onFrame(listener: GhosttyWebGpuTerminalListener<'frame'>): GhosttyWebGpuTerminalSubscription {
    return this.on('frame', listener)
  }

  onText(listener: (text: TerminalSubmittedText) => void): GhosttyWebGpuTerminalSubscription {
    this.ensureActive()
    return this.events.onText(this.execution.submittedFrame?.frame ?? 0, listener)
  }

  get submittedFrame(): TerminalSubmittedFrame | undefined {
    this.ensureActive()
    const frame = this.execution.submittedFrame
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

  geometry(): TerminalResult<Mode, TerminalGeometry> {
    this.ensureActive()
    return this.result(this.commands.geometry())
  }

  measure(text: string): TerminalResult<Mode, number> {
    this.ensureActive()
    return this.result(this.commands.measure(text))
  }

  measureTexts(texts: readonly string[]): TerminalResult<Mode, TerminalTextMeasurement> {
    this.ensureActive()
    return this.result(this.commands.measureTexts(texts))
  }

  writeAndReadGeometry(data: TerminalInputData): TerminalResult<Mode, TerminalGeometry> {
    this.ensureOpen()
    this.writeQueue.flush()
    this.pointer.invalidateLinks()
    const timing = this.observedOutputTiming()
    const sequence = timing?.output()
    const geometry = this.commands.writeAndReadGeometry(data)
    if (timing) this.markOutputApplied(timing, sequence!)
    if (this.stateValue !== TerminalLifecycle.open) return this.result(geometry)
    this.updateScrollbar()
    this.renderer?.notifyWrite()
    return this.result(geometry)
  }

  frameSnapshot(): TerminalResult<Mode, RendererFrameSnapshot | undefined> {
    this.ensureActive()
    return this.result(this.execution.frameSnapshot())
  }

  captureViewport(): TerminalResult<Mode, string | undefined> {
    this.ensureActive()
    const parent = this.elementsValue?.root.parentElement
    if (!parent)
      return this.result(this.execution.kind === 'async' ? Promise.resolve(undefined) : undefined)
    return this.result(this.execution.captureViewport(parent.clientWidth, parent.clientHeight))
  }

  /** Count retained scrollback and visible rows on the active screen. */
  lineCount(): TerminalResult<Mode, number> {
    this.ensureActive()
    return this.result(this.commands.lineCount())
  }

  /** Read clamped, oldest-first active-screen rows [start, end), capped at TERMINAL_READ_LINES_MAX_ROWS.
   * trimRight defaults to true. Upstream has no inactive-screen selector. */
  readLines(
    start: number,
    end: number,
    options: ReadLinesOptions = {},
  ): TerminalResult<Mode, readonly TerminalLine[]> {
    this.ensureActive()
    return this.result(this.commands.readLines(start, end, options))
  }

  readLogicalLine(row: number): TerminalResult<Mode, TerminalLogicalLine | undefined> {
    this.ensureActive()
    return this.result(this.commands.readLogicalLine(row))
  }

  getWorkingDirectory(): TerminalResult<Mode, TerminalWorkingDirectory | undefined> {
    this.ensureActive()
    return this.result(this.commands.getWorkingDirectory())
  }

  visibleLines(): readonly string[] {
    this.ensureActive()
    const rows = this.readFrame()?.rows ?? []
    return Object.freeze(rows.map((row) => row.text.slice()))
  }

  registerLinkProvider(provider: LinkProvider<Event>): LinkProviderRegistration {
    this.ensureActive()
    const registration = this.commands.registerLinkProvider(provider)
    this.pointer.refreshLinks()
    let disposed = false
    return Object.freeze({
      dispose: () => {
        if (disposed) return
        disposed = true
        registration.dispose()
        this.pointer.refreshLinks()
      },
      token: registration.token,
    })
  }

  write(data: TerminalInputData): TerminalResult<Mode, TerminalMutationResult> {
    this.ensureOpen()
    this.writeQueue.flush()
    return this.result(this.writeParsed(data, false))
  }

  writeBatched(
    data: TerminalInputData,
    options?: TerminalBatchedWriteOptions,
  ): Promise<TerminalMutationResult> {
    this.ensureOpen()
    return this.writeQueue.write(data, options)
  }

  private writeParsed(
    data: TerminalInputData,
    owned: boolean,
  ): TerminalMutationResult | Promise<TerminalMutationResult> {
    this.pointer.invalidateLinks()
    const timing = this.observedOutputTiming()
    const sequence = timing?.output()
    const result =
      owned && this.execution.kind === 'async'
        ? this.execution.writeOwned(data as Uint8Array)
        : this.commands.write(data)
    if (timing) this.markOutputApplied(timing, sequence!)
    if (this.stateValue !== TerminalLifecycle.open) return result
    this.updateScrollbar()
    this.renderer?.notifyWrite()
    return result
  }

  writeln(data: TerminalInputData): TerminalResult<Mode, TerminalMutationResult> {
    this.ensureOpen()
    this.writeQueue.flush()
    this.pointer.invalidateLinks()
    const timing = this.observedOutputTiming()
    const sequence = timing?.output()
    const result = this.commands.writeln(data)
    if (timing) this.markOutputApplied(timing, sequence!)
    if (this.stateValue !== TerminalLifecycle.open) return this.result(result)
    this.updateScrollbar()
    this.renderer?.notifyWrite()
    return this.result(result)
  }

  private prepareProgrammaticInput(): void {
    this.ensureOpen()
    this.writeQueue.flush()
    // A queued write can dispose the terminal from an output listener.
    this.ensureOpen()
    this.input.releaseText()
    this.writeQueue.noteInput()
  }

  sendInput(data: TerminalInputData): TerminalResult<Mode, TerminalInputResult> {
    this.prepareProgrammaticInput()
    if (this.inputRouter.claimText(TerminalInputType.text, data)) return this.emptyInputResult()
    return this.result(this.commands.sendInput(data))
  }

  paste(data: TerminalInputData): TerminalResult<Mode, TerminalInputResult> {
    this.prepareProgrammaticInput()
    if (this.inputRouter.claimText(TerminalInputType.paste, data)) return this.emptyInputResult()
    return this.result(this.commands.paste(data))
  }

  key(input: TerminalKeyInput): TerminalResult<Mode, TerminalInputResult> {
    this.prepareProgrammaticInput()
    if (this.inputRouter.claiming && this.inputRouter.claim({ type: TerminalInputType.key, input }))
      return this.emptyInputResult()
    return this.result(this.commands.key(input))
  }

  sendGeneratedInput(input: TerminalGeneratedInput): TerminalResult<Mode, TerminalInputResult> {
    this.prepareProgrammaticInput()
    if (input.type === TerminalInputType.key) return this.result(this.commands.key(input.input))
    if (input.type === TerminalInputType.paste) return this.result(this.commands.paste(input.data))
    return this.result(
      this.commands.sendInput(
        input.type === TerminalInputType.composition ? input.text : input.data,
      ),
    )
  }

  focus(): void {
    this.ensureOpen()
    this.elementsValue?.textarea.focus({ preventScroll: true })
  }

  blur(): void {
    this.ensureOpen()
    this.elementsValue?.textarea.blur()
  }

  clear(): TerminalResult<Mode, TerminalMutationResult> {
    this.ensureOpen()
    // Batched output queued before the call lands before the clear.
    this.writeQueue.flush()
    this.pointer.cancelSelection()
    return this.result(this.commands.clear())
  }

  reset(): TerminalResult<Mode, TerminalMutationResult> {
    this.ensureOpen()
    this.writeQueue.flush()
    this.input.resetTransientState()
    this.pointer.cancel()
    return this.result(this.commands.reset())
  }

  refresh(startRow: number, endRow: number): TerminalResult<Mode, void> {
    this.ensureOpen()
    if (this.execution.kind === 'async')
      return this.result(this.execution.refresh(startRow, endRow))
    this.renderer?.refreshRows?.(startRow, endRow)
    return this.result(undefined)
  }

  releaseSurface(): TerminalResult<Mode, SurfaceRelease> {
    this.ensureOpen()
    if (this.execution.kind === 'async') return this.result(this.execution.releaseSurface())
    return this.result(this.execution.surface.release())
  }

  prepareSurface(): SurfaceResult<Mode> {
    this.ensureOpen()
    return this.surface.prepare() as SurfaceResult<Mode>
  }

  clearTextureAtlas(): TerminalResult<Mode, void> {
    this.ensureOpen()
    if (this.execution.kind === 'async') return this.result(this.execution.clearTextureAtlas())
    this.renderer?.clearTextureAtlas?.()
    return this.result(undefined)
  }

  search(query: string): TerminalResult<Mode, void> {
    this.ensureOpen()
    this.removeSearchMarks()
    return this.result(this.commands.search(query))
  }

  searchNext(): TerminalResult<Mode, void> {
    this.ensureOpen()
    return this.result(this.commands.searchNext())
  }

  searchPrevious(): TerminalResult<Mode, void> {
    this.ensureOpen()
    return this.result(this.commands.searchPrevious())
  }

  clearSearch(): TerminalResult<Mode, void> {
    this.ensureOpen()
    this.removeSearchMarks()
    return this.result(this.commands.clearSearch())
  }

  scrollToTop(): TerminalResult<Mode, TerminalMutationResult> {
    this.ensureOpen()
    return this.result(this.commands.scrollToTop())
  }

  scrollToBottom(): TerminalResult<Mode, TerminalMutationResult> {
    this.ensureOpen()
    return this.result(this.commands.scrollToBottom())
  }

  scrollBy(delta: number): TerminalResult<Mode, TerminalMutationResult> {
    this.ensureOpen()
    return this.result(this.commands.scrollBy(delta))
  }

  scrollByPrompt(delta: number): TerminalResult<Mode, TerminalMutationResult> {
    this.ensureOpen()
    return this.result(this.commands.scrollByPrompt(delta))
  }

  scrollToRow(row: number): TerminalResult<Mode, TerminalMutationResult> {
    this.ensureOpen()
    return this.result(this.commands.scrollToRow(row))
  }

  getSelection(
    options: TerminalSelectionFormatOptions = {},
  ): TerminalResult<Mode, string | undefined> {
    this.ensureOpen()
    return this.result(this.commands.getSelection(options))
  }

  selectionCoordinates(): TerminalResult<Mode, Readonly<SelectionCoordinates> | undefined> {
    this.ensureOpen()
    return this.result(this.commands.selectionCoordinates())
  }

  clearSelection(): TerminalResult<Mode, boolean> {
    this.ensureOpen()
    this.pointer.cancel()
    return this.result(this.commands.clearSelection())
  }

  selectAll(): TerminalResult<Mode, boolean> {
    this.ensureOpen()
    this.pointer.cancel()
    const result = this.commands.selectAll()
    return this.result(
      result instanceof Promise
        ? result.then((value) => value.selectionChanged)
        : result.selectionChanged,
    )
  }

  selectRange(start: SelectionPoint, end: SelectionPoint): TerminalResult<Mode, boolean> {
    this.ensureOpen()
    this.pointer.cancel()
    const result = this.commands.selectRange(start, end)
    return this.result(
      result instanceof Promise
        ? result.then((value) => value.selectionChanged)
        : result.selectionChanged,
    )
  }

  selectLines(startRow: number, endRow: number): TerminalResult<Mode, boolean> {
    this.ensureOpen()
    this.pointer.cancel()
    const result = this.commands.selectLines(startRow, endRow)
    return this.result(
      result instanceof Promise
        ? result.then((value) => value.selectionChanged)
        : result.selectionChanged,
    )
  }

  focusNextLink(): Promise<boolean> {
    this.ensureOpen()
    return this.pointer.focusNextLink()
  }

  setColorScheme(colorScheme: TerminalColorScheme): TerminalResult<Mode, TerminalMutationResult> {
    return this.setAppearance({ colorScheme })
  }

  setCursor(cursor: Partial<TerminalCursorSettings>): TerminalResult<Mode, TerminalMutationResult> {
    return this.setAppearance({ cursor })
  }

  setAccessibilityEnabled(enabled: boolean): boolean {
    this.ensureActive()
    return this.accessibility.setEnabled(enabled, this.elementsValue)
  }

  setAccessibleLabel(label: string): void {
    this.ensureActive()
    this.accessibility.setLabel(label)
  }

  setCursorInactiveStyle(style: InactiveCursorStyle | undefined): TerminalResult<Mode, boolean> {
    this.ensureActive()
    if (this.execution.kind === 'async') return this.result(this.execution.inactiveCursor(style))
    if (this.inactiveCursorStyle === style) return this.result(false)
    this.inactiveCursorStyle = style
    this.renderer?.setInactiveCursorStyle?.(style)
    return this.result(true)
  }

  setFont(font: Partial<TerminalFontSettings>): TerminalResult<Mode, TerminalMutationResult> {
    return this.setAppearance({ font })
  }

  setTheme(theme: TerminalTheme): TerminalResult<Mode, TerminalMutationResult> {
    return this.setAppearance({ theme })
  }

  setAppearance(options: TerminalAppearanceOptions): TerminalResult<Mode, TerminalMutationResult> {
    this.ensureOpen()
    this.writeQueue.flush()
    return this.result(this.execution.setAppearance(options))
  }

  dispose(): TerminalResult<Mode, void> {
    if (
      this.stateValue === TerminalLifecycle.disposed ||
      this.stateValue === TerminalLifecycle.disposing
    )
      return this.result(this.execution.kind === 'async' ? this.execution.dispose() : undefined)
    this.stateValue = TerminalLifecycle.disposing
    this.moving?.abort()
    this.removeSearchMarks()
    this.canvasImages.dispose()
    this.writeQueue.dispose()
    this.nextGeneration()
    this.events.discardPending()
    this.outputTimingTracker?.dispose()
    this.outputTimingTracker = undefined
    this.timedWorkerWrite = undefined
    this.inputRouter.dispose()
    this.extensions?.dispose()
    this.binding.dispose((cause) => this.events.emitError(cause, 'dispose'))
    this.cleanup.dispose((cause) => this.events.emitError(cause, 'dispose'))
    this.fittedFont = undefined
    this.lastFrame = undefined
    this.layoutCommitted = false
    this.renderer = undefined
    this.scrollbar = undefined
    this.elementsValue = undefined
    this.workerCanvasSize = undefined
    this.stateValue = TerminalLifecycle.disposed
    this.events.dispose()
    return this.result(this.execution.dispose())
  }

  attachOutputPort(port: MessagePort): Promise<void> {
    this.ensureOpen()
    if (this.execution.kind === 'sync')
      throw workerError('capability', 'attachOutputPort', { actor: 'main' })
    return this.execution.attachOutputPort(port)
  }

  fenceOutput(sequence: number): Promise<void> {
    this.ensureOpen()
    if (this.execution.kind === 'sync')
      throw workerError('capability', 'fenceOutput', { actor: 'main' })
    return this.execution.fenceOutput(sequence)
  }

  private installElements(parent: HTMLElement): TerminalElements {
    const installed = this.elementsValue
    if (installed) {
      if (installed.root.parentElement === parent) return installed
      throw new TypeError('Precreated terminal elements must be direct children of the open parent')
    }
    const options: TerminalElementsOptions = { padding: this.padding }
    const elements = createTerminalElements(parent, options)
    this.elementsValue = elements
    this.binding.add(() => elements.dispose())
    return elements
  }

  private prepareInitialFit(elements: TerminalElements): TerminalFitMeasurementResult | undefined {
    const measured = this.surface.measureInitialFit(elements)
    if (!measured || this.execution.kind !== 'sync') return undefined
    const { result } = measured
    elements.setPadding(result.padding)
    elements.canvas.style.width = `${result.grid.columns * result.font.cssCellWidth}px`
    elements.canvas.style.height = `${result.grid.rows * result.font.cssCellHeight}px`
    this.execution.commitLayout(result.font, result.padding)
    this.fittedFont = result.font
    this.layoutCommitted = true
    this.execution.commands.resize(result.grid)
    return measured
  }

  private async createRenderer(
    elements: TerminalElements,
    appearance: TerminalAppearance,
    initialFit?: TerminalFitResult,
  ): Promise<GhosttyWebGpuRenderer | undefined> {
    if (this.execution.kind === 'async') {
      if (this.rendererMode && this.rendererMode !== RendererMode.auto)
        throw new TerminalWorkerError({
          code: 'capability',
          operation: 'renderer.create',
          status: 501,
          why: 'Canvas paint modes run in the main-thread terminal.',
          fix: 'Use the main terminal entry or automatic worker rendering.',
          internal: { actor: 'worker', capability: 'canvas2d' },
        })
      if (this.presentation === 'immediate')
        throw new TerminalWorkerError({
          code: 'capability',
          operation: 'renderer.create',
          status: 501,
          why: 'Immediate presentation runs in the main-thread terminal.',
          fix: 'Use the main terminal entry or frame presentation.',
          internal: { actor: 'worker', capability: 'presentation' },
        })
      this.execution.setFrameListener((snapshot) => this.handleFrame(snapshot))
      this.fittedFont = await this.execution.open(elements, this.surface.measure(elements))
      this.layoutCommitted = true
      return undefined
    }
    const rendererFactory = this.rendererFactory
    if (!rendererFactory) throw new Error('Local terminal requires a renderer factory')
    const font =
      initialFit?.font ??
      fitTerminalFont(
        elements.canvas.ownerDocument,
        appearance.font,
        terminalPixelRatio(elements.canvas, this.fitEnvironment),
      )
    this.fittedFont = font
    this.execution.commitLayout(font, elements.padding)
    this.input.updatePreeditAppearance(font, appearance.rendererTheme)
    // One finder per terminal survives renderer restores and fallbacks.
    // The font reader loads only when ligatures are on.
    this.ligatureFinder ??= this.ligatures
      ? import('../render/shared/ligatures/finder.js').then((module) =>
          module.resolveLigatureFinder(this.ligatures, font),
        )
      : Promise.resolve(undefined)
    const ligatures = await this.ligatureFinder
    return this.execution.createRenderer(
      rendererFactory,
      this.rendererOptions(elements, appearance, font, ligatures, false),
      elements.signal,
    )
  }

  private rendererOptions(
    elements: TerminalElements,
    appearance: TerminalAppearance,
    font: TerminalFittedFont,
    ligatures: LigatureFinder | undefined,
    moving: boolean,
  ): Parameters<LocalTerminalExecution['allocateRenderer']>[1] {
    const grid = appearance.grid
    return {
      canvas: elements.canvas,
      compositorAsset: this.compositorAsset,
      columns: grid.columns,
      cursorBlink: appearance.cursor.blink,
      textBlink: this.textBlink,
      font,
      ligatures,
      onError: (cause) => {
        if (!elements.signal.aborted) this.reportError(cause, 'renderer.restore')
      },
      onCleanUpdate: () => {
        if (elements !== this.elementsValue) return
        this.noteDrawn()
        this.handleCleanUpdate()
      },
      [attachCanvasImage]: () => this.canvasImages.attach(),
      [observeDisplayedFrame]: (snapshot) => {
        if (elements === this.elementsValue) this.handleFrame(snapshot)
      },
      [startupCanvas]:
        !moving && elements.adoptCanvas
          ? {
              adopt: (canvas) => this.replaceRendererCanvas(elements, canvas),
              canAdopt: () => this.pointer.canAdoptCanvas,
              isShown: () => this.surface.shown,
            }
          : undefined,
      retainDisplayedText: true,
      needsFrameRows: () => this.pointer.needsFrame || this.events.hasTextListeners,
      onRowsChanged: (rows) => {
        if (elements !== this.elementsValue) return
        if (!this.events.hasListeners('frame') && !this.extensionDispatch.events.frame) return
        this.events.emit('frame', Object.freeze({ rows }))
      },
      replaceCanvas: elements.replaceCanvas
        ? () => {
            if (elements !== this.elementsValue) return elements.replaceCanvas!()
            return this.replaceRendererCanvas(elements)
          }
        : undefined,
      rows: grid.rows,
      rendererMode: this.rendererMode,
      presentation: this.presentation,
      theme: appearance.rendererTheme,
    }
  }

  private reconcileRendererAppearance(
    elements: TerminalElements,
    initialAppearance: TerminalAppearance,
  ): void {
    if (this.execution.kind === 'async') return
    const appearance = this.execution.appearance
    if (appearance === initialAppearance) return
    const font = fitTerminalFont(
      elements.canvas.ownerDocument,
      appearance.font,
      terminalPixelRatio(elements.canvas, this.fitEnvironment),
    )
    this.fittedFont = font
    this.execution.commitLayout(font, elements.padding)
    this.input.updatePreeditAppearance(font, appearance.rendererTheme)
    this.renderer?.setCursorBlinkEnabled(appearance.cursor.blink)
    this.renderer?.setFont(font)
    this.renderer?.setTheme(appearance.rendererTheme)
    this.renderer?.resize({
      columns: appearance.grid.columns,
      rows: appearance.grid.rows,
    })
  }

  private observedOutputTiming(): OutputTimingTracker | undefined {
    const tracker = this.outputTimingTracker
    if (!tracker || !this.events.hasListeners('outputTiming')) return undefined
    return tracker
  }

  private markOutputApplied(timing: OutputTimingTracker, sequence: number): void {
    if (this.execution.kind === 'sync') {
      timing.applied(sequence)
      return
    }
    // The worker can submit the frame holding a write before it replies to that write.
    this.timedWorkerWrite = { sequence, control: this.execution.requestedControl }
  }

  private noteDrawn(): void {
    const timing = this.observedOutputTiming()
    if (!timing) return
    const write = this.timedWorkerWrite
    if (
      write &&
      this.execution.kind === 'async' &&
      this.execution.submittedControl >= write.control
    )
      timing.applied(write.sequence)
    timing.drawn()
  }

  private createOutputTimingTracker(): OutputTimingTracker {
    return new OutputTimingTracker({
      clock: browserOutputTimingClock(),
      limits: this.outputTimingLimits,
      visible: () => this.surface.visible,
      renderHeld: () => this.execution.renderHeld,
      measuresPresentation: this.execution.kind === 'sync',
      pendingFrame: () => this.execution.kind === 'sync' && this.renderer?.hasPendingFrame === true,
      describe: () => {
        const diagnostics = this.diagnostics
        return {
          desynchronized: diagnostics.desynchronized,
          presentation: this.presentation ?? 'frame',
          rendererBackend: diagnostics.rendererBackend,
        }
      },
      emit: (timing) => this.events.emit('outputTiming', timing),
    })
  }

  private installRenderer(renderer: GhosttyWebGpuRenderer): void {
    this.renderer = renderer
    renderer.setInactiveCursorStyle?.(this.inactiveCursorStyle)
    this.cleanup.add(() => renderer.dispose())
  }

  private subscribeToSession(): void {
    this.trackSubscription(
      this.commands.on('appearance', ({ appearance }) => this.handleAppearance(appearance)),
    )
    this.trackSubscription(this.commands.on('bell', () => this.events.emit('bell', undefined)))
    this.trackSubscription(
      this.commands.on('data', ({ bytes, origin }) => {
        if (origin === 'input') {
          this.writeQueue.noteInput()
          this.observedOutputTiming()?.input()
        }
        this.events.emit('data', Object.freeze({ bytes: Uint8Array.from(bytes), origin }))
      }),
    )
    this.trackSubscription(
      this.commands.on('error', (error) => {
        this.events.emit('error', error)
        // The opening catch owns cleanup so its rejection retains the actor failure.
        if (
          this.stateValue === TerminalLifecycle.open &&
          this.execution.kind === 'async' &&
          this.execution.failed
        ) {
          void this.execution.dispose().catch(() => {})
          void Promise.resolve(this.dispose()).catch(() => {})
        }
      }),
    )
    this.trackSubscription(this.commands.on('renderRequest', () => this.handleRenderRequest()))
    this.trackSubscription(this.commands.on('resize', ({ grid }) => this.handleResize(grid)))
    this.trackSubscription(this.commands.on('search', (event) => this.handleSearch(event)))
    this.trackSubscription(this.commands.on('scroll', (scroll) => this.handleScroll(scroll)))
    this.trackSubscription(
      this.commands.on('selection', (selection) => this.handleSelection(selection)),
    )
    this.trackSubscription(
      this.commands.on('title', ({ title }) => this.events.emit('title', title)),
    )
  }

  private trackSubscription(subscription: TerminalSessionSubscription): void {
    this.cleanup.add(subscriptionCleanup(subscription))
  }

  private installScrollbar(elements: TerminalElements, initialWidth?: number): void {
    const options = this.scrollbarOptions
    // These capture listeners also focus input on surface presses, so they stay without a scrollbar.
    if (options === false) return this.pointer.listen(elements)
    const scrollbar = createTerminalScrollbar({
      actions: this.execution.scroll,
      clock: options?.clock,
      fadeDelayMs: options?.fadeDelayMs,
      minThumbSize: options?.minThumbSize,
      onError: (cause, operation) => this.reportError(cause, `scrollbar.${operation}`),
      root: elements.root,
      signal: elements.signal,
      snapshot: this.execution.scrollbar,
      width: initialWidth ?? this.scrollbarWidthValue,
    })
    this.scrollbar = scrollbar
    this.binding.add(() => scrollbar.dispose())
    this.pointer.listen(elements)
  }

  private wakeStartupHandoff(): void {
    const renderer = this.renderer
    if (renderer && wakeStartupHandoff in renderer) {
      ;(renderer as { [wakeStartupHandoff](): void })[wakeStartupHandoff]()
    }
  }

  private resolveStartupBackend(): Promise<'canvas2d' | 'dom' | 'webgl2' | 'webgpu' | undefined> {
    const renderer = this.renderer
    if (renderer && startupBackend in renderer) {
      return (
        renderer as {
          [startupBackend](): Promise<'canvas2d' | 'dom' | 'webgl2' | 'webgpu' | undefined>
        }
      )[startupBackend]()
    }
    return Promise.resolve(this.diagnostics.rendererBackend)
  }

  private applyFit(result: TerminalFitResult): void {
    if (this.execution.kind === 'async') return
    if (this.stateValue !== TerminalLifecycle.open && this.stateValue !== TerminalLifecycle.opening)
      return
    const paddingChanged = this.elementsValue?.setPadding(result.padding) === true
    const scrollbarWidthChanged = this.scrollbar?.setWidth(result.scrollbarWidth) === true
    const insetsChanged = paddingChanged || scrollbarWidthChanged
    if (
      this.surface.controlled &&
      !insetsChanged &&
      this.layoutCommitted &&
      this.fittedFont &&
      fittedFontEquals(this.fittedFont, result.font)
    )
      return
    this.execution.commitLayout(result.font, result.padding)
    this.renderer?.setFont(result.font)
    this.fittedFont = result.font
    this.layoutCommitted = true
    if (insetsChanged) this.pointer.invalidateLinks()
    this.surface.commitGrid(result, insetsChanged)
    if (this.stateValue !== TerminalLifecycle.open) return
    this.replayLastFrame()
    this.updateScrollbar()
  }

  private commitFixedFont(font: TerminalFittedFont, initial?: Partial<TerminalGrid>): void {
    if (this.execution.kind === 'async') return
    if (this.stateValue !== TerminalLifecycle.open && this.stateValue !== TerminalLifecycle.opening)
      return
    this.execution.commitLayout(font, this.elementsValue!.padding)
    this.renderer?.setFont(font)
    this.fittedFont = font
    this.layoutCommitted = true
    this.writeQueue.flush()
    this.execution.syncFixedCellSize((cause) => this.reportError(cause, 'appearance.font'), initial)
    if (this.stateValue !== TerminalLifecycle.open) return
    this.replayLastFrame()
    this.updateScrollbar()
  }

  private remeasureFixedFont(settings: TerminalFontSettings): void {
    if (fittedFontSettingsEqual(this.fittedFont, settings)) return
    this.measureFixedFont(settings)
  }

  private measureFixedFont(settings: TerminalFontSettings): void {
    const canvas = this.elementsValue?.canvas
    if (!canvas) return
    const font = fitTerminalFont(
      canvas.ownerDocument,
      settings,
      terminalPixelRatio(canvas, this.fitEnvironment),
    )
    this.commitFixedFont(font)
  }

  private handleAppearance(appearance: TerminalAppearance): void {
    const root = this.elementsValue?.root
    if (root) applyRootBackground(root, appearance)
    if (this.execution.kind === 'async') {
      this.events.emit('appearance', appearance)
      return
    }
    const renderer = this.renderer
    if (this.autoFit) this.surface.fit?.setFont(appearance.font)
    if (!this.autoFit) {
      this.runUiOperation('appearance.font', () => this.remeasureFixedFont(appearance.font))
    }
    renderer?.setCursorBlinkEnabled(appearance.cursor.blink)
    renderer?.setTheme(appearance.rendererTheme)
    this.events.emit('appearance', appearance)
  }

  private handleResize(grid: TerminalGrid): void {
    if (this.accessibility.enabled) this.accessibility.noteResize(this.execution.revision)
    this.pointer.invalidateLinks()
    this.renderer?.resize({ columns: grid.columns, rows: grid.rows })
    this.updateScrollbar()
    this.events.emit('resize', { cols: grid.columns, rows: grid.rows })
  }

  private handleScroll(scroll: GhosttyWebGpuTerminalEventMap['scroll']): void {
    this.accessibility.noteScroll(scroll.scrollbar)
    this.pointer.invalidateLinks()
    this.renderer?.notifyScroll()
    this.updateScrollbar(scroll.scrollbar)
    this.events.emit('scroll', scroll)
  }

  private handleSearch(event: TerminalSearchEvent): void {
    if (event.phase === SearchPhase.idle || event.phase === SearchPhase.error || event.phase === SearchPhase.limited) this.removeSearchMarks()
    else {
      this.searchOverlay ??= new SearchOverlay(event)
      this.searchOverlay.result = event
      this.paintSearch()
    }
    this.events.emit('search', event)
  }

  private removeSearchMarks(): void {
    this.searchOverlay?.dispose()
    this.searchOverlay = undefined
  }

  private paintSearch(): void {
    this.searchOverlay?.paint(this.element, this.execution.submittedFrame, this.lastFrame, this.searchMapper)
  }

  private handleSelection(selection: GhosttyWebGpuTerminalEventMap['selection']): void {
    this.renderer?.notifySelectionChange()
    this.events.emit('selection', selection)
  }

  private handleFocused(focused: boolean): void {
    this.renderer?.setFocused(focused)
    if (focused) {
      this.input.positionAtLastFrame('focus.caret')
      return
    }
    this.pointer.cancel()
  }

  private handleRenderRequest(): void {
    this.pointer.invalidateLinks()
    this.renderer?.schedule()
  }

  private readFrame(): RendererTextFrameSnapshot | undefined {
    return this.execution.textFrame()
  }

  private replayLastFrame(): void {
    const snapshot = this.lastFrame
    if (!snapshot) return
    this.updateFrameUi(snapshot)
  }

  private replaceRendererCanvas(
    elements: TerminalElements,
    replacement?: HTMLCanvasElement,
  ): HTMLCanvasElement {
    const canvas = this.pointer.replaceCanvas(elements, replacement)
    this.replayLastFrame()
    return canvas
  }

  private handleCleanUpdate(): void {
    if (this.execution.kind !== 'sync') return
    this.execution.confirmCleanUpdate()
    if (this.searchOverlay) this.paintSearch()
    if (!this.pointer.needsFrame) return
    const snapshot = this.readFrame()
    if (snapshot) this.pointer.updateLinkFrame(snapshot)
  }

  private handleFrame(snapshot: RendererTextFrameSnapshot): void {
    if (this.stateValue !== TerminalLifecycle.open && this.stateValue !== TerminalLifecycle.opening)
      return
    if (!snapshot.renderHeld) this.noteDrawn()
    this.updateFrameUi(this.execution.kind === 'sync' ? this.execution.submit(snapshot) : snapshot)
    this.events.publishText(this.execution.submittedFrame)
    this.accessibility.schedule()
    if (
      this.execution.kind === 'async' &&
      (this.events.hasListeners('frame') || this.extensionDispatch.events.frame)
    )
      this.events.emit('frame', {
        rows: this.execution.submittedFrame?.rowPatches.map((row) => row.y) ?? [],
      })
  }

  private updateFrameUi(snapshot: RendererTextFrameSnapshot): void {
    this.lastFrame = snapshot
    if (this.searchOverlay) this.paintSearch()
    const summary = this.execution.submittedFrame
    const canvas = this.elementsValue?.canvas
    if (summary && canvas && this.execution.kind === 'async') {
      const width = summary.grid.columns * summary.font.cssCellWidth
      const height = summary.grid.rows * summary.font.cssCellHeight
      const previous = this.workerCanvasSize
      const widthChanged = previous?.canvas !== canvas || previous?.width !== width
      const heightChanged = previous?.canvas !== canvas || previous?.height !== height
      if (widthChanged) canvas.style.width = `${width}px`
      if (heightChanged) canvas.style.height = `${height}px`
      if (widthChanged || heightChanged) this.workerCanvasSize = { canvas, width, height }
    }
    const scrollbar = summary?.scrollbar ?? this.execution.scrollbar
    if (summary) this.input.updatePreeditAppearance(summary.font, summary.theme)
    this.runUiOperation('frame.caret', () => this.input.positionTextarea(snapshot))
    this.runUiOperation('frame.links', () => this.pointer.acceptFrame(snapshot))
    this.runUiOperation('frame.scrollbar', () => this.scrollbar?.update(scrollbar))
  }

  private updateScrollbar(snapshot?: Readonly<TerminalScrollbar>): void {
    const scrollbar = this.scrollbar
    if (!scrollbar || this.stateValue === TerminalLifecycle.disposed) return
    scrollbar.update(
      this.execution.submittedFrame?.scrollbar ?? snapshot ?? this.execution.scrollbar,
    )
  }

  private runUiOperation(operation: string, action: () => unknown): void {
    try {
      action()
    } catch (cause) {
      this.reportError(cause, operation)
    }
  }

  private reportError(cause: unknown, operation: string): void {
    this.events.reportError(cause, operation)
  }

  private nextGeneration(): number {
    this.generation += 1
    return this.generation
  }

  private isOpening(generation: number): boolean {
    return this.stateValue === TerminalLifecycle.opening && this.generation === generation
  }

  private ensureCreated(): void {
    if (this.stateValue === TerminalLifecycle.created) return
    throw new Error(`Terminal cannot open while lifecycle is ${this.stateValue}`)
  }

  private ensureActive(): void {
    if (
      this.stateValue !== TerminalLifecycle.disposed &&
      this.stateValue !== TerminalLifecycle.disposing
    )
      return
    throw new Error('Terminal has been disposed')
  }

  protected ensureOpen(): void {
    if (this.stateValue === TerminalLifecycle.open) return
    throw new Error(`Terminal is not open; lifecycle is ${this.stateValue}`)
  }
}
