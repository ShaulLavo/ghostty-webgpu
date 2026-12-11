import assert from 'node:assert/strict'
import { parseSync, type Expression, type Statement, type CallExpression } from 'oxc-parser'

type Value = string | number | boolean | undefined | Value[] | { [key: string]: Value }
type Binding = { kind: 'expression'; node: Expression } | { kind: 'value'; value: Value }
type Scope = ReadonlyMap<string, Binding>
export type SourceCase = { fullName: string; line: number; index: number; timeoutMs: number }

function value(node: Expression, scope: Scope): Value {
  if (node.type === 'TSAsExpression') return value(node.expression, scope)
  if (node.type === 'Literal') {
    assert(
      typeof node.value === 'string' ||
        typeof node.value === 'number' ||
        typeof node.value === 'boolean',
    )
    return node.value
  }
  if (node.type === 'Identifier') {
    if (node.name === 'undefined') return undefined
    const item = scope.get(node.name)
    assert(item, `Unknown source constant ${node.name}`)
    return item.kind === 'expression' ? value(item.node, scope) : item.value
  }
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    const operand = value(node.argument, scope)
    assert.equal(typeof operand, 'number')
    return -Number(operand)
  }
  if (node.type === 'ArrayExpression')
    return node.elements.map((item) => {
      assert(item && item.type !== 'SpreadElement')
      return value(item, scope)
    })
  if (node.type === 'ObjectExpression')
    return Object.fromEntries(
      node.properties.map((item) => {
        assert(item.type === 'Property' && !item.computed && item.key.type === 'Identifier')
        return [item.key.name, value(item.value, scope)]
      }),
    )
  if (node.type === 'TemplateLiteral')
    return node.quasis
      .map(
        (part, index) =>
          (part.value.cooked ?? '') +
          (node.expressions[index] ? scalarText(value(node.expressions[index], scope)) : ''),
      )
      .join('')
  throw new Error(`Unsupported source value ${node.type}`)
}

function table(node: Expression, scope: Scope): Value[] {
  const rows = value(node, scope)
  assert(Array.isArray(rows) && rows.length > 0, 'Expected a nonempty source table')
  return rows
}

function scalarText(item: Value | undefined): string {
  assert(typeof item !== 'object', 'Expected a scalar source value')
  return String(item)
}

function title(pattern: string, item: Value): string {
  if (item && typeof item === 'object' && !Array.isArray(item))
    return pattern.replace(/\$(\w+)/g, (_match, key: string) => {
      assert(Object.hasOwn(item, key), `Missing title field ${key}`)
      return scalarText(item[key])
    })
  const args = Array.isArray(item) ? item : [item]
  let index = 0
  const result = pattern.replace(/%s/g, () => scalarText(args[index++]))
  assert.equal(index, args.length, 'Unrecognized parameter title')
  return result
}

function testCall(call: CallExpression): { name: string; rows?: Expression } | undefined {
  if (call.callee.type === 'Identifier') {
    if (['it', 'test', 'describe'].includes(call.callee.name)) return { name: call.callee.name }
    return undefined
  }
  if (
    call.callee.type === 'MemberExpression' &&
    call.callee.object.type === 'Identifier' &&
    ['it', 'test', 'describe'].includes(call.callee.object.name)
  )
    throw new Error('Modified source registration')
  if (call.callee.type !== 'CallExpression') return undefined
  const each = call.callee
  assert(each.callee.type === 'MemberExpression' && !each.callee.computed)
  assert(
    each.callee.object.type === 'Identifier' &&
      ['it', 'describe'].includes(each.callee.object.name),
  )
  assert(
    each.callee.property.type === 'Identifier' &&
      ['each', 'for'].includes(each.callee.property.name),
  )
  assert.equal(each.arguments.length, 1)
  const rows = each.arguments[0]
  assert(rows && rows.type !== 'SpreadElement')
  return { name: each.callee.object.name, rows }
}

