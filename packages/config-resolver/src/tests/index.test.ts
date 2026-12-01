import { describe, expect, it } from 'vitest'

import * as resolverEntry from '../index.js'

describe('config resolver entry point', () => {
  it('exports only the zero-argument host function at runtime', () => {
    expect(Object.keys(resolverEntry)).toEqual(['resolveGhosttyConfigAppearance'])
    expect(resolverEntry.resolveGhosttyConfigAppearance).toHaveLength(0)
  })
})
