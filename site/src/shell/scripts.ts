import type { RgbColor, TerminalTheme } from '../../../dist/index.js'
import type { SceneTheme } from '../scene/theme'

export interface ShellThemePreset {
  readonly name: string
  readonly label: string
  readonly backgroundHex: string
  readonly theme: TerminalTheme
}

const ESC = '\x1b'
const CSI = `${ESC}[`
export const SYNC_START = `${CSI}?2026h`
export const SYNC_END = `${CSI}?2026l`
export const RESET = `${CSI}0m`

export const fgRgb = (r: number, g: number, b: number) => `${CSI}38;2;${r};${g};${b}m`
export const bgRgb = (r: number, g: number, b: number) => `${CSI}48;2;${r};${g};${b}m`

export const RENDERER_MODES = ['webgpu', 'webgl2', 'canvas2d', 'dom', 'auto'] as const
export type ShellRendererChoice = (typeof RENDERER_MODES)[number]

/** Real executable scripts seeded into /home/user inside Waffle's VFS. */
export function buildHomeFiles(version: string): Readonly<Record<string, string>> {
  return {
    'demo.sh': `#!/bin/bash
printf '\\033[1;33m▸ ghostty-webgpu v${version}\\033[0m \\033[2m(real bash-web + Waffle)\\033[0m\\n\\n'
printf '  \\033[1mBold\\033[0m  \\033[3mItalic\\033[0m  \\033[4mUnderline\\033[0m  \\033[4:3mCurly\\033[0m  \\033[9mStrike\\033[0m  \\033[2mDim\\033[0m  \\033[7mInverse\\033[0m\\n'
printf '  Truecolor: \\033[38;2;255;198;94m████\\033[38;2;255;140;105m████\\033[38;2;235;95;155m████\\033[38;2;140;175;255m████\\033[38;2;112;224;168m████\\033[0m\\n'
printf '  Unicode:   日本語 · 한국어 · 中文 · 👨‍👩‍👧‍👦 · 👩‍💻 · 🧪 · 👻\\n'
printf '  OSC 8:     \\033[36;4m\\033]8;;https://ghostty.shaulavo.dev/docs/\\033\\\\ghostty.shaulavo.dev/docs\\033]8;;\\033\\\\\\033[0m\\n\\n'
printf '  \\033[1mNov 2026 5-way benchmark receipts:\\033[0m\\n'
printf '    Linux PC CPU:  \\033[32m26/34 wins\\033[0m (0.71x median vs best competitor)\\n'
printf '    M1 Mac CPU:    \\033[32m24/34 wins\\033[0m (0.77x median vs best competitor)\\n'
printf '    Brotli wire:   \\033[36m269.2 KiB\\033[0m  (3.3x smaller than Wraith, 2.1x smaller than Restty)\\n\\n'
renderer
`,
    'colors.sh': `#!/bin/bash
printf '\\033[1;33m▸ 24-bit Truecolor gradients\\033[0m\\n  '
for ((i = 0; i < 48; i++)); do
  r=$((255 - i * 4))
  g=$((60 + i * 4))
  b=$((95 + (i % 24) * 6))
  printf '\\033[48;2;%d;%d;%dm ' "$r" "$g" "$b"
done
printf '\\033[0m\\n  '
for ((i = 0; i < 48; i++)); do
  r=$((40 + i * 4))
  g=$((180 - i * 2))
  b=$((245 - i * 3))
  printf '\\033[48;2;%d;%d;%dm ' "$r" "$g" "$b"
done
printf '\\033[0m\\n\\n\\033[1;33m▸ 16 ANSI colors\\033[0m\\n  '
for c in 40 41 42 43 44 45 46 47 100 101 102 103 104 105 106 107; do
  printf '\\033[%sm  ' "$c"
done
printf '\\033[0m\\n\\n\\033[1;33m▸ 256-color palette cube\\033[0m\\n'
for ((row = 0; row < 6; row++)); do
  printf '  '
  for ((g = 0; g < 6; g++)); do
    for ((b = 0; b < 6; b++)); do
      idx=$((16 + row * 36 + g * 6 + b))
      printf '\\033[48;5;%dm ' "$idx"
    done
    printf '\\033[0m '
  done
  printf '\\033[0m\\n'
done
printf '\\n'
`,
    'unicode.sh': `#!/bin/bash
printf '\\033[1;33m▸ Unicode, wide CJK, ZWJ emoji, and box drawing\\033[0m\\n\\n'
printf '  ╭────────────────────┬─────────────────────────────╮\\n'
printf '  │ Script             │ Sample rendered by Ghostty  │\\n'
printf '  ├────────────────────┼─────────────────────────────┤\\n'
printf '  │ CJK wide glyphs    │ 東京 · 서울 · 漢字 · ターミナル  │\\n'
printf '  │ ZWJ & emoji        │ 👨‍👩‍👧‍👦  👩‍💻  🏳️‍🌈  🧪  👻  🚀       │\\n'
printf '  │ Combining marks    │ cafe\u0301 · nin\u0303o · u\u0308 · A\u030a     │\\n'
printf '  │ Shade & blocks     │ ░▒▓█ ▀▄▌▐ ▖▗▘▙▚▛▜▝▞▟         │\\n'
printf '  ╰────────────────────┴─────────────────────────────╯\\n\\n'
`,
    'animation.sh': `#!/bin/bash
# Smooth 60 FPS half-block truecolor plasma inside DEC mode 2026 sync brackets.
exec ghostty-anim "$@"
`,
    'stress.sh': `#!/bin/bash
# Streams live colored ANSI bursts and measures MiB/s and frame time on the active renderer.
exec ghostty-stress "$@"
`,
    'README.txt': [
      'ghostty-webgpu live browser shell (real bash-web + Waffle + @waffle-os/base)',
      '',
      'Runnable scripts in /home/user:',
      '  ./demo.sh       Truecolor, SGR styles, Unicode, OSC 8 links, Nov 2026 receipts',
      '  ./colors.sh     24-bit RGB gradients, 16 ANSI colors, 256-color cube',
      '  ./unicode.sh    CJK wide cells, ZWJ emoji, combining marks, box drawing',
      '  ./animation.sh  60 FPS DEC 2026 synchronized-output plasma (Ctrl+C to stop)',
      '  ./stress.sh     Live ANSI throughput and frame-time readout',
      '',
      'Live Ghostty host commands:',
      '  renderer [webgpu|webgl2|canvas2d|dom|auto]   switch the active renderer',
      '  theme [scene|ghostty|tokyo|catppuccin|paper] switch the terminal theme',
      '',
      'Full Bash + coreutils available: ls, cat, grep, sed, find, tr, wc, sort, pipes, loops.',
    ].join('\n'),
  }
}

