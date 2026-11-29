import { dirname, join } from 'node:path'
import { BuildFailure } from './identity'
import type { BuildWorkspace } from './workspace'

export function observeLinkArgv(work: BuildWorkspace, output: string): readonly string[] {
  // Zig links in-process on Darwin, so observe the build-exe driver.
  const lines = output.split('\n').map((line) => line.trim())
  const candidates: (readonly string[])[] = []
  for (const line of lines) {
    if (!line.startsWith(`${work.zig} `) || !line.includes(`--name ${work.dialect.executable} `))
      continue
    const argv = tokenizeCommand(line)
    if (isHelperLinkDriver(work, argv)) candidates.push(argv)
  }

  const [candidate] = candidates
  if (!candidate || candidates.length !== 1) {
    throw new BuildFailure('exact link driver command was not observed')
  }
  return candidate
}

function isHelperLinkDriver(work: BuildWorkspace, argv: readonly string[]): boolean {
  if (argv[0] !== work.zig || argv[1] !== 'build-exe') return false
  if (argv.some((argument) => argument.startsWith('@'))) return false
  if (!hasSingleOption(argv, '--name', work.dialect.executable)) return false
  if (argv.filter((argument) => argument === '--listen=-').length !== 1) return false
  if (argv.at(-1) !== '--listen=-') return false
  if (!hasSingleOption(argv, '--zig-lib-dir', `${join(dirname(work.zig), 'lib')}/`)) return false
  if (argv.filter((argument) => argument === '-fincremental').length !== 1) return false
  return hasFixedGeneratedModules(work, argv)
}

function hasSingleOption(argv: readonly string[], option: string, value: string): boolean {
  const index = argv.indexOf(option)
  return index >= 0 && index === argv.lastIndexOf(option) && argv[index + 1] === value
}

function hasFixedGeneratedModules(work: BuildWorkspace, argv: readonly string[]): boolean {
  for (const module of work.generatedModules) {
    const prefix = `-M${module.name}=`
    const matches = argv.filter((argument) => argument.startsWith(prefix))
    if (matches.length !== 1 || matches[0] !== `${prefix}${module.path}`) return false
  }
  for (const module of work.excludedGeneratedModules) {
    if (argv.some((argument) => argument.startsWith(`-M${module.name}=`))) return false
  }
  return true
}

export function assertNoGeneratedProducerCommands(output: string): void {
  for (const line of output.split('\n')) {
    if (line.includes('--name helpgen') || hasCommandPath(line, 'helpgen')) {
      throw new BuildFailure('generated input producer ran during final build')
    }
    if (!line.includes(' translate-c ') && !hasCommandPath(line, 'translate-c')) continue
    if (hasCommandPath(line, 'hb_c.h') || hasCommandPath(line, 'wuffs_c.h')) {
      throw new BuildFailure('generated input producer ran during final build')
    }
  }
}

function hasCommandPath(line: string, basename: string): boolean {
  return line.endsWith(`/${basename}`) || line.includes(`/${basename} `)
}

function tokenizeCommand(command: string): readonly string[] {
  const values: string[] = []
  let current = ''
  let quote = ''
  let wordStarted = false
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index]!
    if (quote && character === quote) {
      quote = ''
      continue
    }
    if (!quote && character === '"') {
      quote = character
      wordStarted = true
      continue
    }
    if (!quote && character === "'") throw new BuildFailure('invalid link command quote')
    if (!quote && (character === ' ' || character === '\t')) {
      if (wordStarted) values.push(current)
      current = ''
      wordStarted = false
      continue
    }
    if (character === '\\') {
      if (quote !== '"') throw new BuildFailure('invalid link command escape')
      index += 1
      if (index >= command.length) throw new BuildFailure('invalid link command escape')
      current += decodedPrintableEscape(command[index]!)
      wordStarted = true
      continue
    }
    current += character
    wordStarted = true
  }
  if (quote) throw new BuildFailure('unterminated link command quote')
  if (wordStarted) values.push(current)
  if (values.length === 0) throw new BuildFailure('empty link command')
  return values
}

function decodedPrintableEscape(character: string): string {
  if (['!', '"', '$', '\\', '`'].includes(character)) return character
  throw new BuildFailure('unsupported link command escape')
}
