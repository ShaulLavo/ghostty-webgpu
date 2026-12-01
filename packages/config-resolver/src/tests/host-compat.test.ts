import { describe, expect, it, vi } from 'vitest'

import {
  hostSupportsCompatibility,
  normalizeVersion,
  selectResolverTarget,
  type NativeCompatibility,
} from '../host-compat.js'

describe('host selection and compatibility', () => {
  it('selects only the four supported runtime identities', () => {
    expect(selectResolverTarget('darwin', 'arm64')).toBe('darwin-arm64')
    expect(selectResolverTarget('darwin', 'x64')).toBe('darwin-x64')
    expect(selectResolverTarget('linux', 'arm64')).toBe('linux-arm64')
    expect(selectResolverTarget('linux', 'x64')).toBe('linux-x64')
    expect(selectResolverTarget('win32', 'x64')).toBeNull()
    expect(selectResolverTarget('linux', 'ia32')).toBeNull()
  })

  it('checks macOS minimum version and static Linux compatibility before spawn', () => {
    const darwin: NativeCompatibility = { minimumProductVersion: '13.0.0', os: 'darwin' }
    const macosVersion = vi.fn<() => string | null>(() => '13.0.0')
    expect(hostSupportsCompatibility(darwin, { macosVersion })).toBe(true)

    macosVersion.mockReturnValue('15.4')
    expect(hostSupportsCompatibility(darwin, { macosVersion })).toBe(true)

    macosVersion.mockReturnValue('12.9.9')
    expect(hostSupportsCompatibility(darwin, { macosVersion })).toBe(false)

    macosVersion.mockReturnValue(null)
    expect(hostSupportsCompatibility(darwin, { macosVersion })).toBe(false)

    const staticLinux: NativeCompatibility = { libc: 'none', os: 'linux' }
    expect(hostSupportsCompatibility(staticLinux, { macosVersion })).toBe(true)
  })

  it('normalizes canonical major.minor(.patch) versions and rejects trailing junk', () => {
    expect(normalizeVersion('13.0')).toBe('13.0.0')
    expect(normalizeVersion('13.0.1\n')).toBe('13.0.1')
    expect(normalizeVersion('13.0.0-beta')).toBeNull()
    expect(normalizeVersion('01.0.0')).toBeNull()
    expect(normalizeVersion('65536.0.0')).toBeNull()
  })
})
