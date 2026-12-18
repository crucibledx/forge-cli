import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {emptyPluginLock} from '@domain/plugins'
import {PLUGIN_LOCK_PATHS, serializePluginLock} from '@infrastructure/plugins'

import {compileHealth} from './compile'

const getDir = useTmpDir('forge-health-compile')

async function rootWithLock(text: string): Promise<string> {
  const root = getDir()
  const path = join(root, PLUGIN_LOCK_PATHS.project)
  await mkdir(dirname(path), {recursive: true})
  await writeFile(path, text)
  return root
}

const compiledLock = serializePluginLock({
  ...emptyPluginLock(),
  compile: {droid: {enabled: true, inputs: `sha256:${'0'.repeat(64)}`, compiler: 1}},
})

const guardianLock = serializePluginLock({
  ...JSON.parse(compiledLock),
  plugins: [
    {
      name: 'crucible-guardian-project',
      version: '1.0.0',
      source: {type: 'generated'},
      contentHash: '0'.repeat(64),
      outputs: {droid: '0'.repeat(64)},
    },
  ],
})

describe('compileHealth', () => {
  it('warns that forge is not on PATH only when a guardian is installed (spec 0005 §10)', async () => {
    const guarded = await rootWithLock(guardianLock)
    expect(await compileHealth({root: guarded, home: guarded, scope: 'project', which: () => null})).toEqual([
      expect.stringContaining('`forge` is not on PATH'),
    ])
    // An enabled compile alone delivers no guardian: the sync report says "guardian off".
    const compiled = await rootWithLock(compiledLock)
    expect(await compileHealth({root: compiled, home: compiled, scope: 'project', which: () => null})).toEqual([])
  })

  it('warns when forge resolves only to a Windows .cmd shim', async () => {
    const root = await rootWithLock(guardianLock)
    const warnings = await compileHealth({root, home: root, scope: 'project', which: () => 'C:\\npm\\forge.cmd'})
    expect(warnings).toEqual([expect.stringContaining('only as a shim (C:\\npm\\forge.cmd)')])
  })

  it('stays quiet when no harness has an enabled compile', async () => {
    const root = await rootWithLock(serializePluginLock(emptyPluginLock()))
    expect(await compileHealth({root, home: root, scope: 'project', which: () => null})).toEqual([])
  })

  it('reports an unreadable lock instead of failing', async () => {
    const root = await rootWithLock('{not json')
    const warnings = await compileHealth({root, home: root, scope: 'project'})
    expect(warnings).toEqual([expect.stringContaining('could not be read')])
  })
})
