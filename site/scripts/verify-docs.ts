import { strict as assert } from 'node:assert'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'

const [url, evidence] = process.argv.slice(2)
assert(url && evidence, 'Usage: bun scripts/verify-docs.ts <docs-url> <evidence-directory>')
const root = new URL(url)
const directory = resolve(evidence)
await mkdir(directory, { recursive: true })
const browser = await chromium.launch({ headless: true })
const errors: string[] = []
// The narrowest phones in use are 320 CSS pixels wide; no page may scroll sideways on them.
const WIDTHS = [1440, 390, 320] as const
const paths = [
  '',
  'guides/pty/',
  'guides/scrollback/',
  'start/quick-start/',
  'start/xterm/',
  'reference/options/',
  'reference/api/',
  'examples/echo/',
] as const

async function runPool<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const current = items[cursor++]!
      await worker(current)
    }
  })
  await Promise.all(runners)
}

async function checkDocsTerminal(page: Page): Promise<void> {
  await page.locator('[data-docs-terminal]').scrollIntoViewIfNeeded()
  await page.getByRole('textbox', { name: 'Terminal input' }).waitFor()
  assert(
    await page
      .locator('[data-docs-terminal]')
      .evaluate((host) => getComputedStyle(host).backgroundColor !== 'rgba(0, 0, 0, 0)'),
    'Echo terminal needs an opaque background for readable text',
  )
  const screen = page.locator('[data-docs-terminal]').getByRole('list', { name: 'Terminal screen' })
  await screen
    .getByRole('listitem')
    .filter({ hasText: 'Hello from Ghostty.' })
    .waitFor({ state: 'attached' })
  await page.getByRole('textbox', { name: 'Terminal input' }).pressSequentially('docs-echo-check')
  await screen
    .getByRole('listitem')
    .filter({ hasText: 'docs-echo-check' })
    .waitFor({ state: 'attached' })
}

async function checkDocsPage(page: Page, path: string, width: number): Promise<void> {
  const response = await page.goto(new URL(path, root).href)
  assert.equal(response?.status(), 200)
  await page.locator('h1').waitFor()
  if (path === 'start/quick-start/' || path === 'examples/echo/') await checkDocsTerminal(page)
  assert(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    `${path} overflows at ${width}`,
  )
  await page.screenshot({
    path: `${directory}/${width}-${path.replaceAll('/', '-') || 'home'}.png`,
    fullPage: true,
  })
}

async function checkDocsWidth(browserInstance: Browser, width: number): Promise<void> {
  const context = await browserInstance.newContext({ viewport: { width, height: 960 } })
  try {
    const page = await context.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    for (const path of paths) await checkDocsPage(page, path, width)
    for (const [name, path] of [
      ['landing', '../'],
      ['not-found', '../404.html'],
    ] as const) {
      await page.goto(new URL(path, root).href)
      await page.locator('main').waitFor()
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        `${name} overflows at ${width}`,
      )
      if (name === 'landing' && width === 390) {
        await page.screenshot({ path: `${directory}/390-landing.png`, fullPage: true })
      }
    }
  } finally {
    await context.close()
  }
}

async function checkLandingAndSearch(browserInstance: Browser): Promise<void> {
  const page = await browserInstance.newPage({ viewport: { width: 1440, height: 960 } })
  page.on('pageerror', (error) => errors.push(error.message))
  try {
    await page.goto(new URL('../', root).href)
    assert.equal(
      await page.getByRole('link', { name: '[ docs ]', exact: true }).getAttribute('href'),
      root.pathname,
    )
    assert(
      await page.evaluate(async () => {
        const faces = await document.fonts.load('15px "Paper Mono"')
        return faces.length > 0 && faces.every((face) => face.status === 'loaded')
      }),
      'Paper Mono must load under the active hosting base',
    )
    await page.screenshot({ path: `${directory}/landing.png`, fullPage: true })
    // The scene is decoration: the first Tab reaches the project links.
    await page.locator('#scene canvas').first().waitFor()
    await page.keyboard.press('Tab')
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent?.trim()),
      '[ docs ]',
      'The first Tab on the landing page lands on the project links',
    )
    // A resized window refits the scene as a fresh load at that width does.
    const sceneHeight = () => page.evaluate(() => document.getElementById('scene')!.clientHeight)
    const wide = await sceneHeight()
    await page.setViewportSize({ width: 320, height: 960 })
    await page.waitForFunction(
      (before) => document.getElementById('scene')!.clientHeight < before / 2,
      wide,
    )
    await page.waitForTimeout(300)
    const resized = await sceneHeight()
    await page.reload()
    await page.locator('#scene canvas').first().waitFor()
    await page.waitForFunction(() => document.querySelector('#scene .scene-first') === null)
    assert(
      Math.abs((await sceneHeight()) - resized) <= 2,
      `Resized scene is ${resized}px tall, a fresh load differs`,
    )
    await page.setViewportSize({ width: 1440, height: 960 })
    // A missing page at any depth is the site's 404, with its font.
    const missing = await page.goto(new URL('../missing/deep/', root).href)
    assert.equal(missing?.status(), 404)
    await page.locator('#not-found').waitFor()
    assert(
      await page.evaluate(async () => {
        const faces = await document.fonts.load('15px "Paper Mono"')
        return faces.length > 0 && faces.every((face) => face.status === 'loaded')
      }),
      'Paper Mono must load on a nested missing page',
    )
    await page.goto(root.href)
    await page.getByRole('button', { name: 'Search' }).click()
    await page.getByRole('dialog', { name: 'Search' }).getByRole('textbox').fill('scrollback')
    await page.locator('.pagefind-ui__result-link').first().waitFor()
    await page.screenshot({ path: `${directory}/search.png` })
  } finally {
    await page.close()
  }
}

