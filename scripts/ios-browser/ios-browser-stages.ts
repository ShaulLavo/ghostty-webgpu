import { legacyTextCases, legacyTextFile } from './stages/ios-browser-legacy-text-cases.ts'
import {
  pointerSelectionCases,
  pointerSelectionFile,
} from './stages/ios-browser-pointer-selection-cases.ts'
import { hotkeysFocusCases, hotkeysFocusFile } from './stages/ios-browser-hotkeys-focus-cases.ts'
import {
  canvasThemeCacheFile,
  canvasThemeCacheCases,
  canvasZwjFile,
  canvasZwjCases,
  pixelsFile,
  pixelsCases,
  glyphConstraintsFile,
  glyphConstraintsCases,
  spritesFile,
  spritesCases,
  displayedPixelsFixtureFile,
  displayedPixelsFixtureCases,
} from './stages/ios-browser-raster-cases.ts'
import {
  rendererBenchmarkCases,
  rendererBenchmarkFile,
} from './stages/ios-browser-renderer-benchmark-cases.ts'
import { textPassCases, textPassFile } from './stages/ios-browser-text-pass-cases.ts'
import { selectorCases, selectorFile } from './stages/ios-browser-selector-cases.ts'
import { sharedAtlasCases, sharedAtlasFile } from './stages/ios-browser-shared-atlas-cases.ts'
import { webgpuCases, webgpuFile } from './stages/ios-browser-webgpu-cases.ts'
import { atlasRegistryCases, atlasRegistryFile } from './stages/ios-browser-atlas-registry-cases.ts'
import { gpuTexturesCases, gpuTexturesFile } from './stages/ios-browser-gpu-textures-cases.ts'
import {
  displayedFrameBoundariesCases,
  displayedFrameBoundariesFile,
} from './stages/ios-browser-displayed-frame-boundaries-cases.ts'
import { canvasImageCases, canvasImageFile } from './stages/ios-browser-canvas-image-cases.ts'
import {
  selectionWorkerOwnershipCases,
  selectionWorkerOwnershipFile,
} from './stages/ios-browser-selection-worker-ownership-cases.ts'
import { glyphFidelityCases, glyphFidelityFile } from './stages/ios-browser-glyph-fidelity-cases.ts'
import {
  workerWriteQueueCases,
  workerWriteQueueFile,
} from './stages/ios-browser-worker-write-queue-cases.ts'
import { managedFallbackCases, managedFallbackFile } from './stages/ios-browser-fallback-cases.ts'
import {
  uiDeclarationsCases,
  uiDeclarationsFile,
} from './stages/ios-browser-ui-declarations-cases.ts'
import { fileURLToPath } from 'node:url'
import type { ExpectedCase } from '@waffle-os/runtime/testing/page-runner/framework'
import { outputTimingCases, outputTimingFile } from './stages/ios-browser-output-timing-cases.ts'
import {
  macKeybindingsCases,
  macKeybindingsFile,
} from './stages/ios-browser-mac-keybindings-cases.ts'
import { ghosttyKeymapCases, ghosttyKeymapFile } from './stages/ios-browser-hotkeys-cases.ts'
import { domAppearanceCases, domAppearanceFile } from './stages/ios-browser-dom-appearance-cases.ts'
import { mountedScrollCases, mountedScrollFile } from './stages/ios-browser-mounted-cases.ts'
import { canvasScrollCases, canvasScrollFile } from './stages/ios-browser-canvas-scroll-cases.ts'
import { pixelDamageCases, pixelDamageFile } from './stages/ios-browser-damage-cases.ts'
import { stampCacheCases, stampCacheFile } from './stages/ios-browser-stamp-cases.ts'
import type { NativeStage } from './ios-browser-options.ts'
import {
  canvasRasterizerCases,
  canvasRasterizerFile,
} from './stages/ios-browser-rasterizer-cases.ts'
import { fontGeometryCases, fontGeometryFile } from './stages/ios-browser-geometry-cases.ts'
import { fontFixtureCases, fontFixtureFile } from './stages/ios-browser-fixture-cases.ts'
import { moduleMockCases, moduleMockFile } from './stages/ios-browser-module-cases.ts'
import { viewportCases, viewportFile } from './stages/ios-browser-cases.ts'
import { bulkSnapshotCases, bulkSnapshotFile } from './stages/ios-browser-next-cases.ts'
import { fontResourcesCases, fontResourcesFile } from './stages/ios-browser-font-cases.ts'

import {
  writeQueueCases,
  writeQueueFile,
  presentationCases,
  presentationFile,
  scrollbarAsyncCases,
  scrollbarAsyncFile,
} from './stages/ios-browser-async-cases.ts'
import { measurementCases, measurementFile } from './stages/ios-browser-measurement-cases.ts'

import {
  historyCases,
  historyFile,
  readlineLayoutCases,
  readlineLayoutFile,
} from './stages/ios-browser-text-cases.ts'

