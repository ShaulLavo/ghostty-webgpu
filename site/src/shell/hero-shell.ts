import {
  DomTerminalRenderer,
  GhosttyRuntime,
  Terminal,
  type GhosttyWebGpuTerminalOptions,
} from '../../../dist/index.js'
import type { GuestLauncher, HostCommandContext, Runtime } from 'waffle'
import type { ProgramPackage } from 'waffle/programs'
import type { BrowserSession } from 'bash-web/session'
import type { SceneTheme } from '../scene/theme'
import {
  buildHomeFiles,
  buildPlasmaFrame,
  buildShellThemes,
  buildWelcomeBanner,
  RENDERER_MODES,
  type ShellRendererChoice,
  type ShellThemePreset,
} from './scripts'

const SHELL_FONT = '"Paper Mono", ui-monospace, Menlo, Consolas, monospace'
const HOME = '/home/user'
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const
const encoder = new TextEncoder()

interface ManifestProgram {
  readonly path: string
  readonly aliases?: readonly string[]
  readonly argv0?: string
  readonly file: string
}

interface ManifestPackage {
  readonly name: string
  readonly programs: readonly ManifestProgram[]
}

interface ShellElements {
  readonly host: HTMLElement
  readonly statusBadge: HTMLElement | null
  readonly backendBadge: HTMLElement | null
  readonly themeBadge: HTMLElement | null
  readonly windowEl: HTMLElement | null
}

export interface HeroShellHandle {
  runCommand(command: string): void
  dispose(): void
}

function buildTerminalOptions(
  runtime: GhosttyRuntime,
  mode: ShellRendererChoice,
  preset: ShellThemePreset,
): GhosttyWebGpuTerminalOptions {
  const base: GhosttyWebGpuTerminalOptions = {
    accessibility: {},
    accessibleLabel: 'Interactive Ghostty hero shell',
    appearance: {
      cursor: { blink: true, style: 'block' },
      font: { family: SHELL_FONT, lineHeight: 1.35, size: 13.5, weight: 400 },
      scrollbackLimit: 2000,
      theme: preset.theme,
    },
    padding: { top: 12, right: 14, bottom: 12, left: 14 },
    runtime: { kind: 'borrowed', runtime },
  }
  if (mode === 'dom') return { ...base, rendererFactory: DomTerminalRenderer.create }
  if (mode === 'canvas2d') return { ...base, rendererMode: 'canvas2d-fill-text' }
  return { ...base, rendererMode: mode }
}

function programLauncher(workerUrl: URL): GuestLauncher {
  return (context, service) =>
    service.launchWorker(context, {
      workerUrl: workerUrl.href,
      request: {
        module: context.module,
        args: context.request.argv,
        env: context.request.env,
        interruptible: context.interruptible,
      },
    })
}

async function loadBasePackages(baseUrl: string): Promise<ProgramPackage[]> {
  const response = await fetch(new URL('programs/base-manifest.json', baseUrl))
  if (!response.ok) throw new Error(`Base manifest fetch failed (${response.status})`)
  const manifest = (await response.json()) as ManifestPackage[]
  return manifest.map((pkg) => ({
    name: pkg.name,
    programs: pkg.programs.map((program) => ({
      path: program.path,
      ...(program.aliases ? { aliases: program.aliases } : {}),
      ...(program.argv0 ? { argv0: program.argv0 } : {}),
      wasm: new URL(`programs/base/${program.file}`, baseUrl),
    })),
  }))
}

