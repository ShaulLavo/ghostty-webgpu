/** How one of our measurements compares with the other terminals. */
export const Verdict = {
  win: 'win',
  even: 'even',
  loss: 'loss',
} as const
export type Verdict = (typeof Verdict)[keyof typeof Verdict]
