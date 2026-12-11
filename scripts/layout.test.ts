import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const IGNORED_DIRS = new Set(['build', 'coverage', 'dist', 'node_modules', 'out', 'vendor'])

function findRepoTsconfigs(directory: string, found: string[]): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) continue
      const full = join(directory, entry.name)
      const rel = relative(root, full).replaceAll('\\', '/')
      if (rel === 'packages/config-resolver') continue
      findRepoTsconfigs(full, found)
      continue
    }
    if (entry.name !== 'tsconfig.json') continue
    const rel = relative(root, join(directory, entry.name)).replaceAll('\\', '/')
    found.push(rel === 'tsconfig.json' ? 'src/tsconfig.unknot.json' : rel)
  }
}

it('keeps backend implementations and shared contracts in named renderer folders', () => {
  const render = resolve(root, 'src/render')
  expect(readdirSync(render).filter((name) => name.endsWith('.ts'))).toEqual([])
  for (const folder of ['webgpu', 'webgl', 'canvas', 'pixels', 'dom', 'shaders', 'shared']) {
    expect(existsSync(resolve(render, folder))).toBe(true)
  }
  expect(existsSync(resolve(render, 'shared/types.ts'))).toBe(true)
})

it('includes the optional line editor in the standalone workspace', () => {
  const family = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
  const editor = JSON.parse(
    readFileSync(resolve(root, 'packages/line-editor/package.json'), 'utf8'),
  )
  expect(family.workspaces.packages).toContain('packages/*')
  expect(editor.name).toBe('@ghostty-webgpu/line-editor')
  expect(editor.peerDependenciesMeta['ghostty-webgpu'].optional).toBe(true)
  expect(editor.peerDependencies['ghostty-webgpu']).toBe('^0.3.30')
})

function readStructureProjects(): readonly string[] {
  // standards.json is JSONC; every comment in it sits on its own line.
  const text = readFileSync(resolve(root, 'standards.json'), 'utf8').replace(/^\s*\/\/.*$/gm, '')
  const config = JSON.parse(text) as { readonly structure?: { readonly projects?: string[] } }
  const projects = config.structure?.projects
  if (!projects) throw new Error('Expected structure.projects in standards.json')
  return projects
}

it('keeps root structure-lint projects synchronized and decoupled from config-resolver', () => {
  const projects = readStructureProjects()
  const srcProxy = JSON.parse(readFileSync(resolve(root, 'src/tsconfig.unknot.json'), 'utf8')) as {
    readonly extends?: string
  }
  expect(srcProxy).toEqual({ extends: '../tsconfig.json' })
  expect(projects).not.toContain('tsconfig.json')
  expect(projects.some((project) => project.startsWith('packages/config-resolver/'))).toBe(false)

  const expected: string[] = []
  findRepoTsconfigs(root, expected)
  expect(projects.toSorted()).toEqual(expected.toSorted())
})