type Inventory = {
  scope: Map<string, Binding>
  prefix: string
  source: string
  cases: SourceCase[]
}

function collectCall(call: CallExpression, state: Inventory): void {
  const registration = testCall(call)
  if (!registration) return
  const [name, body, timeout] = call.arguments
  assert(name && name.type !== 'SpreadElement')
  const pattern = value(name, state.scope)
  assert(typeof pattern === 'string')
  assert(body?.type === 'ArrowFunctionExpression' && body.body.type === 'BlockStatement')
  assert(call.arguments.length === 2 || call.arguments.length === 3)
  if (registration.name === 'describe') {
    assert.equal(call.arguments.length, 2)
    const names = registration.rows
      ? table(registration.rows, state.scope).map((row) => title(pattern, row))
      : [pattern]
    collectDescriptions(body.body.body, names, state)
    return
  }
  let timeoutMs = 15000
  if (timeout) {
    assert(timeout.type === 'Literal' && typeof timeout.value === 'number')
    timeoutMs = timeout.value
  }
  assert(Number.isFinite(timeoutMs) && timeoutMs > 0)
  const names = registration.rows
    ? table(registration.rows, state.scope).map((row) => title(pattern, row))
    : [pattern]
  const line = state.source.slice(0, call.start).split('\n').length
  for (const fullName of names)
    state.cases.push({
      fullName: state.prefix + fullName,
      line,
      index: state.cases.filter((row) => row.line === line).length,
      timeoutMs,
    })
}

function collectDescriptions(
  statements: readonly Statement[],
  names: readonly string[],
  state: Inventory,
): void {
  for (const name of names)
    collect(statements, {
      ...state,
      scope: new Map(state.scope),
      prefix: state.prefix + name + ' > ',
    })
}

function collectLoop(
  statement: Extract<Statement, { type: 'ForOfStatement' }>,
  state: Inventory,
): void {
  assert(statement.left.type === 'VariableDeclaration' && statement.left.kind === 'const')
  assert.equal(statement.left.declarations.length, 1)
  const binding = statement.left.declarations[0]?.id
  assert(binding && statement.body.type === 'BlockStatement')
  for (const row of table(statement.right, state.scope)) {
    const scope = new Map(state.scope)
    bind(binding, row, scope)
    collect(statement.body.body, { ...state, scope })
  }
}

function bind(
  binding: import('oxc-parser').BindingPattern,
  row: Value,
  scope: Map<string, Binding>,
): void {
  if (binding.type === 'Identifier') {
    scope.set(binding.name, { kind: 'value', value: row })
    return
  }
  assert(binding.type === 'ArrayPattern' && Array.isArray(row))
  assert.equal(binding.elements.length, row.length)
  for (const [index, item] of binding.elements.entries()) {
    assert(item?.type === 'Identifier')
    scope.set(item.name, { kind: 'value', value: row[index] })
  }
}

function collect(statements: readonly Statement[], state: Inventory): void {
  for (const statement of statements) {
    if (statement.type === 'VariableDeclaration') {
      registerConstants(statement, state.scope)
      continue
    }
    if (statement.type === 'ForOfStatement') {
      collectLoop(statement, state)
      continue
    }
    if (statement.type === 'ExpressionStatement' && statement.expression.type === 'CallExpression')
      collectCall(statement.expression, state)
  }
}

function registerConstants(
  statement: Extract<Statement, { type: 'VariableDeclaration' }>,
  scope: Map<string, Binding>,
): void {
  for (const item of statement.declarations) {
    if (item.id.type === 'Identifier' && item.init)
      scope.set(item.id.name, { kind: 'expression', node: item.init })
  }
}

// Read registration syntax only. Never import originals, invoke hooks, or evaluate test bodies.
export function sourceInventory(file: string, source: string): SourceCase[] {
  const parsed = parseSync(file, source)
  assert.deepEqual(parsed.errors, [])
  const cases: SourceCase[] = []
  collect(parsed.program.body, { scope: new Map(), prefix: '', source, cases })
  return cases
}
