import { describe, expect, it } from 'vitest'

import { canonicalObjectBytes, canonicalObjectSha256 } from '../canonicalize.js'
import { projectNativeAppearance } from '../projection.js'
import {
  GHOSTTY_CONFIG_DEGRADED_FEATURES,
  ResolverSchemaError,
  parseCanonicalNativePayload,
  validateNativeResolverPayload,
} from '../schema.js'
import type { NativeResolverPayload } from '../types.js'
import { canonicalNativePayload, nativePayload, nativeProfile, rgb } from './fixtures.js'

function clone<T>(value: T): T {
  return structuredClone(value)
}

describe('native resolver schema', () => {
  it('accepts only canonical strict native bytes', () => {
    const payload = nativePayload()
    expect(parseCanonicalNativePayload(canonicalNativePayload(payload))).toEqual(payload)
    const reordered = {
      upstreamRevision: payload.upstreamRevision,
      profiles: payload.profiles,
      nativeSchemaVersion: payload.nativeSchemaVersion,
      diagnosticCount: payload.diagnosticCount,
    }
    expect(() =>
      parseCanonicalNativePayload(Buffer.from(`${JSON.stringify(reordered)}\n`)),
    ).toThrow(ResolverSchemaError)
    expect(() =>
      parseCanonicalNativePayload(Buffer.from('{"nativeSchemaVersion":1}\n{}\n')),
    ).toThrow(ResolverSchemaError)
    expect(() => parseCanonicalNativePayload(Buffer.from([0xff]))).toThrow(ResolverSchemaError)
  })

  it('rejects duplicate keys even when JSON.parse would overwrite them', () => {
    const payload = canonicalNativePayload().toString('utf8')
    const duplicate = payload.replace(
      '"diagnosticCount":0',
      '"diagnosticCount":0,"diagnosticCount":0',
    )
    expect(() => parseCanonicalNativePayload(Buffer.from(duplicate))).toThrow(ResolverSchemaError)
  })

  it('rejects unknown keys and every bounded native shape violation', () => {
    const cases: ((value: Record<string, unknown>) => void)[] = [
      (value) => {
        value.extra = true
      },
      (value) => {
        value.diagnosticCount = 65_536
      },
      (value) => {
        value.nativeSchemaVersion = 2
      },
      (value) => {
        const payload = value as unknown as NativeResolverPayload
        ;(payload.profiles.light.palette as NativeResolverPayload['profiles']['light']['palette']) =
          payload.profiles.light.palette.slice(1)
      },
      (value) => {
        const payload = value as unknown as NativeResolverPayload
        ;(payload.profiles.light.background.r as number) = -1
      },
      (value) => {
        const payload = value as unknown as NativeResolverPayload
        ;(payload.profiles.light.minimumContrast as number) = Number.NaN
      },
      (value) => {
        const payload = value as unknown as NativeResolverPayload
        ;(payload.profiles.light.surface.backgroundOpacity as number) = 1.01
      },
      (value) => {
        const payload = value as unknown as NativeResolverPayload
        ;(payload.profiles.light.cursorColor as { kind: string }).kind = 'hex'
      },
    ]
    for (const mutate of cases) {
      const value = clone(nativePayload()) as unknown as Record<string, unknown>
      mutate(value)
      expect(() => validateNativeResolverPayload(value)).toThrow(ResolverSchemaError)
    }
  })

  it('accepts every inclusive native numeric boundary', () => {
    const low = nativeProfile({
      background: rgb(0, 0, 0),
      minimumContrast: 1,
      surface: {
        backgroundBlur: { kind: 'radius', value: 0 },
        backgroundOpacity: 0,
        backgroundOpacityCells: false,
      },
    })
    const high = nativeProfile({
      background: rgb(255, 255, 255),
      minimumContrast: 21,
      surface: {
        backgroundBlur: { kind: 'radius', value: 255 },
        backgroundOpacity: 1,
        backgroundOpacityCells: true,
      },
    })
    const payload = nativePayload({ dark: high, light: low }) as unknown as Record<string, unknown>
    payload.diagnosticCount = 65_535
    expect(validateNativeResolverPayload(payload)).toBeDefined()
    payload.diagnosticCount = 0
    expect(validateNativeResolverPayload(payload)).toBeDefined()
  })

  it('rejects every exclusive native numeric boundary and invalid palette length', () => {
    const cases: ((value: NativeResolverPayload) => void)[] = [
      (value) => void ((value.diagnosticCount as number) = -1),
      (value) => void ((value.diagnosticCount as number) = 65_536),
      (value) => void ((value.diagnosticCount as number) = 0.5),
      (value) => void ((value.profiles.light.background.r as number) = -1),
      (value) => void ((value.profiles.light.background.r as number) = 256),
      (value) => void ((value.profiles.light.background.r as number) = 0.5),
      (value) => void ((value.profiles.light.minimumContrast as number) = 0.999),
      (value) => void ((value.profiles.light.minimumContrast as number) = 21.001),
      (value) => void ((value.profiles.light.minimumContrast as number) = Number.NaN),
      (value) => void ((value.profiles.light.surface.backgroundOpacity as number) = -0.001),
      (value) => void ((value.profiles.light.surface.backgroundOpacity as number) = 1.001),
      (value) => void ((value.profiles.light.surface.backgroundOpacity as number) = Infinity),
      (value) => {
        const blur = value.profiles.light.surface.backgroundBlur as { value: number }
        blur.value = -1
      },
      (value) => {
        const blur = value.profiles.light.surface.backgroundBlur as { value: number }
        blur.value = 256
      },
      (value) => {
        const blur = value.profiles.light.surface.backgroundBlur as { value: number }
        blur.value = 1.5
      },
      (value) =>
        void ((value.profiles.light.palette as unknown[]) = value.profiles.light.palette.slice(1)),
      (value) =>
        void ((value.profiles.light.palette as unknown[]) = value.profiles.light.palette.concat([
          rgb(0, 0, 0),
        ])),
    ]
    for (const mutate of cases) {
      const payload = clone(
        nativePayload({
          dark: nativeProfile({
            surface: {
              backgroundBlur: { kind: 'radius', value: 20 },
              backgroundOpacity: 1,
              backgroundOpacityCells: false,
            },
          }),
          light: nativeProfile({
            surface: {
              backgroundBlur: { kind: 'radius', value: 20 },
              backgroundOpacity: 1,
              backgroundOpacityCells: false,
            },
          }),
        }),
      )
      mutate(payload)
      expect(() => validateNativeResolverPayload(payload)).toThrow(ResolverSchemaError)
    }
  })

  it('rejects unknown keys recursively throughout the native document', () => {
    const mutations: ((value: NativeResolverPayload) => void)[] = [
      (value) => void ((value.profiles as unknown as Record<string, unknown>).extra = true),
      (value) => void ((value.profiles.light as unknown as Record<string, unknown>).extra = true),
      (value) =>
        void ((value.profiles.light.background as unknown as Record<string, unknown>).extra = true),
      (value) =>
        void ((value.profiles.light.cursorColor as unknown as Record<string, unknown>).extra =
          true),
      (value) =>
        void ((value.profiles.light.surface as unknown as Record<string, unknown>).extra = true),
      (value) =>
        void ((value.profiles.light.palette[0] as unknown as Record<string, unknown>).extra = true),
    ]
    for (const mutate of mutations) {
      const payload = clone(nativePayload())
      mutate(payload)
      expect(() => validateNativeResolverPayload(payload)).toThrow(ResolverSchemaError)
    }
  })
})

