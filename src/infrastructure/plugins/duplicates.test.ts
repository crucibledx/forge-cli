import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {useTmpDir} from '@e2e/framework'

import {findDuplicatePlugins} from './duplicates'

const getDir = useTmpDir('forge-duplicate-plugins')

async function settings(text: string): Promise<string> {
  const dir = getDir()
  await mkdir(dir, {recursive: true})
  const path = join(dir, 'settings.json')
  await writeFile(path, text)
  return path
}

describe('findDuplicatePlugins', () => {
  it('names a plugin already enabled from another marketplace', async () => {
    const path = await settings(
      [
        '\uFEFF{',
        '  // installed from the marketplace by hand',
        '  "enabledPlugins": {',
        '    "crucible-loop@factory-loop": true,',
        '    "other@factory-loop": true,',
        '    "hello@factory-loop": false,',
        '    "crucible-loop@crucible-forge-user": true,',
        '  },',
        '}',
      ].join('\n'),
    )
    expect(await findDuplicatePlugins(path, ['crucible-loop', 'hello'], 'crucible-forge-user')).toEqual([
      {plugin: 'crucible-loop', enabledKey: 'crucible-loop@factory-loop'},
    ])
  })

  it.each([
    ['a missing file', null],
    ['an unparsable file', '{"enabledPlugins": {'],
    ['no enabledPlugins', '{"model": "x"}'],
    ['a key without a marketplace', '{"enabledPlugins": {"crucible-loop": true}}'],
  ])('finds nothing in %s', async (_, text) => {
    const path = text === null ? join(getDir(), 'missing.json') : await settings(text)
    expect(await findDuplicatePlugins(path, ['crucible-loop'], 'crucible-forge-user')).toEqual([])
  })
})
