import { chmodSync, copyFileSync, cpSync, lstatSync, realpathSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  hashExternalTree,
  PROOF_UPSTREAM_REVISION,
  PROOF_ZIG_VERSION,
  type ProofAcquisition,
  type ProofInputRecord,
  type ProofRunner,
  type ProofToolRecord,
} from '../proof-contract'
import { assertPinnedUpstream, type UpstreamAudit } from '../upstream-audit'
import {
  assertIdentity,
  BuildFailure,
  canonicalJson,
  fileIdentity,
  lstatExists,
  recordOrder,
  requiredEnvironment,
  run,
  type FileIdentity,
} from './identity'
import type { BuildWorkspace } from './workspace'

export function assertZigVersion(zig: string, expected: FileIdentity): void {
  assertIdentity(fileIdentity(zig), expected, 'Zig tool')
  if (run(zig, ['version']).trim() !== PROOF_ZIG_VERSION) {
    throw new BuildFailure('Zig version mismatch')
  }
  assertIdentity(fileIdentity(zig), expected, 'Zig tool')
}

export function assertFixedZig(
  source: string,
  fixed: string,
  expected: FileIdentity,
  expectedLib: FileIdentity,
): void {
  if (!lstatSync(fixed).isFile()) throw new BuildFailure('fixed Zig tool is not a regular file')
  assertIdentity(fileIdentity(source), expected, 'source Zig tool')
  assertIdentity(fileIdentity(fixed), expected, 'fixed Zig tool')
  const sourceLib = hashExternalTree(zigLibRoot(source))
  const fixedLib = hashExternalTree(zigLibRoot(fixed))
  assertIdentity(sourceLib, expectedLib, 'source Zig lib tree')
  assertIdentity(fixedLib, expectedLib, 'fixed Zig lib tree')
}

export function materializeFixedZig(source: string, fixed: string): void {
  copyFileSync(source, fixed)
  chmodSync(fixed, 0o755)
  cpSync(zigLibRoot(source), join(dirname(fixed), 'lib'), {
    recursive: true,
    errorOnExist: true,
    force: false,
    verbatimSymlinks: true,
  })
}

export function materializeFixedUpstream(
  source: string,
  fixed: string,
  expected: UpstreamAudit,
): void {
  run('git', ['clone', '--quiet', '--no-checkout', '--no-hardlinks', source, fixed])
  run('git', ['-C', fixed, 'checkout', '--quiet', '--detach', PROOF_UPSTREAM_REVISION])
  assertFixedUpstream(fixed, expected)
}

export function assertFixedUpstream(fixed: string, expected: UpstreamAudit): void {
  const actual = assertPinnedUpstream(fixed)
  if (canonicalJson(actual) !== canonicalJson(expected)) {
    throw new BuildFailure('fixed upstream identity mismatch')
  }
}

export function assertUpstreamClean(upstream: string): void {
  if (run('git', ['-C', upstream, 'status', '--short']).length !== 0) {
    throw new BuildFailure('upstream checkout is dirty')
  }
  run('git', ['-C', upstream, 'diff', '--exit-code'])
}

export function runnerRecord(work: BuildWorkspace): ProofRunner & { readonly label: string } {
  return {
    os: work.darwin ? 'darwin' : 'linux',
    arch: work.target.endsWith('arm64') ? 'arm64' : 'x64',
    image: requiredEnvironment('ImageOS'),
    imageVersion: requiredEnvironment('ImageVersion'),
    label: requiredEnvironment(`${work.dialect.kind.toUpperCase()}_RUNNER_LABEL`),
  }
}

export function toolRecords(work: BuildWorkspace, strip: FileIdentity): readonly ProofToolRecord[] {
  const zig = fileIdentity(work.zig)
  const download = work.zigArchive
  const records: ProofToolRecord[] = [
    {
      role: 'linker',
      name: 'zig-integrated-linker',
      version: PROOF_ZIG_VERSION,
      ...zig,
      acquisition: download,
    },
    {
      role: 'strip',
      name: 'system-strip',
      version: stripVersion(work.darwin),
      ...strip,
      acquisition: runnerAcquisition('/usr/bin/strip'),
    },
    { role: 'zig', name: 'zig', version: PROOF_ZIG_VERSION, ...zig, acquisition: download },
  ]
  records.push(sdkOrSysrootRecord(work))
  return records.sort(recordOrder)
}

