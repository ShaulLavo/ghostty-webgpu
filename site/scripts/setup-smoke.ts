import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright'
import type { TerminalApi } from 'ghostty-webgpu'
import { swiftShaderArgs, swiftShaderEnv } from '../../scripts/browser/swiftshader-launch.mjs'
import { ConsoleMessageType, NodePlatform } from '../../scripts/platform.js'
import { base, buildExamples } from './setup-build.js'

declare global {
  interface Window {
    echoTerminal?: TerminalApi
    unmount(): void
    remount(): void
    hosted(): Promise<void>
  }
}

const root = process.argv[2]
assert(root, 'Pass the relocated npm consumer directory')
await buildExamples(root)
const csp =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'unsafe-inline'"
const browser = await chromium.launch(
  process.platform === NodePlatform.linux
    ? { args: Array.from(swiftShaderArgs), env: swiftShaderEnv() }
    : {},
)
try {
  const vitePolicy = csp + "; connect-src 'self' data:"
  await verify(join(root, 'vite'), vitePolicy)
  await verify(join(root, 'preload'), vitePolicy, true)
  await verify(join(root, 'bun'), csp)
} finally {
  await browser.close()
}

function assetPath(directory: string, name: string) {
  if (!name.startsWith('ghostty/')) return join(directory, name)
  const pkg = join(root!, 'node_modules/ghostty-webgpu')
  const path = name.slice('ghostty/'.length)
  return join(pkg, path.startsWith('worker/') ? 'dist' : '', path)
}

async function verify(directory: string, policy: string, preload = false) {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (!path.startsWith(base)) return new Response(null, { status: 404 })
      const name = path.slice(base.length) || 'index.html'
      const file = Bun.file(assetPath(directory, name))
      if (!(await file.exists())) return new Response(null, { status: 404 })
      return new Response(file, { headers: { 'Content-Security-Policy': policy } })
    },
  })
  const page = await browser.newPage()
  const url = new URL(base, server.url).href
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (response) => {
    if (!response.ok()) errors.push(response.url())
  })
  page.on('console', (message) => {
    if (message.type() === ConsoleMessageType.error) errors.push(message.text())
  })
  try {
    await checkEcho(page, url, 'Hello from Ghostty.')
    if (preload) {
      const requests = await page.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .filter((entry) => entry.name.endsWith('.wasm'))
          .map((entry) => (entry as PerformanceResourceTiming).initiatorType),
      )
      assert.deepEqual(requests, ['link', 'link'])
      assert.deepEqual(errors, [])
      return
    }
    await checkEcho(page, url + '?worker', 'Hello from the worker.')
    await page.evaluate(() => window.hosted())
    await checkReact(page, url + '?react')
    await page.addInitScript(() => {
      if (location.search === '?worker')
        Object.defineProperty(window, 'OffscreenCanvas', { value: undefined })
    })
    await checkEcho(page, url + '?worker', 'Hello from Ghostty.')
    assert.deepEqual(errors, [])
    await checkBadResponses(page, url)
    console.log('Verified main, worker and React hydration at', url, directory)
  } catch (cause) {
    throw new Error(errors.join('\n') || directory, { cause })
  } finally {
    await page.close()
    await server.stop(true)
  }
}

async function checkEcho(page: Page, url: string, greeting: string) {
  await page.goto(url)
  await page.waitForFunction(
    (text) => window.echoTerminal?.visibleLines().join('').includes(text),
    greeting,
  )
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await page.keyboard.type('hello42')
  await page.waitForFunction(() => window.echoTerminal?.visibleLines().join('').includes('hello42'))
  await page.evaluate(() => window.echoTerminal!.dispose())
  assert.equal(await page.locator('main textarea').count(), 0)
}

async function checkReact(page: Page, url: string) {
  const started = page.waitForRequest('**/*.wasm')
  const resume = Promise.withResolvers<void>()
  await page.route('**/*.wasm', async (route) => {
    await resume.promise
    await route.continue()
  })
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await started
    await page.evaluate(() => window.unmount())
  } finally {
    resume.resolve()
    await page.unrouteAll({ behavior: 'wait' })
  }
  await page.evaluate(() => window.remount())
  await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA')
  assert.equal(await page.locator('main textarea').count(), 1)
  await page.evaluate(() => window.unmount())
  assert.equal(await page.locator('main textarea').count(), 0)
}

async function checkBadResponses(page: Page, url: string) {
  await checkEcho(page, url, 'Hello from Ghostty.')
  for (const file of ['bridge.wasm', 'worker/entry.js']) {
    const path = url + 'ghostty/' + file
    await page.route(path, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<html></html>' }),
    )
    const failure = await page.evaluate(hostedFailure)
    assert(failure.message.includes(path), failure.message)
    assert(failure.cause, failure.message)
    await page.unroute(path)
  }
}

async function hostedFailure() {
  try {
    await window.hosted()
  } catch (error) {
    if (error instanceof Error) return { message: error.message, cause: Boolean(error.cause) }
    throw error
  }
  throw new Error('The browser accepted HTML as a terminal asset')
}