function parseHex(hex: string): RgbColor {
  const value = Number.parseInt(hex.slice(1, 7), 16)
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 }
}

function buildPalette(base16: readonly string[]): RgbColor[] {
  const palette: RgbColor[] = base16.map(parseHex)
  const steps = [0, 95, 135, 175, 215, 255]
  for (let r = 0; r < 6; r += 1) {
    for (let g = 0; g < 6; g += 1) {
      for (let b = 0; b < 6; b += 1) {
        palette.push({ r: steps[r]!, g: steps[g]!, b: steps[b]! })
      }
    }
  }
  for (let i = 0; i < 24; i += 1) {
    const shade = 8 + i * 10
    palette.push({ r: shade, g: shade, b: shade })
  }
  return palette
}

const GHOSTTY_ANSI = [
  '#1d1f21',
  '#cc6666',
  '#b5bd68',
  '#f0c674',
  '#81a2be',
  '#b294bb',
  '#8abeb7',
  '#c5c8c6',
  '#666666',
  '#d54e53',
  '#b9ca4a',
  '#e7c547',
  '#7aa6da',
  '#c397d8',
  '#70c0b1',
  '#eaeaea',
] as const

const TOKYO_ANSI = [
  '#15161e',
  '#f7768e',
  '#9ece6a',
  '#e0af68',
  '#7aa2f7',
  '#bb9af7',
  '#7dcfff',
  '#a9b1d6',
  '#414868',
  '#f7768e',
  '#9ece6a',
  '#e0af68',
  '#7aa2f7',
  '#bb9af7',
  '#7dcfff',
  '#c0caf5',
] as const