function sdkOrSysrootRecord(work: BuildWorkspace): ProofToolRecord {
  if (!work.darwin) {
    const zigLib = hashExternalTree(zigLibRoot(work.zig))
    return {
      role: 'sdk-or-sysroot',
      name: 'zig-bundled-lib-tree',
      version: PROOF_ZIG_VERSION,
      bytes: zigLib.bytes,
      sha256: zigLib.sha256,
      acquisition: work.zigArchive,
    }
  }
  const sdk = run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path']).trim()
  const settingsPath = join(sdk, 'SDKSettings.json')
  const settings = fileIdentity(settingsPath)
  const identity = hashExternalTree(sdk)
  const xcode = run('/usr/bin/xcodebuild', ['-version']).trim().split('\n')
  const sdkVersion = run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version']).trim()
  return {
    role: 'sdk-or-sysroot',
    name: 'macos-sdk-tree',
    version: sdkVersion,
    bytes: identity.bytes,
    sha256: identity.sha256,
    acquisition: {
      ...runnerAcquisition(sdk, 'external-tree-v1'),
      macosSdk: {
        xcodeVersion: xcodeField(work, xcode[0], 'Xcode '),
        xcodeBuild: xcodeField(work, xcode[1], 'Build version '),
        sdkVersion,
        sdkBuild: sdkBuild(),
        sdkSettingsSha256: settings.sha256,
      },
    },
  }
}

export function requiredToolRecord(
  tools: readonly ProofToolRecord[],
  role: ProofToolRecord['role'],
  label: string,
): ProofToolRecord {
  const matches = tools.filter((tool) => tool.role === role)
  const [match] = matches
  if (matches.length !== 1 || !match) throw new BuildFailure(`${label} tool identity is not unique`)
  return match
}

export function assertDarwinSdkTool(work: BuildWorkspace, expected: ProofToolRecord): void {
  if (!work.darwin) return
  const actual = sdkOrSysrootRecord(work)
  if (canonicalJson(actual) !== canonicalJson(expected)) {
    throw new BuildFailure(
      `macOS SDK identity changed during the ${work.dialect.kind === 'native' ? 'native build' : 'proof'}`,
    )
  }
}

function sdkBuild(): string {
  const version = run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-build-version']).trim()
  if (!version) throw new BuildFailure('SDK build is unavailable')
  return version
}

function xcodeField(work: BuildWorkspace, line: string | undefined, prefix: string): string {
  const value = line ?? ''
  if (work.dialect.kind === 'native' && value.startsWith(prefix)) return value.slice(prefix.length)
  return value
}

function runnerAcquisition(
  path: string,
  contentKind: 'external-tree-v1' | 'file' = 'file',
): Extract<ProofAcquisition, { readonly kind: 'runner-component' }> {
  return {
    kind: 'runner-component',
    runnerImage: requiredEnvironment('ImageOS'),
    runnerImageVersion: requiredEnvironment('ImageVersion'),
    path,
    contentKind,
  }
}

export function zigLibRoot(zig: string): string {
  const root = join(dirname(realpathSync(zig)), 'lib')
  if (!lstatExists(root) || !statSync(root).isDirectory()) {
    throw new BuildFailure('Zig lib tree is unavailable')
  }
  return root
}

export const ZIG_LIB_INPUT_ID = 'zig-bundled-lib-tree'

export function zigLibInput(work: BuildWorkspace, zig: string): ProofInputRecord {
  const identity = hashExternalTree(zigLibRoot(zig))
  return {
    role: 'generated-resource-source',
    id: ZIG_LIB_INPUT_ID,
    bytes: identity.bytes,
    sha256: identity.sha256,
    acquisition: work.zigArchive,
  }
}

function stripVersion(darwin: boolean): string {
  if (darwin) {
    return run('/usr/bin/xcodebuild', ['-version']).trim().replaceAll('\n', ' ').slice(0, 256)
  }
  const output = run('/usr/bin/strip', ['--version']).trim().split('\n')[0]
  if (!output) throw new BuildFailure('tool version is unavailable')
  return output.slice(0, 256)
}
