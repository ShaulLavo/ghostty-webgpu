import { page, server, type ScreenshotOptions } from 'vitest/browser'

type ArtifactScreenshotOptions = Omit<ScreenshotOptions, 'path' | 'save' | 'base64'>

// The one saving screenshot route for browser tests. The destination is always the
// gitignored repo-root .artifacts/ directory, so a saved review image can never land
// beside a test and overwrite a tracked file.
export function saveScreenshot(
  name: string,
  options: ArtifactScreenshotOptions = {},
): Promise<string> {
  if (!/^[^/\\.][^/\\]*\.png$/.test(name))
    throw new Error(`Screenshot artifact name must be a bare .png file name: ${name}`)
  return page.screenshot({ ...options, path: `${server.config.root}/.artifacts/${name}` })
}