const CATPPUCCIN_ANSI = [
  '#45475a',
  '#f38ba8',
  '#a6e3a1',
  '#f9e2af',
  '#89b4fa',
  '#f5c2e7',
  '#94e2d5',
  '#bac2de',
  '#585b70',
  '#f38ba8',
  '#a6e3a1',
  '#f9e2af',
  '#89b4fa',
  '#f5c2e7',
  '#94e2d5',
  '#a6adc8',
] as const

const PAPER_ANSI = [
  '#222222',
  '#c13c2e',
  '#2e7d32',
  '#b26a00',
  '#1d5fb8',
  '#7c3aed',
  '#0f766e',
  '#555555',
  '#666666',
  '#d9483b',
  '#388e3c',
  '#c77700',
  '#2563eb',
  '#9333ea',
  '#0d9488',
  '#111111',
] as const

export function buildShellThemes(scene: SceneTheme): readonly ShellThemePreset[] {
  const scenePalette = buildPalette([
    scene.surface,
    scene.second,
    '#8be0a4',
    scene.accent,
    '#7aa2f7',
    scene.second,
    '#70d6ff',
    scene.text,
    scene.muted,
    scene.second,
    '#a6f4c5',
    scene.accent,
    '#9ec5ff',
    scene.second,
    '#9be8ff',
    '#ffffff',
  ])

  return [
    {
      name: 'scene',
      label: 'Active scene palette',
      backgroundHex: scene.ground,
      theme: {
        background: parseHex(scene.ground),
        foreground: parseHex(scene.text),
        cursor: parseHex(scene.accent),
        cursorText: parseHex(scene.ground),
        selectionBackground: parseHex(scene.accent),
        selectionForeground: parseHex(scene.ground),
        minimumContrast: 1,
        palette: scenePalette,
      },
    },
    {
      name: 'ghostty',
      label: 'Ghostty dark',
      backgroundHex: '#15181e',
      theme: {
        background: parseHex('#15181e'),
        foreground: parseHex('#e6edf3'),
        cursor: parseHex('#ffc65e'),
        cursorText: parseHex('#15181e'),
        selectionBackground: parseHex('#354761'),
        selectionForeground: parseHex('#ffffff'),
        minimumContrast: 1,
        palette: buildPalette(GHOSTTY_ANSI),
      },
    },
    {
      name: 'tokyo',
      label: 'Tokyo Night',
      backgroundHex: '#1a1b26',
      theme: {
        background: parseHex('#1a1b26'),
        foreground: parseHex('#c0caf5'),
        cursor: parseHex('#7dcfff'),
        cursorText: parseHex('#1a1b26'),
        selectionBackground: parseHex('#33467c'),
        selectionForeground: parseHex('#c0caf5'),
        minimumContrast: 1,
        palette: buildPalette(TOKYO_ANSI),
      },
    },
    {
      name: 'catppuccin',
      label: 'Catppuccin Mocha',
      backgroundHex: '#1e1e2e',
      theme: {
        background: parseHex('#1e1e2e'),
        foreground: parseHex('#cdd6f4'),
        cursor: parseHex('#f5e0dc'),
        cursorText: parseHex('#1e1e2e'),
        selectionBackground: parseHex('#45475a'),
        selectionForeground: parseHex('#cdd6f4'),
        minimumContrast: 1,
        palette: buildPalette(CATPPUCCIN_ANSI),
      },
    },
    {
      name: 'paper',
      label: 'Paper Light',
      backgroundHex: '#f6f3eb',
      theme: {
        background: parseHex('#f6f3eb'),
        foreground: parseHex('#1d1d1b'),
        cursor: parseHex('#1d5fb8'),
        cursorText: parseHex('#f6f3eb'),
        selectionBackground: parseHex('#d2e2f7'),
        selectionForeground: parseHex('#1d1d1b'),
        minimumContrast: 1,
        palette: buildPalette(PAPER_ANSI),
      },
    },
  ]
}

