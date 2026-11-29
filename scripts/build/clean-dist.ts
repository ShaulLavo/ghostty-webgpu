import { rm } from 'node:fs/promises'
import { join } from 'node:path'

const projectRoot = join(import.meta.dirname, '../..')

await rm(join(projectRoot, 'dist'), { force: true, recursive: true })
