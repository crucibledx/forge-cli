import * as fsPromises from 'node:fs/promises'
import {join, sep} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {afterEach, expect, it, mock, spyOn} from 'bun:test'

import {setGlobalMode} from '@domain/scope'

import {runHealth} from '../health/handler'
import {runStatus} from '../status/handler'
import {runSyncWithDependencies} from '../sync/handler'

const {mkdir, readFile, rename, symlink, writeFile} = fsPromises
// Every confined read (createFileReader, readDiskContents) ends in this readFile; a module mock is the only way to see
// calls made through its named imports.
let reads: string[] | null = null
mock.module('node:fs/promises', () => ({
  ...fsPromises,
  readFile: (...args: Parameters<typeof readFile>) => {
    reads?.push(String(args[0]))
    return readFile(...args)
  },
}))

const dir = useTmpDir('codex-link-reads')
const FIXTURE = join(import.meta.dir, '..', '..', '..', '..', 'e2e', 'fixtures', 'loose', 'codex')
const reports = {
  writeReport: async () => {},
  rotate: async () => {},
  readLatest: async () => null,
  readHistory: async () => [],
  getReportDir: () => '',
}

afterEach(() => {
  setGlobalMode(false)
  process.exitCode = 0
})

it('0009-AC-6 sync, status and health read nothing through a link that replaced a delivered folder', async () => {
  const root = dir()
  const elsewhere = join(root, '..', `${root.split(sep).pop()}-moved`)
  await mkdir(join(root, '.crucible'), {recursive: true})
  await writeFile(
    join(root, '.crucible', 'forge.config.yaml'),
    [
      'version: "1"',
      'harnesses:',
      '  - id: codex',
      '    enabled: true',
      '  - id: claude-code',
      '    enabled: true',
      'sources:',
      '  - name: local',
      '    type: local',
      `    path: ${JSON.stringify(FIXTURE)}`,
      '',
    ].join('\n'),
  )
  const cwd = spyOn(process, 'cwd').mockReturnValue(root)
  const sync = () => runSyncWithDependencies({dryRun: false, verbose: false, silent: true}, {reports})
  try {
    expect(await sync()).not.toBeNull()
    const state = JSON.parse(await readFile(join(root, '.crucible', 'sync-state.json'), 'utf8'))
    expect(Object.keys(state.files).some((path) => path.startsWith('.agents/skills/'))).toBe(true)
    await rename(join(root, '.agents', 'skills'), elsewhere)
    await symlink(elsewhere, join(root, '.agents', 'skills'), process.platform === 'win32' ? 'junction' : 'dir')
    reads = []
    try {
      expect(await sync()).not.toBeNull()
      await runStatus({})
      await runHealth({})
      const real = await fsPromises.realpath(root)
      // Windows paths compare case-insensitively.
      const key = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path)
      const under = (...prefixes: string[]) =>
        reads!.filter((path) => prefixes.some((prefix) => key(path).startsWith(key(prefix))))
      expect(under(join(root, '.claude'), join(real, '.claude'))).not.toEqual([])
      expect(
        under(join(root, '.agents'), join(real, '.agents'), elsewhere, await fsPromises.realpath(elsewhere)),
      ).toEqual([])
    } finally {
      reads = null
    }
    expect(process.exitCode ?? 0).toBe(0)
  } finally {
    cwd.mockRestore()
  }
})