async function checkSceneGridCase(
  browserInstance: Browser,
  [width, deviceScaleFactor]: readonly [number, number],
): Promise<void> {
  const context = await browserInstance.newContext({
    viewport: { width, height: 900 },
    deviceScaleFactor,
  })
  try {
    const scenePage = await context.newPage()
    scenePage.on('pageerror', (error) => errors.push(error.message))
    await scenePage.goto(new URL('../?scene=tokyo-rain', root).href)
    await scenePage.waitForFunction(() => document.getElementById('scene')!.dataset['terminalGrid'])
    const grids = await scenePage.evaluate(() => {
      const scene = document.getElementById('scene')!
      return [scene.dataset['grid'], scene.dataset['terminalGrid']]
    })
    assert.equal(
      grids[1],
      grids[0],
      `First frame and terminal grids differ at ${width}px, ratio ${deviceScaleFactor}`,
    )
  } finally {
    await context.close()
  }
}

async function checkArtStability(browserInstance: Browser, width: number): Promise<void> {
  const measure = async (scripts: boolean): Promise<number> => {
    const context = await browserInstance.newContext({ viewport: { width, height: 900 } })
    try {
      const artPage = await context.newPage()
      artPage.on('pageerror', (error) => errors.push(error.message))
      if (!scripts) await artPage.route(/\/_astro\/.*\.js$|\.wasm$/, (route) => route.abort())
      await artPage.goto(new URL('../?scene=tokyo-rain', root).href)
      if (scripts) await artPage.locator('[data-art="wordmark"] canvas').waitFor()
      return await artPage.evaluate(
        () => document.getElementById('measured')!.getBoundingClientRect().top,
      )
    } finally {
      await context.close()
    }
  }
  const [withoutScripts, withScripts] = await Promise.all([measure(false), measure(true)])
  assert(
    Math.abs(withoutScripts - withScripts) <= 1,
    `Art moved the page at ${width}px: ${withoutScripts} → ${withScripts}`,
  )
}

