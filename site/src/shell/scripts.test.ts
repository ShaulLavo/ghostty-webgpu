import { expect, test } from 'vitest'
import {
  buildHomeFiles,
  buildPlasmaFrame,
  buildShellThemes,
  buildWelcomeBanner,
  SYNC_END,
  SYNC_START,
} from './scripts'

const sampleTheme = {
  ground: '#07060d',
  surface: '#16151c',
  line: '#36353c',
  text: '#ffffff',
  muted: '#9b9b9f',
  accent: '#ffc65e',
  accentText: '#07060d',
  second: '#ff47a8',
} as const

test('seeds real bash scripts in /home/user for Waffle VFS', () => {
  const files = buildHomeFiles('0.3.36')
  expect(Object.keys(files)).toEqual([
    'demo.sh',
    'colors.sh',
    'unicode.sh',
    'animation.sh',
    'stress.sh',
    'README.txt',
  ])
  for (const script of ['demo.sh', 'colors.sh', 'unicode.sh', 'animation.sh', 'stress.sh']) {
    expect(files[script]!.startsWith('#!/bin/bash\n')).toBe(true)
  }
  expect(files['demo.sh']).toContain('26/34 wins')
  expect(files['colors.sh']).toContain('48;2;')
  expect(files['unicode.sh']).toContain('👨‍👩‍👧‍👦')
})

test('builds welcome banner, shell themes, and DEC 2026 plasma frames', () => {
  const themes = buildShellThemes(sampleTheme)
  expect(themes.map((preset) => preset.name)).toEqual([
    'scene',
    'ghostty',
    'tokyo',
    'catppuccin',
    'paper',
  ])
  expect(buildWelcomeBanner('webgpu', 'scene', '0.3.36', 88)).toContain('./demo.sh')
  const plasma = buildPlasmaFrame(40, 12, 0.5, 60, 'webgpu')
  expect(plasma.startsWith(SYNC_START)).toBe(true)
  expect(plasma.endsWith(SYNC_END)).toBe(true)
})
