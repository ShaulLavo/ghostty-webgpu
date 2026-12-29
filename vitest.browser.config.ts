import { defineBrowserCommand, playwright } from '@vitest/browser-playwright'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { defineConfig, type ViteUserConfig } from 'vitest/config'
import { browserFileRoots, counterpartWasmServing } from './scripts/browser/browser-file-roots.ts'
import { fontLoadingFixture } from './scripts/browser/font-loading-fixture.ts'
import { startupFixture } from './scripts/startup-fixture.ts'
import { browserHangCaps } from './src/tests/hang-caps.ts'
import { workerChunkFixture } from './scripts/browser/worker-chunk-fixture.ts'
import { swiftShaderArgs, swiftShaderEnv } from './scripts/browser/swiftshader-launch.mjs'
import { BrowserName, NodePlatform } from './scripts/platform.ts'
import { packageAliases } from './site/scripts/package-aliases.ts'

// Vitest's browser worker plugin only injects __vitest_browser_runner__ for static ?worker_file URLs.
function dynamicUrlWorkerRunner(): Plugin {
  const workerModule =
    /(?:\/(?:src|dist)\/worker\/(?:entry|runtime)\.[jt]s|\.worker\.[jt]s)(?:\?|$)/
  return {
    name: 'ghostty-vitest-dynamic-url-worker',
    transform(code, id) {
      if (!workerModule.test(id) || code.includes('__vitest_browser_runner__')) return
      return `globalThis.__vitest_browser_runner__ ??= { wrapDynamicImport: (load) => load() };\n${code}`
    },
  }
}

const hardware = process.env.GHOSTTY_BROWSER_HARDWARE === '1'
const engine = process.env.GHOSTTY_BROWSER_ENGINE ?? BrowserName.chromium
if (
  engine !== BrowserName.chromium &&
  engine !== BrowserName.firefox &&
  engine !== BrowserName.webkit
)
  throw new Error(`Unsupported GHOSTTY_BROWSER_ENGINE: ${engine}`)

const browserEngine = engine

const insertText = defineBrowserCommand(async ({ page }, text: string) => {
  await page.keyboard.insertText(text)
})

const setModifiedPointer = defineBrowserCommand(
  async ({ page }, phase: 'down' | 'up', modifier: 'Control' | 'Meta') => {
    if (phase === 'down') {
      await page.keyboard.down(modifier)
      await page.mouse.down()
      return
    }
    try {
      await page.mouse.up()
    } finally {
      await page.keyboard.up(modifier)
    }
  },
)

const launchArgs = engine === BrowserName.chromium ? ['--enable-unsafe-webgpu'] : []
// Headed Retina Chromium otherwise reports native pixels to ResizeObserver at emulated DPR 1.
if (engine === BrowserName.chromium && hardware && process.platform === NodePlatform.darwin)
  launchArgs.push('--force-device-scale-factor=1')

const swiftShader =
  engine === BrowserName.chromium && process.platform === NodePlatform.linux && !hardware
if (swiftShader) launchArgs.push(...swiftShaderArgs)
// Full headless Chromium finds no adapter with ANGLE on Vulkan; the headless shell does.
const chromiumChannel = swiftShader ? undefined : BrowserName.chromium
if (
  engine === BrowserName.chromium &&
  hardware &&
  process.platform === NodePlatform.linux &&
  process.env.WAYLAND_DISPLAY
)
  launchArgs.push('--ozone-platform=wayland')

export function createBrowserTestConfig() {
  const rawCacheDir = process.env.GHOSTTY_BROWSER_CACHE_DIR
  const cacheDir = rawCacheDir === '' ? undefined : rawCacheDir
  const rawApiPort = process.env.GHOSTTY_BROWSER_API_PORT
  const apiPort = rawApiPort && /^\d+$/.test(rawApiPort) ? Number(rawApiPort) : undefined
  const fsAllow = browserFileRoots(fileURLToPath(new URL('.', import.meta.url))).concat(
    cacheDir ? [cacheDir] : [],
  )
  return {
    cacheDir,
    resolve: { alias: packageAliases },
    // Keep lazy dependency optimization from reloading an active browser test.
    optimizeDeps: {
      include: ['@discoveryjs/json-ext', '@shaulavo/hotkeys', '@xterm/xterm', '@xterm/addon-webgl'],
    },
    plugins: [
      counterpartWasmServing(),
      fontLoadingFixture(),
      workerChunkFixture(),
      startupFixture(),
      dynamicUrlWorkerRunner(),
    ],
    server: {
      fs: { allow: fsAllow },
    },
    test: {
      api: apiPort ? { port: apiPort } : undefined,
      browser: {
        enabled: true,
        headless: !hardware,
        // The preview UI scales the iframe and changes screenshot dimensions.
        ui: false,
        instances: [{ browser: browserEngine }],
        provider: playwright({
          contextOptions:
            engine === BrowserName.chromium
              ? { permissions: ['clipboard-read', 'clipboard-write'] }
              : {},
          launchOptions:
            engine === BrowserName.chromium
              ? {
                  args: launchArgs,
                  channel: chromiumChannel,
                  env: swiftShader ? swiftShaderEnv() : undefined,
                }
              : {},
        }),
        screenshotFailures: false,
        commands: { insertText, setModifiedPointer },
      },
      expect: { poll: { timeout: browserHangCaps.wait } },
      testTimeout: browserHangCaps.test,
      // Gives `vi.waitFor` and `vi.waitUntil` the same hang cap as `expect.poll`.
      setupFiles: ['src/tests/browser-setup.ts'],
      // SwiftShader can lose adapters when browser files churn WebGPU devices concurrently.
      fileParallelism: false,
      include: [
        'src/**/*.browser.test.ts',
        'bench/**/*.browser.test.ts',
        'packages/shaders/src/tests/**/*.browser.test.ts',
      ],
      name: 'browser',
    },
  } satisfies ViteUserConfig
}

export default defineConfig(createBrowserTestConfig())