async function registerHostCommand(
  runtime: Runtime,
  path: string,
  handler: (context: HostCommandContext) => Promise<number>,
): Promise<() => void> {
  await runtime.filesystem.writeFile(path, '# ghostty-webgpu host command\n')
  return runtime.registerProgram(path, { command: { load: async () => handler } })
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function mountHeroShell(
  elements: ShellElements,
  sceneTheme: SceneTheme,
  version: string,
  reducedMotion: boolean,
): Promise<HeroShellHandle> {
  const themes = buildShellThemes(sceneTheme)
  const themeNames = themes.map((entry) => entry.name)
  let currentTheme = themes[0]!
  let terminal: Terminal | undefined
  let session: BrowserSession | undefined
  let waffleRuntime: Runtime | undefined
  let disposed = false
  let ready = false
  const earlyInput: Uint8Array[] = []
  const earlyCommands: string[] = []
  const cleanups: (() => void | Promise<void>)[] = []

  const ghosttyRuntime = await GhosttyRuntime.create({
    bridge: new URL('bridge.wasm', document.baseURI),
    wasm: new URL('ghostty-vt.wasm', document.baseURI),
  })

  const backendName = () => terminal?.diagnostics.rendererBackend ?? 'auto'
  const setStatus = (text: string) => {
    if (elements.statusBadge) elements.statusBadge.textContent = text
    elements.host.dataset['shellState'] = text
  }
  const syncBadges = () => {
    if (elements.backendBadge) elements.backendBadge.textContent = backendName()
    if (elements.themeBadge) elements.themeBadge.textContent = currentTheme.name
    if (elements.windowEl)
      elements.windowEl.style.setProperty('--shell-bg', currentTheme.backgroundHex)
  }

  const wireTerminal = (instance: Terminal) => {
    instance.onData(({ bytes }) => {
      if (session && ready) {
        session.input(bytes)
        return
      }
      earlyInput.push(bytes.slice())
    })
    instance.onResize(({ cols, rows }) => {
      session?.resize(cols, rows)
    })
    instance.onFrame(() => {
      const actual = backendName()
      if (elements.backendBadge && elements.backendBadge.textContent !== actual) {
        elements.backendBadge.textContent = actual
      }
      session?.markRendered()
    })
  }

  const switchRenderer = async (choice: ShellRendererChoice): Promise<string> => {
    const previous = terminal
    const next = await Terminal.create(buildTerminalOptions(ghosttyRuntime, choice, currentTheme))
    if (disposed) {
      next.dispose()
      return 'disposed'
    }
    previous?.dispose()
    elements.host.replaceChildren()
    await next.open(elements.host)
    terminal = next
    wireTerminal(next)
    syncBadges()
    const { columns, rows } = next.appearance.grid
    session?.resize(columns, rows)
    next.focus()
    return backendName()
  }

  const registerGhosttyCommands = async (runtime: Runtime) => {
    await runtime.filesystem.mkdirp('/usr/local/bin')

    cleanups.push(
      await registerHostCommand(runtime, '/usr/local/bin/renderer', async (ctx) => {
        const arg = ctx.request.argv[1] as ShellRendererChoice | undefined
        if (!arg) {
          await ctx.stdout.write(
            encoder.encode(
              `Active renderer: ${backendName()} (modes: ${RENDERER_MODES.join(', ')})\n`,
            ),
          )
          return 0
        }
        if (!RENDERER_MODES.includes(arg)) {
          await ctx.stderr.write(
            encoder.encode(
              `renderer: unknown mode '${arg}'. Choose: ${RENDERER_MODES.join(', ')}\n`,
            ),
          )
          return 1
        }
        const actual = await switchRenderer(arg)
        const fallbackNote =
          arg !== 'auto' && actual !== arg ? ` (requested ${arg}, fell back to ${actual})` : ''
        await ctx.stdout.write(encoder.encode(`Renderer active: ${actual}${fallbackNote}\n`))
        return 0
      }),
    )

    cleanups.push(
      await registerHostCommand(runtime, '/usr/local/bin/theme', async (ctx) => {
        const arg = ctx.request.argv[1]
        if (!arg) {
          const list = themes
            .map((preset) => {
              const mark = preset.name === currentTheme.name ? '*' : ' '
              return `  ${mark} ${preset.name.padEnd(11, ' ')} ${preset.label}`
            })
            .join('\n')
          await ctx.stdout.write(encoder.encode(`${list}\nUsage: theme <name>\n`))
          return 0
        }
        const found = themes.find((preset) => preset.name === arg)
        if (!found) {
          await ctx.stderr.write(
            encoder.encode(`theme: unknown preset '${arg}'. Available: ${themeNames.join(', ')}\n`),
          )
          return 1
        }
        currentTheme = found
        terminal?.setTheme(found.theme)
        syncBadges()
        await ctx.stdout.write(encoder.encode(`Theme switched: ${found.name} (${found.label})\n`))
        return 0
      }),
    )

    cleanups.push(
      await registerHostCommand(runtime, '/usr/local/bin/ghostty-anim', async (ctx) => {
        await ctx.stdout.write(encoder.encode('\x1b[?1049h\x1b[?25l'))
        try {
          if (reducedMotion) {
            const grid = terminal?.appearance.grid ?? { columns: 80, rows: 20 }
            await ctx.stdout.write(
              encoder.encode(buildPlasmaFrame(grid.columns, grid.rows, 0.8, 0, backendName())),
            )
            await waitAbortable(60000, ctx.abort)
            return 0
          }
          const started = performance.now()
          let fpsMark = started
          let frames = 0
          let fps = 60
          while (!ctx.abort.aborted && !disposed) {
            const now = performance.now()
            frames += 1
            if (now - fpsMark >= 500) {
              fps = (frames * 1000) / (now - fpsMark)
              frames = 0
              fpsMark = now
            }
            const grid = terminal?.appearance.grid ?? { columns: 80, rows: 20 }
            const frame = buildPlasmaFrame(
              grid.columns,
              grid.rows,
              (now - started) / 1000,
              fps,
              backendName(),
            )
            await ctx.stdout.write(encoder.encode(frame))
            await waitAbortable(16, ctx.abort)
          }
        } finally {
          await ctx.stdout.write(encoder.encode('\x1b[?25h\x1b[?1049l')).catch(() => {})
        }
        return 0
      }),
    )

    cleanups.push(
      await registerHostCommand(runtime, '/usr/local/bin/ghostty-stress', async (ctx) => {
        const active = terminal
        const started = performance.now()
        const durationMs = 1600
        let totalBytes = 0
        let totalLines = 0
        let frames = 0
        const frameSub = active?.onFrame(() => {
          frames += 1
        })
        await ctx.stdout.write(
          encoder.encode(
            `\x1b[1;33m▸ Streaming colored ANSI on ${backendName()} (1.6 s)...\x1b[0m\n`,
          ),
        )
        try {
          while (!ctx.abort.aborted && !disposed && performance.now() - started < durationMs) {
            let chunk = ''
            for (let i = 0; i < 40; i += 1) {
              const idx = totalLines + i
              const r = (idx * 17) % 256
              const g = (idx * 31 + 80) % 256
              const b = (idx * 47 + 140) % 256
              chunk += `\x1b[38;2;${r};${g};${b}m[${String(idx).padStart(5, '0')}]\x1b[0m damage=1row backend=${backendName()} payload=0x${((idx * 2654435761) >>> 0).toString(16)}\n`
            }
            const encoded = encoder.encode(chunk)
            totalBytes += encoded.byteLength
            totalLines += 40
            await ctx.stdout.write(encoded)
            await waitAbortable(16, ctx.abort)
          }
        } finally {
          frameSub?.dispose()
        }
        if (ctx.abort.aborted) return 130
        const elapsedSec = Math.max(0.001, (performance.now() - started) / 1000)
        const mbps = totalBytes / (1024 * 1024) / elapsedSec
        const lps = Math.round(totalLines / elapsedSec)
        const avgFrame = frames > 0 ? ((elapsedSec * 1000) / frames).toFixed(1) : 'n/a'
        await ctx.stdout.write(
          encoder.encode(
            `\n\x1b[32m✓ Done:\x1b[0m ${mbps.toFixed(2)} MiB/s · ${lps.toLocaleString('en-US')} lines/s · ${frames} frames (${avgFrame} ms/frame) on \x1b[36m${backendName()}\x1b[0m\n`,
          ),
        )
        return 0
      }),
    )
  }

  // Phase 1 (<100ms): mount Ghostty and render the ANSI banner immediately.
  await document.fonts.load(`400 13.5px ${SHELL_FONT}`).catch(() => undefined)
  const initial = await Terminal.create(buildTerminalOptions(ghosttyRuntime, 'auto', currentTheme))
  const placeholder = elements.host.querySelector('.shell-placeholder')
  await initial.open(elements.host)
  placeholder?.remove()
  terminal = initial
  wireTerminal(initial)
  syncBadges()

  const cols = initial.appearance.grid.columns || 80
  initial.write(buildWelcomeBanner(backendName(), currentTheme.name, version, cols))

  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
    setStatus('isolation required')
    initial.write(
      '\x1b[33mLive bash-web + Waffle shell requires cross-origin isolation (COOP/COEP headers).\x1b[0m\r\n',
    )
    return {
      runCommand() {},
      dispose() {
        disposed = true
        terminal?.dispose()
        ghosttyRuntime.dispose()
      },
    }
  }

  // Show an honest inline loading indicator while bash-web + Waffle boot after first paint.
  setStatus('loading bash-web...')
  let spinFrame = 0
  const drawSpinner = () => {
    if (ready || disposed) return
    const glyph = SPINNER[spinFrame++ % SPINNER.length]!
    terminal?.write(`\r\x1b[2K\x1b[2m${glyph} starting bash-web + Waffle WASI...\x1b[0m`)
  }
  drawSpinner()
  const spinTimer = window.setInterval(drawSpinner, 90)

  const submitToSession = (command: string) => {
    if (!session || disposed) return
    if (session.running) session.interrupt()
    void session.submit(command).catch(() => {})
    terminal?.focus()
  }

  // Phase 2: lazily load and boot real bash-web + Waffle + @waffle-os/base after first paint.
  const bootShell = async () => {
    try {
      const baseUrl = document.baseURI
      const [{ createRuntime }, { installPrograms }, { installShellCommands }, { BrowserSession }] =
        await Promise.all([
          import('waffle'),
          import('waffle/programs'),
          import('bash-web'),
          import('bash-web/session'),
        ])
      if (disposed) return

      const runtime = createRuntime({
        filesystem: { mode: 'memory', workerURL: new URL('fs-worker.js', baseUrl) },
      })
      waffleRuntime = runtime

      const [basePackages] = await Promise.all([
        loadBasePackages(baseUrl),
        runtime.filesystem.mkdirp(HOME),
        runtime.filesystem.mkdirp('/tmp'),
      ])
      if (disposed) return

      const baseInstall = await installPrograms(runtime, basePackages, {
        launcher: programLauncher(new URL('preview1-worker.js', baseUrl)),
      })
      cleanups.push(() => baseInstall.dispose())

      const shellInstall = await installShellCommands(runtime, {
        wasmUrl: new URL('programs/shell-engine.wasm', baseUrl),
        workerUrl: new URL('shell-worker.js', baseUrl),
      })
      cleanups.push(() => shellInstall.dispose())

      await registerGhosttyCommands(runtime)

      const files = buildHomeFiles(version)
      await Promise.all(
        Object.entries(files).map(([name, content]) =>
          runtime.filesystem.writeFile(`${HOME}/${name}`, content),
        ),
      )

      const grid = terminal?.appearance.grid ?? { columns: 80, rows: 20 }
      const created = await BrowserSession.create({
        runtime,
        cwd: HOME,
        env: {
          HOME,
          USER: 'user',
          PATH: ['/usr/local/bin'].concat(baseInstall.path).join(':'),
          TERM: 'xterm-256color',
          COLORTERM: 'truecolor',
          TMPDIR: '/tmp',
          PS1: '/home/user $ ',
        },
        prompt: {
          variables: [],
          render(context) {
            const mark = context.status === 0 ? '\x1b[1;33m$\x1b[0m' : '\x1b[1;31m$\x1b[0m'
            return `\x1b[36m${context.cwd}\x1b[0m ${mark} `
          },
        },
        cols: grid.columns,
        rows: grid.rows,
        wasmUrl: new URL('programs/shell-engine.wasm', baseUrl),
        workerUrl: new URL('shell-worker.js', baseUrl),
        onOutput: (bytes) => {
          if (!ready) {
            clearInterval(spinTimer)
            terminal?.write('\r\x1b[2K')
            ready = true
          }
          terminal?.write(bytes)
        },
        onState: (state) => {
          if (state === 'ready') setStatus('bash-web ready')
          else if (state === 'running') setStatus('running')
          else if (state === 'failed') setStatus('shell error')
        },
      })
      if (disposed) {
        await created.dispose()
        return
      }
      session = created
      clearInterval(spinTimer)
      if (!ready) {
        terminal?.write('\r\x1b[2K')
        ready = true
      }
      setStatus('bash-web ready')

      // Flush any keystrokes or chip clicks queued while bash-web + Waffle booted.
      for (const chunk of earlyInput.splice(0)) created.input(chunk)
      for (const command of earlyCommands.splice(0)) submitToSession(command)
    } catch (error) {
      clearInterval(spinTimer)
      if (disposed) return
      setStatus('boot failed')
      const message = error instanceof Error ? error.message : String(error)
      terminal?.write(`\r\x1b[2K\x1b[31mFailed to start bash-web + Waffle: ${message}\x1b[0m\r\n`)
    }
  }

  requestAnimationFrame(() => {
    if (!disposed) void bootShell()
  })

  return {
    runCommand(command: string) {
      if (disposed) return
      if (!session || !ready) {
        earlyCommands.push(command)
        terminal?.focus()
        return
      }
      submitToSession(command)
    },
    dispose() {
      disposed = true
      clearInterval(spinTimer)
      const currentSession = session
      const currentRuntime = waffleRuntime
      session = undefined
      waffleRuntime = undefined
      void (async () => {
        await currentSession?.dispose().catch(() => {})
        for (const cleanup of cleanups.splice(0).reverse()) {
          await Promise.resolve(cleanup()).catch(() => {})
        }
        await currentRuntime?.dispose().catch(() => {})
      })()
      terminal?.dispose()
      ghosttyRuntime.dispose()
    },
  }
}
