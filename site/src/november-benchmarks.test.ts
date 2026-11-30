import { expect, test } from 'vitest'
import { novemberReceipts, novemberTabs } from './november-benchmarks'

test('computes November 2026 five-way headline receipts directly from results.json', () => {
  expect(novemberReceipts.pcCpu).toMatchObject({ wins: 26, even: 5, losses: 3, total: 34 })
  expect(novemberReceipts.pcCpu.median).toBeCloseTo(0.71, 2)

  expect(novemberReceipts.macCpu).toMatchObject({ wins: 24, even: 9, losses: 1, total: 34 })
  expect(novemberReceipts.macCpu.median).toBeCloseTo(0.77, 2)

  expect(novemberReceipts.macEnergy).toMatchObject({ wins: 20, even: 4, losses: 10, total: 34 })
  expect(novemberReceipts.bundle.oursKiB).toBeCloseTo(269.2, 1)
  expect(novemberReceipts.bundle.wraithFactor).toBeCloseTo(3.3, 1)
  expect(novemberReceipts.bundle.resttyFactor).toBeCloseTo(2.1, 1)
  expect(novemberReceipts.coldLoad).toEqual({
    pcUnthrottled: 80,
    macUnthrottled: 101,
    pcFast4g: 823,
    macFast4g: 861,
  })
})

test('populates all four interactive landing tabs with verified rows and honest losses', () => {
  expect(novemberTabs.map((tab) => tab.id)).toEqual(['pc-cpu', 'mac-cpu', 'mac-energy', 'bundle'])

  const energy = novemberTabs.find((tab) => tab.id === 'mac-energy')
  expect(energy?.kind).toBe('five-way')
  if (energy?.kind === 'five-way') {
    expect(energy.rows.some((row) => row.verdict === 'win')).toBe(true)
    expect(energy.rows.some((row) => row.verdict === 'loss')).toBe(true)
  }

  const bundle = novemberTabs.find((tab) => tab.id === 'bundle')
  expect(bundle?.kind).toBe('bundle')
  if (bundle?.kind === 'bundle') {
    expect(bundle.rows.map((row) => row.label)).toContain('Wraith 0.6.1')
    expect(bundle.rows.map((row) => row.label)).toContain('Restty 0.3')
    expect(bundle.rows.map((row) => row.label)).toContain('xterm.js 6.0')
    expect(bundle.rows.map((row) => row.label)).toContain('ghostty-web 0.4')
  }
})