async function checkMouseAndTouchSelection(browserInstance: Browser): Promise<void> {
  const context = await browserInstance.newContext({
    viewport: { width: 1440, height: 900 },
    hasTouch: true,
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  try {
    const scenePage = await context.newPage()
    scenePage.on('pageerror', (error) => errors.push(error.message))
    await scenePage.goto(new URL('../?scene=tokyo-rain', root).href)
    await scenePage.waitForFunction(() => !document.querySelector('.scene-first'))
    const sceneBox = (await scenePage.locator('#scene').boundingBox())!
    // Two drag steps exercise pointer selection without stalling behind 30 FPS software frames.
    await scenePage.mouse.move(sceneBox.x + 100, sceneBox.y + 100)
    await scenePage.mouse.down()
    await scenePage.mouse.move(sceneBox.x + 400, sceneBox.y + 180, { steps: 2 })
    await scenePage.mouse.up()
    await scenePage.keyboard.press('Control+c')
    assert(
      (await scenePage.evaluate(() => navigator.clipboard.readText())).length > 0,
      'Ctrl+C copies the selected scene cells',
    )
    const inScene = () =>
      scenePage.evaluate(() => Boolean(document.activeElement?.closest('#scene')))
    assert(!(await inScene()), 'A mouse selection leaves focus outside the scene')
    await scenePage.keyboard.press('Tab')
    assert.equal(
      await scenePage.evaluate(() => document.activeElement?.textContent?.trim()),
      '[ docs ]',
    )
    // The hero's tagline is text a mouse can select.
    const lede = (await scenePage.locator('.lede').boundingBox())!
    await scenePage.mouse.move(lede.x + 2, lede.y + lede.height / 2)
    await scenePage.mouse.down()
    await scenePage.mouse.move(lede.x + lede.width - 2, lede.y + lede.height / 2, { steps: 2 })
    await scenePage.mouse.up()
    assert.match(
      await scenePage.evaluate(() => String(getSelection())),
      /WebAssembly/,
      'The tagline can be selected',
    )
    await scenePage.touchscreen.tap(sceneBox.x + 200, sceneBox.y + 120)
    assert(!(await inScene()), 'A touch on the scene leaves focus outside it')
  } finally {
    await context.close()
  }
}

async function checkHeroShell(browserInstance: Browser): Promise<void> {
  const context = await browserInstance.newContext({ viewport: { width: 1440, height: 960 } })
  try {
    const page = await context.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(new URL('../?scene=tokyo-rain', root).href)
    assert.equal(
      await page.evaluate(() => globalThis.crossOriginIsolated),
      true,
      'Landing page must be cross-origin isolated for bash-web + Waffle',
    )
    const host = page.locator('#hero-terminal')
    const screen = host.getByRole('list', { name: 'Terminal screen' })
    const input = host.getByRole('textbox', { name: 'Interactive Ghostty hero shell' })
    await input.waitFor()
    await screen.getByRole('listitem').filter({ hasText: './demo.sh' }).first().waitFor({
      state: 'attached',
    })
    await page.waitForFunction(
      () => document.getElementById('hero-terminal')?.dataset['shellState'] === 'bash-web ready',
      undefined,
      { timeout: 30_000 },
    )
    await screen.getByRole('listitem').filter({ hasText: '/home/user $' }).first().waitFor({
      state: 'attached',
    })
    await input.focus()
    await page.keyboard.type('ls')
    await page.keyboard.press('Enter')
    await screen.getByRole('listitem').filter({ hasText: 'colors.sh' }).first().waitFor({
      state: 'attached',
      timeout: 20_000,
    })
    await page.keyboard.type('echo hi | tr a-z A-Z')
    await page.keyboard.press('Enter')
    await screen
      .getByRole('listitem')
      .filter({ hasText: /^HI\s*$/ })
      .first()
      .waitFor({
        state: 'attached',
        timeout: 20_000,
      })
    await page.keyboard.type('./colors.sh')
    await page.keyboard.press('Enter')
    await screen
      .getByRole('listitem')
      .filter({ hasText: '256-color palette cube' })
      .first()
      .waitFor({
        state: 'attached',
        timeout: 20_000,
      })
    await page.keyboard.type('theme ghostty')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () => document.getElementById('shell-theme')?.textContent?.trim() === 'ghostty',
      undefined,
      { timeout: 15_000 },
    )
    await page.keyboard.type('renderer dom')
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () => document.getElementById('shell-backend')?.textContent?.trim() === 'dom',
      undefined,
      { timeout: 15_000 },
    )
    await page.screenshot({ path: `${directory}/hero-shell.png` })
  } finally {
    await context.close()
  }
}

try {
  // Run widths sequentially so Chromium never captures two tall full-page screenshots in parallel.
  for (const width of WIDTHS) await checkDocsWidth(browser, width)
  await Promise.all([checkLandingAndSearch(browser), checkMouseAndTouchSelection(browser)])
  await checkHeroShell(browser)
  // The first frame and the terminal that replaces it draw the same grid, at fractional pixel ratios too.
  await runPool(
    [
      [2560, 1],
      [1850, 2],
      [1024, 1.5],
      [1023, 1.5],
      [321, 1.5],
      [420, 1.25],
      [390, 3],
    ] as const,
    4,
    (entry) => checkSceneGridCase(browser, entry),
  )
  // The art's boxes are sized before any script runs: the sections below sit where they will stay.
  await Promise.all([1440, 390].map((width) => checkArtStability(browser, width)))
  assert.equal(errors.length, 0, errors.join('\n'))
  await writeFile(
    `${directory}/verification.json`,
    JSON.stringify(
      {
        url: root.href,
        widths: WIDTHS,
        pages: paths,
        errors,
        search: 'scrollback',
      },
      null,
      2,
    ),
  )
  console.log(`Docs browser checks passed. Evidence: ${directory}`)
} finally {
  await browser.close()
}
