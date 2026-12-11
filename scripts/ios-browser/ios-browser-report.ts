import type { Reporter, TestModule } from 'vitest/node'
import type { Json, VitestEnd } from '@waffle-os/runtime/testing/page-runner/framework'
import { errorJson } from '../ios-browser-records.ts'
import { FrameworkStatus } from './ios-browser-framework.ts'

function moduleErrors(module: TestModule): Json[] {
  const suites = Array.from(module.children.allSuites(), (suite) => suite.errors()).flat()
  const tests = Array.from(module.children.allTests(), (test) => test.result()).flatMap((result) =>
    result.state === FrameworkStatus.failed ? result.errors : [],
  )
  return module
    .errors()
    .concat(suites, tests)
    .map((error) => errorJson(error))
}

export function frameworkEndReporter(): { reporter: Reporter; endStatus: () => VitestEnd } {
  let end: VitestEnd | undefined
  return {
    reporter: {
      onTestRunEnd(modules, errors, reason) {
        if (
          reason === FrameworkStatus.passed &&
          errors.length === 0 &&
          modules.every((module) => module.ok())
        ) {
          end = { status: FrameworkStatus.passed }
          return
        }
        end = {
          status:
            reason === FrameworkStatus.interrupted
              ? FrameworkStatus.interrupted
              : FrameworkStatus.failed,
          errors: errors.map((error) => errorJson(error)).concat(modules.flatMap(moduleErrors)),
        }
      },
    },
    endStatus() {
      if (!end) throw new Error('No ordinary Vitest end event')
      return end
    },
  }
}
