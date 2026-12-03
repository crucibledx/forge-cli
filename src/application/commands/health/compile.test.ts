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

describe('compileHealth', () => {
  it('warns when forge resolves only to a Windows .cmd shim', async () => {
    const root = await rootWithLock(compiledLock)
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
