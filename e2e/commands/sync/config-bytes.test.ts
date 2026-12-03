import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {expect, it} from 'bun:test'

import {command} from './safety/helpers'

const dir = useTmpDir('sync-config-bytes')
const HAND_WRITTEN = [
  '# Team forge config: keep this comment',
  "version: '1'",
  'sources:',
  '  - {name: team, type: local, path: upstream} # rules for every repo',
  'harnesses:',
  '  - id: claude-code',
  '    enabled: true',
  'sync: {keep_local: false}',
  '',
].join('\n')

it('sync changes only the lastSync line of a hand-written config, on apply and on a no-op', async () => {
  const root = dir()
  await mkdir(join(root, 'upstream/rules'), {recursive: true})
  await mkdir(join(root, '.crucible'), {recursive: true})
  await writeFile(join(root, 'upstream/rules/a.md'), 'rule')
  await writeFile(join(root, '.crucible/forge.config.yaml'), HAND_WRITTEN)
  for (let run = 0; run < 2; run++) {
    const result = await command(root)
    expect(result.exitCode).toBe(0)
    const state = JSON.parse(await readFile(join(root, '.crucible/sync-state.json'), 'utf8'))
    expect(await readFile(join(root, '.crucible/forge.config.yaml'), 'utf8')).toBe(
      `${HAND_WRITTEN}lastSync: ${state.lastSync}\n`,
    )
  }
  expect(await readFile(join(root, '.claude/rules/a.md'), 'utf8')).toBe('rule')
})
