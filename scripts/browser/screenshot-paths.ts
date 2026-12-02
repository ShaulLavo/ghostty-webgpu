import { parseSync, type CallExpression, type Expression, type ObjectExpression } from 'oxc-parser'

// Every saving browser-test screenshot goes through saveScreenshot (src/tests/artifacts.ts),
// which builds its destination under the gitignored repo-root .artifacts/ directory.
// Byte-pinned native iOS originals cannot change without re-pinning their stage, so they may
// keep their original inline path, but only as a literal that starts under .artifacts/.
export const screenshotHelperFile = 'src/tests/artifacts.ts'

const literalArtifactPath = /^(?:\.\.\/)*\.artifacts\/[^/]+$/

export function screenshotViolations(file: string, source: string, pinned: boolean): string[] {
  const { program, errors } = parseSync(file, source)
  if (errors.length > 0) return [`${file}: does not parse`]
  const violations: string[] = []
  visit(program, (call) => {
    const reason = savingCallReason(call, pinned)
    if (!reason) return
    const line = source.slice(0, call.start).split('\n').length
    violations.push(`${file}:${line}: ${reason}`)
  })
  return violations
}

function savingCallReason(call: CallExpression, pinned: boolean): string | undefined {
  const callee = call.callee
  if (callee.type !== 'MemberExpression' || callee.computed) return
  if (callee.property.type !== 'Identifier' || callee.property.name !== 'screenshot') return
  const [first] = call.arguments
  const options = first?.type === 'ObjectExpression' ? first : undefined
  if (options && literalFalse(property(options, 'save'))) return
  if (pinned && options && literalPath(property(options, 'path'))) return
  return 'saving screenshot must use saveScreenshot from src/tests/artifacts.ts'
}

function property(options: ObjectExpression, name: string): Expression | undefined {
  if (options.properties.some((item) => item.type === 'SpreadElement')) return undefined
  for (const item of options.properties) {
    if (item.type !== 'Property' || item.computed || item.shorthand) continue
    if (item.key.type === 'Identifier' && item.key.name === name) return item.value
  }
  return undefined
}

function literalFalse(node: Expression | undefined): boolean {
  return node?.type === 'Literal' && node.value === false
}

function literalPath(node: Expression | undefined): boolean {
  if (node?.type === 'Literal')
    return typeof node.value === 'string' && literalArtifactPath.test(node.value)
  if (node?.type !== 'TemplateLiteral') return false
  const text = node.quasis.map((quasi) => quasi.value.cooked ?? '').join('x')
  return literalArtifactPath.test(text)
}

function visit(node: unknown, onCall: (call: CallExpression) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) visit(item, onCall)
    return
  }
  if (!node || typeof node !== 'object') return
  if ((node as { type?: unknown }).type === 'CallExpression') onCall(node as CallExpression)
  for (const value of Object.values(node))
    if (value && typeof value === 'object') visit(value, onCall)
}
