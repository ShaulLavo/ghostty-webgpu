import { expect, it } from 'vitest'
import { packShaderUniforms, SHADER_UNIFORM_BYTE_LENGTH, SHADER_UNIFORM_FIELDS } from '../index.js'

it('uses the ghostty-v1 std140 field offsets, counts, and strides', () => {
  expect(SHADER_UNIFORM_BYTE_LENGTH).toBe(4496)
  expect(
    SHADER_UNIFORM_FIELDS.map(({ name, type, offset, count, stride }) => [
      name,
      type,
      offset,
      count,
      stride,
    ]),
  ).toEqual([
    ['iResolution', 'vec3', 0, 1, 12],
    ['iTime', 'float', 12, 1, 4],
    ['iTimeDelta', 'float', 16, 1, 4],
    ['iFrameRate', 'float', 20, 1, 4],
    ['iFrame', 'int', 24, 1, 4],
    ['iChannelTime', 'float', 32, 4, 16],
    ['iChannelResolution', 'vec3', 96, 4, 16],
    ['iMouse', 'vec4', 160, 1, 16],
    ['iDate', 'vec4', 176, 1, 16],
    ['iSampleRate', 'float', 192, 1, 4],
    ['iCurrentCursor', 'vec4', 208, 1, 16],
    ['iPreviousCursor', 'vec4', 224, 1, 16],
    ['iCurrentCursorColor', 'vec4', 240, 1, 16],
    ['iPreviousCursorColor', 'vec4', 256, 1, 16],
    ['iCurrentCursorStyle', 'int', 272, 1, 4],
    ['iPreviousCursorStyle', 'int', 276, 1, 4],
    ['iCursorVisible', 'int', 280, 1, 4],
    ['iTimeCursorChange', 'float', 284, 1, 4],
    ['iTimeFocus', 'float', 288, 1, 4],
    ['iFocus', 'int', 292, 1, 4],
    ['iPalette', 'vec3', 304, 256, 16],
    ['iBackgroundColor', 'vec3', 4400, 1, 12],
    ['iForegroundColor', 'vec3', 4416, 1, 12],
    ['iCursorColor', 'vec3', 4432, 1, 12],
    ['iCursorText', 'vec3', 4448, 1, 12],
    ['iSelectionForegroundColor', 'vec3', 4464, 1, 12],
    ['iSelectionBackgroundColor', 'vec3', 4480, 1, 12],
  ])
})

it('packs scalar, vector, palette, and cursor values at their declared offsets', () => {
  const palette = Array.from({ length: 256 }, (_, index): readonly [number, number, number] => [
    index / 255,
    0.25,
    0.75,
  ])
  const view = new DataView(
    packShaderUniforms({
      iResolution: [1920, 1080, 1],
      iTime: 3.5,
      iFrame: 123,
      iChannelTime: [1, 2, 3, 4],
      iChannelResolution: [
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, 9],
        [10, 11, 12],
      ],
      iCurrentCursor: [10, 20, 8, 16],
      iFocus: 1,
      iPalette: palette,
      iForegroundColor: [0.2, 0.3, 0.4],
      iSelectionBackgroundColor: [0.6, 0.7, 0.8],
    }),
  )
  expect(view.getFloat32(0, true)).toBe(1920)
  expect(view.getFloat32(12, true)).toBe(3.5)
  expect(view.getInt32(24, true)).toBe(123)
  expect(view.getFloat32(32 + 3 * 16, true)).toBe(4)
  expect(view.getUint32(32 + 3 * 16 + 4, true)).toBe(0)
  expect(view.getFloat32(96 + 3 * 16 + 8, true)).toBe(12)
  expect(view.getFloat32(208 + 12, true)).toBe(16)
  expect(view.getInt32(292, true)).toBe(1)
  expect(view.getFloat32(304 + 255 * 16, true)).toBe(1)
  expect(view.getFloat32(304 + 255 * 16 + 8, true)).toBe(0.75)
  expect(view.getFloat32(4416 + 4, true)).toBeCloseTo(0.3)
  expect(view.getFloat32(4480 + 8, true)).toBeCloseTo(0.8)
  expect(view.getUint32(304 + 255 * 16 + 12, true)).toBe(0)
})

it('resets reused buffers and keeps predictable defaults', () => {
  const buffer = packShaderUniforms({ iTime: 42, iCursorVisible: 1 })
  expect(packShaderUniforms({}, buffer)).toBe(buffer)
  const view = new DataView(buffer)
  const actual = Array.from({ length: buffer.byteLength / 4 }, (_, index) =>
    view.getFloat32(index * 4, true),
  )
  expect(actual[2]).toBe(1)
  expect(actual.filter((value) => value !== 0)).toEqual([1])
})

it('rejects invalid values and incorrectly sized output buffers', () => {
  expect(() => packShaderUniforms({ iTime: Number.NaN })).toThrow('finite number')
  expect(() => packShaderUniforms({ iTime: 1e100 })).toThrow('32-bit float')
  expect(() => packShaderUniforms({ iFrame: 1.25 })).toThrow('32-bit integer')
  expect(() => packShaderUniforms({ iFrame: 2147483648 })).toThrow('32-bit integer')
  expect(() => packShaderUniforms({ iPalette: [] })).toThrow('256 entries')
  expect(() => Reflect.apply(packShaderUniforms, undefined, [{ iChannelTime: [1] }])).toThrow(
    '4 entries',
  )
  expect(() => packShaderUniforms({}, new ArrayBuffer(16))).toThrow('4496-byte')
  expect(() => Reflect.apply(packShaderUniforms, undefined, [{}, new Uint8Array(4496)])).toThrow(
    'ArrayBuffer',
  )
  expect(() => Reflect.apply(packShaderUniforms, undefined, [{ unknown: 1 }])).toThrow('Unknown')
  expect(() => Reflect.apply(packShaderUniforms, undefined, [{ iResolution: [1, 2] }])).toThrow(
    '3 numbers',
  )
  expect(() => Reflect.apply(packShaderUniforms, undefined, [null])).toThrow('must be an object')
})
