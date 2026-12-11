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

type NativeStageSource = { file: string; expected: readonly ExpectedCase[] }

const nativeStageSources: Readonly<Record<NativeStage, NativeStageSource>> = {
  'legacy-text': { file: legacyTextFile, expected: legacyTextCases },
  'pointer-selection': { file: pointerSelectionFile, expected: pointerSelectionCases },
  'hotkeys-focus': { file: hotkeysFocusFile, expected: hotkeysFocusCases },
  'renderer-benchmark': { file: rendererBenchmarkFile, expected: rendererBenchmarkCases },
  'text-pass': { file: textPassFile, expected: textPassCases },
  selector: { file: selectorFile, expected: selectorCases },
  'shared-atlas': { file: sharedAtlasFile, expected: sharedAtlasCases },
  webgpu: { file: webgpuFile, expected: webgpuCases },
  'atlas-registry': { file: atlasRegistryFile, expected: atlasRegistryCases },
  'gpu-textures': { file: gpuTexturesFile, expected: gpuTexturesCases },
  'displayed-frame-boundaries': {
    file: displayedFrameBoundariesFile,
    expected: displayedFrameBoundariesCases,
  },
  'canvas-image': { file: canvasImageFile, expected: canvasImageCases },
  'selection-worker-ownership': {
    file: selectionWorkerOwnershipFile,
    expected: selectionWorkerOwnershipCases,
  },
  'glyph-fidelity': { file: glyphFidelityFile, expected: glyphFidelityCases },
  'worker-write-queue': { file: workerWriteQueueFile, expected: workerWriteQueueCases },
  'managed-fallback': { file: managedFallbackFile, expected: managedFallbackCases },
  'ui-declarations': { file: uiDeclarationsFile, expected: uiDeclarationsCases },
  'output-timing': { file: outputTimingFile, expected: outputTimingCases },
  'mac-keybindings': { file: macKeybindingsFile, expected: macKeybindingsCases },
  'ghostty-keymap': { file: ghosttyKeymapFile, expected: ghosttyKeymapCases },
  'dom-appearance': { file: domAppearanceFile, expected: domAppearanceCases },
  'mounted-scroll': { file: mountedScrollFile, expected: mountedScrollCases },
  'canvas-theme-cache': { file: canvasThemeCacheFile, expected: canvasThemeCacheCases },
  'canvas-zwj': { file: canvasZwjFile, expected: canvasZwjCases },
  pixels: { file: pixelsFile, expected: pixelsCases },
  'glyph-constraints': { file: glyphConstraintsFile, expected: glyphConstraintsCases },
  sprites: { file: spritesFile, expected: spritesCases },
  'displayed-pixels-fixture': {
    file: displayedPixelsFixtureFile,
    expected: displayedPixelsFixtureCases,
  },
  'canvas-scroll': { file: canvasScrollFile, expected: canvasScrollCases },
  'pixel-damage': { file: pixelDamageFile, expected: pixelDamageCases },
  'stamp-cache': { file: stampCacheFile, expected: stampCacheCases },
  'canvas-rasterizer': { file: canvasRasterizerFile, expected: canvasRasterizerCases },
  'font-geometry': { file: fontGeometryFile, expected: fontGeometryCases },
  'font-fixture': { file: fontFixtureFile, expected: fontFixtureCases },
  'module-mock': { file: moduleMockFile, expected: moduleMockCases },
  history: { file: historyFile, expected: historyCases },
  'readline-layout': { file: readlineLayoutFile, expected: readlineLayoutCases },
  'write-queue': { file: writeQueueFile, expected: writeQueueCases },
  presentation: { file: presentationFile, expected: presentationCases },
  'scrollbar-async': { file: scrollbarAsyncFile, expected: scrollbarAsyncCases },
  synthetic: { file: frameworkStageFile, expected: frameworkStageCases },
  measurement: { file: measurementFile, expected: measurementCases },
  'font-resources': { file: fontResourcesFile, expected: fontResourcesCases },
  'bulk-snapshot': { file: bulkSnapshotFile, expected: bulkSnapshotCases },
  viewport: { file: viewportFile, expected: viewportCases },
}

export function nativeStage(stage: NativeStage): NativeStageSource {
  return nativeStageSources[stage]
}