const frameworkStageFile = fileURLToPath(
  new URL('../ios-browser-stage.browser.test.ts', import.meta.url),
)
const frameworkStageCases = [
  {
    file: frameworkStageFile,
    fullName: 'framework staging > completes normal hooks and logical viewport',
    sourceKey: 'scripts/ios-browser-stage.browser.test.ts::normal lifecycle',
    timeoutMs: 15000,
    retries: 0,
  },
] satisfies readonly ExpectedCase[]

export function nativeStage(stage: NativeStage): {
  file: string
  expected: readonly ExpectedCase[]
} {
  if (stage === 'legacy-text') return { file: legacyTextFile, expected: legacyTextCases }
  if (stage === 'pointer-selection')
    return { file: pointerSelectionFile, expected: pointerSelectionCases }
  if (stage === 'hotkeys-focus') return { file: hotkeysFocusFile, expected: hotkeysFocusCases }
  if (stage === 'renderer-benchmark')
    return { file: rendererBenchmarkFile, expected: rendererBenchmarkCases }
  if (stage === 'text-pass') return { file: textPassFile, expected: textPassCases }
  if (stage === 'selector') return { file: selectorFile, expected: selectorCases }
  if (stage === 'shared-atlas') return { file: sharedAtlasFile, expected: sharedAtlasCases }
  if (stage === 'webgpu') return { file: webgpuFile, expected: webgpuCases }
  if (stage === 'atlas-registry') return { file: atlasRegistryFile, expected: atlasRegistryCases }
  if (stage === 'gpu-textures') return { file: gpuTexturesFile, expected: gpuTexturesCases }
  if (stage === 'displayed-frame-boundaries')
    return { file: displayedFrameBoundariesFile, expected: displayedFrameBoundariesCases }
  if (stage === 'canvas-image') return { file: canvasImageFile, expected: canvasImageCases }
  if (stage === 'selection-worker-ownership')
    return { file: selectionWorkerOwnershipFile, expected: selectionWorkerOwnershipCases }
  if (stage === 'glyph-fidelity') return { file: glyphFidelityFile, expected: glyphFidelityCases }
  if (stage === 'worker-write-queue')
    return { file: workerWriteQueueFile, expected: workerWriteQueueCases }
  if (stage === 'managed-fallback')
    return { file: managedFallbackFile, expected: managedFallbackCases }
  if (stage === 'ui-declarations')
    return { file: uiDeclarationsFile, expected: uiDeclarationsCases }
  if (stage === 'output-timing') return { file: outputTimingFile, expected: outputTimingCases }
  if (stage === 'mac-keybindings')
    return { file: macKeybindingsFile, expected: macKeybindingsCases }
  if (stage === 'ghostty-keymap') return { file: ghosttyKeymapFile, expected: ghosttyKeymapCases }
  if (stage === 'dom-appearance') return { file: domAppearanceFile, expected: domAppearanceCases }
  if (stage === 'mounted-scroll') return { file: mountedScrollFile, expected: mountedScrollCases }
  if (stage === 'canvas-theme-cache')
    return { file: canvasThemeCacheFile, expected: canvasThemeCacheCases }
  if (stage === 'canvas-zwj') return { file: canvasZwjFile, expected: canvasZwjCases }
  if (stage === 'pixels') return { file: pixelsFile, expected: pixelsCases }
  if (stage === 'glyph-constraints')
    return { file: glyphConstraintsFile, expected: glyphConstraintsCases }
  if (stage === 'sprites') return { file: spritesFile, expected: spritesCases }
  if (stage === 'displayed-pixels-fixture')
    return { file: displayedPixelsFixtureFile, expected: displayedPixelsFixtureCases }
  if (stage === 'canvas-scroll') return { file: canvasScrollFile, expected: canvasScrollCases }
  if (stage === 'pixel-damage') return { file: pixelDamageFile, expected: pixelDamageCases }
  if (stage === 'stamp-cache') return { file: stampCacheFile, expected: stampCacheCases }
  if (stage === 'canvas-rasterizer')
    return { file: canvasRasterizerFile, expected: canvasRasterizerCases }
  if (stage === 'font-geometry') return { file: fontGeometryFile, expected: fontGeometryCases }
  if (stage === 'font-fixture') return { file: fontFixtureFile, expected: fontFixtureCases }
  if (stage === 'module-mock') return { file: moduleMockFile, expected: moduleMockCases }
  if (stage === 'history') return { file: historyFile, expected: historyCases }
  if (stage === 'readline-layout')
    return { file: readlineLayoutFile, expected: readlineLayoutCases }
  if (stage === 'write-queue') return { file: writeQueueFile, expected: writeQueueCases }
  if (stage === 'presentation') return { file: presentationFile, expected: presentationCases }
  if (stage === 'scrollbar-async')
    return { file: scrollbarAsyncFile, expected: scrollbarAsyncCases }
  if (stage === 'synthetic') return { file: frameworkStageFile, expected: frameworkStageCases }
  if (stage === 'measurement') return { file: measurementFile, expected: measurementCases }
  if (stage === 'font-resources') return { file: fontResourcesFile, expected: fontResourcesCases }
  if (stage === 'bulk-snapshot') return { file: bulkSnapshotFile, expected: bulkSnapshotCases }
  return { file: viewportFile, expected: viewportCases }
}