export function hsvToRgb(h: number, s: number, v: number): readonly [number, number, number] {
  const c = v * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = v - c
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

export function buildWelcomeBanner(
  backend: string,
  themeName: string,
  version: string,
  columns: number,
): string {
  const accent = `${CSI}1;33m`
  const cyan = `${CSI}36m`
  const dim = `${CSI}2m`
  const green = `${CSI}32m`
  const compact = columns < 62
  const header = compact
    ? [`${accent}👻 ghostty-webgpu v${version}${RESET} ${dim}(${backend})${RESET}`]
    : [
        `${fgRgb(255, 198, 94)}  ▄████  ██░ ██  ▒█████    ██████ ▄▄▄█████▓▄▄▄█████▓▓██   ██▓${RESET}`,
        `${fgRgb(245, 165, 115)} ██▒ ▀█▒▓██░ ██▒▒██▒  ██▒▒██    ▒ ▓  ██▒ ▓▒▓  ██▒ ▓▒ ▒██  ██▒${RESET}  ${CSI}1mghostty-webgpu${RESET} ${dim}v${version}${RESET}`,
        `${fgRgb(235, 130, 145)}▒██░▄▄▄░▒██▀▀██░▒██░  ██▒░ ▓██▄   ▒ ▓██░ ▒░▒ ▓██░ ▒░  ▒██ ██░${RESET}  ${dim}renderer:${RESET} ${cyan}${backend}${RESET}  ${dim}theme:${RESET} ${accent}${themeName}${RESET}`,
        `${fgRgb(226, 115, 171)}░▓█  ██▓░▓█ ░██ ▒██   ██░  ▒   ██▒░ ▓██▓ ░ ░ ▓██▓ ░   ░ ▐██▓░${RESET}  ${dim}shell: real bash-web + Waffle WASI${RESET}`,
      ]

  const scripts = compact
    ? [
        `${dim}Try:${RESET} ${green}./demo.sh${RESET} ${green}./colors.sh${RESET}`,
        `     ${green}./unicode.sh${RESET} ${green}./stress.sh${RESET}`,
        `     ${green}./animation.sh${RESET} ${cyan}ls${RESET}`,
      ]
    : [
        `${dim}Scripts:${RESET}  ${green}./demo.sh${RESET}  ${green}./colors.sh${RESET}  ${green}./unicode.sh${RESET}  ${green}./animation.sh${RESET}  ${green}./stress.sh${RESET}`,
        `${dim}Controls:${RESET} ${cyan}renderer webgl2${RESET}  ${cyan}theme tokyo${RESET}  ${cyan}ls${RESET}  ${cyan}cat README.txt${RESET}  ${dim}(real Bash pipes & coreutils)${RESET}`,
      ]

  return header.concat([''], scripts, ['']).join('\r\n')
}

export function buildPlasmaFrame(
  cols: number,
  rows: number,
  t: number,
  fps: number,
  backend: string,
): string {
  const height = Math.max(4, rows - 1)
  const width = Math.max(16, cols)
  const lines: string[] = [`${SYNC_START}${CSI}H`]

  for (let y = 0; y < height; y += 1) {
    let line = ''
    const yTop = (y * 2) / (height * 2)
    const yBot = (y * 2 + 1) / (height * 2)
    for (let x = 0; x < width; x += 1) {
      const nx = x / width
      const vTop =
        Math.sin(nx * 6 + t * 1.9) +
        Math.sin(yTop * 5 - t * 1.4) +
        Math.sin((nx + yTop) * 5 + t * 1.2)
      const vBot =
        Math.sin(nx * 6 + t * 1.9) +
        Math.sin(yBot * 5 - t * 1.4) +
        Math.sin((nx + yBot) * 5 + t * 1.2)
      const [tr, tg, tb] = hsvToRgb(((vTop + 3) / 6) * 260 + t * 32, 0.82, 0.92)
      const [br, bg, bb] = hsvToRgb(((vBot + 3) / 6) * 260 + t * 32, 0.82, 0.92)
      line += `${fgRgb(tr, tg, tb)}${bgRgb(br, bg, bb)}▀`
    }
    lines.push(`${line}${RESET}\n`)
  }

  const hud = ` DEC 2026 sync plasma · ${fps.toFixed(0)} FPS · backend: ${backend} · Ctrl+C to stop `
  lines.push(`${CSI}7m${hud.slice(0, width).padEnd(width, ' ')}${RESET}${SYNC_END}`)
  return lines.join('')
}