describe('projected public appearance contract', () => {
  it('binds the complete projected output to its canonical preimage SHA-256 revision', () => {
    const appearance = projectNativeAppearance(nativePayload())
    expect(Object.keys(appearance).sort()).toEqual([
      'diagnosticCount',
      'profiles',
      'revision',
      'schemaVersion',
      'upstreamRevision',
    ])
    expect(appearance.revision).toMatch(/^[0-9a-f]{64}$/)
    const expectedRevision = canonicalObjectSha256({
      diagnosticCount: appearance.diagnosticCount,
      profiles: appearance.profiles,
      schemaVersion: appearance.schemaVersion,
      upstreamRevision: appearance.upstreamRevision,
    })
    expect(appearance.revision).toBe(expectedRevision)
    expect(appearance.profiles.light.fidelity).toBe('exact')
    expect(appearance.profiles.light.degradedFeatures).toEqual([])
    expect(GHOSTTY_CONFIG_DEGRADED_FEATURES).toContain('display-p3')
  })

  it('does not accept a noncanonical native payload after reserialization', () => {
    const payload = nativePayload()
    const reordered = Buffer.from(
      `${JSON.stringify({
        upstreamRevision: payload.upstreamRevision,
        profiles: payload.profiles,
        nativeSchemaVersion: payload.nativeSchemaVersion,
        diagnosticCount: payload.diagnosticCount,
      })}\n`,
    )
    expect(reordered.equals(canonicalObjectBytes(payload))).toBe(false)
    expect(() => parseCanonicalNativePayload(reordered)).toThrow(ResolverSchemaError)
  })
})
