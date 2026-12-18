const message =
  'Leaving this loop releases the stream reader, which can freeze the page in Safari. Use getReader() and read().'

/** Oxlint plugin: https://bugs.webkit.org/show_bug.cgi?id=326046 */
export default {
  meta: { name: 'streams' },
  rules: {
    'no-for-await': {
      create: (context: { report(problem: { node: unknown; message: string }): void }) => ({
        'ForOfStatement[await=true]': (node: unknown) => context.report({ node, message }),
      }),
    },
  },
}
