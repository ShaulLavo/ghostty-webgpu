import { describe, expect, expectTypeOf, it } from 'vitest'
import * as abi from '@ghostty-webgpu/shader-abi'
import {
  createShaderAddon,
  FULLSCREEN_VERTEX_GLSL,
  FULLSCREEN_VERTEX_WGSL,
  packShaderUniforms,
  SHADER_SCHEMA_VERSION,
  SHADER_UNIFORM_BYTE_LENGTH,
  SHADER_UNIFORM_FIELDS,
  SHADER_UNIFORM_LAYOUT,
  type CompiledGhosttyShader,
  type CompiledShader,
} from '../index.js'
import { FrameSchedule } from '../frame-schedule.js'
import { UniformState } from '../terminal-uniforms.js'

it('accepts full compiler objects structurally and one-language artifacts', () => {
  const full: CompiledGhosttyShader = {
    schemaVersion: SHADER_SCHEMA_VERSION,
    uniformLayout: SHADER_UNIFORM_LAYOUT,
    wgsl: 'compiled wgsl',
    glsl: 'compiled glsl',
    entryPoint: 'main',
    webgl: { uniformBlock: null, channel0: null },
  }
  expectTypeOf(full).toExtend<CompiledShader>()
  expect(createShaderAddon(full).name).toBe('@ghostty-webgpu/shaders')
  expect(createShaderAddon({ wgsl: 'compiled' }).name).toBe('@ghostty-webgpu/shaders')
  expect(createShaderAddon({ glsl: 'compiled' }).name).toBe('@ghostty-webgpu/shaders')
  expect(() => createShaderAddon({ wgsl: '' })).toThrow('must contain WGSL or GLSL')
  expect(() => {
    // @ts-expect-error a supplied schema version must match the ABI
    createShaderAddon({ wgsl: 'compiled', schemaVersion: 2 })
  }).toThrow('schema version 1')
  expect(() => {
    // @ts-expect-error a supplied uniform layout must match the ABI
    createShaderAddon({ glsl: 'compiled', uniformLayout: 'ghostty-v2' })
  }).toThrow('ghostty-v1 uniform layout')
  // @ts-expect-error source text is not a compiled artifact
  expect(() => createShaderAddon('shader')).toThrow('compiled WGSL or GLSL shader object')
})

it('re-exports the shared ABI', () => {
  expect(packShaderUniforms).toBe(abi.packShaderUniforms)
  expect(SHADER_UNIFORM_FIELDS).toBe(abi.SHADER_UNIFORM_FIELDS)
  expect(SHADER_UNIFORM_BYTE_LENGTH).toBe(abi.SHADER_UNIFORM_BYTE_LENGTH)
  expect(SHADER_SCHEMA_VERSION).toBe(abi.SHADER_SCHEMA_VERSION)
  expect(SHADER_UNIFORM_LAYOUT).toBe(abi.SHADER_UNIFORM_LAYOUT)
  expect(FULLSCREEN_VERTEX_GLSL).toBe(abi.FULLSCREEN_VERTEX_GLSL)
  expect(FULLSCREEN_VERTEX_WGSL).toBe(abi.FULLSCREEN_VERTEX_WGSL)
})

describe('frame pacing', () => {
  it('retains elapsed time and the latest dirty frame while a submission is unfinished', () => {
    const frames = new FrameSchedule()
    frames.setActive(true, 0)
    frames.draw(10, () => true)
    const seen: number[] = []
    frames.draw(20, () => false)
    frames.invalidate()
    frames.draw(90, (frame) => {
      seen.push(frame.time, frame.delta, frame.frame)
      return true
    })
    expect(seen).toEqual([0.09, 0.08, 1])
  })
  it('freezes effect time while allowing changed terminal state to redraw', () => {
    const frames = new FrameSchedule()
    frames.setActive(true, 0)
    frames.draw(100, () => true)
    frames.setActive(false, 100)
    expect(frames.pending).toBe(false)
    frames.invalidate()
    frames.draw(10000, (frame) => {
      expect(frame.time).toBe(0.1)
      expect(frame.delta).toBe(0)
      return true
    })
    frames.setActive(true, 10000)
    expect(frames.timeAt(10100)).toBe(0.2)
  })
})

it('keeps pointer release signs and previous cursor style/color', () => {
  const state = new UniformState()
  state.pointer('pointerdown', 20, 30)
  state.pointer('pointermove', 25, 35)
  state.pointer('pointerup', 25, 35)
  state.pointer('pointermove', 40, 50)
  expect(state.mouse).toEqual([40, 50, -20, -30])
  state.update([1, 2, 3, 4], [1, 0, 0, 1], 2, 1)
  state.update([5, 6, 7, 8], [0, 0, 1, 1], 3, 2)
  expect(state.previous).toEqual([1, 2, 3, 4])
  expect(state.previousStyle).toBe(2)
  expect(state.previousColor).toEqual([1, 0, 0, 1])
})
