/**
 * E2E: config keys forge does not read (#104) are reported, not silently dropped.
 */

import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {buildConfigYaml, writeConfig, writeSourceTree} from '@e2e/fixtures'
import {runCommand, runSync, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-sync-ignored-keys')

const TARGETS = [
  'targets:',
  '  - harness: droid',
  '    source_glob: "droids/**"',
  '    destination: .factory/droids/',
  '',
].join('\n')

describe('forge sync — config keys forge does not read', () => {
  it('warns and names each ignored key, and syncs as if they were absent', async () => {
    const dir = getDir()
    const sourceDir = join(dir, 'source')
    await writeSourceTree(sourceDir, {skills: {'deploy.md': '# Deploy'}, droids: {'x.md': '# X'}})
    const base = buildConfigYaml({assistants: ['droid'], localSource: {path: sourceDir}})
    await writeConfig(dir, base + TARGETS + 'sync:\n  conflict_strategy: last-wins\n')

    const {exitCode, output} = await runSync(dir, ['--dry-run'])
    expect(exitCode).toBe(0)
    expect(output).toContain(
      'forge.config.yaml has keys forge does not read; they have no effect: targets, sync.conflict_strategy',
    )

    await writeConfig(dir, base)
    const plain = await runSync(dir, ['--dry-run'])
    expect(plain.exitCode).toBe(0)
    expect(plain.output).not.toContain('does not read')
    expect(output.slice(output.indexOf('\n', output.indexOf('does not read')) + 1)).toBe(plain.output)
  })

  it('names unread keys inside harnesses[] and sources[] entries as indexed paths (#149)', async () => {
    const dir = getDir()
    const sourceDir = join(dir, 'source')
    await writeSourceTree(sourceDir, {skills: {'deploy.md': '# Deploy'}})
    const config = [
      'version: "1"',
      'harnesses:',
      '  - id: droid',
      '    enabled: true',
      '    config:',
      '      skills_dir: .factory/skills',
      'sources:',
      '  - name: default',
      '    type: local',
      `    path: ${JSON.stringify(sourceDir)}`,
      '    includes: ["skills/**"]',
      '',
    ].join('\n')
    await writeConfig(dir, config)

    for (const command of ['sync', 'health']) {
      const {exitCode, output} = await runCommand(dir, command, command === 'sync' ? ['--dry-run'] : [])
      expect(exitCode).toBe(0)
      expect(output.replace(/\s+/g, ' ')).toContain('they have no effect: harnesses[0].config, sources[0].includes')
    }
  })

  it('forge health reports the ignored keys too', async () => {
    const dir = getDir()
    const sourceDir = join(dir, 'source')
    await writeSourceTree(sourceDir, {skills: {'deploy.md': '# Deploy'}})
    await writeConfig(dir, buildConfigYaml({assistants: ['droid'], localSource: {path: sourceDir}}) + TARGETS)

    const {exitCode, output} = await runCommand(dir, 'health', [])
    expect(exitCode).toBe(0)
    expect(output).toContain('they have no effect: targets')
  })
})
