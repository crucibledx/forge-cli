import {describe, expect, it} from 'bun:test'
import {parse} from 'yaml'

import type {ProjectConfig} from '@domain/config/types'
import type {PluginConfig} from '@domain/plugins'

import {configWithPlugin} from './plugin-entry'

const plugin: PluginConfig = {
  name: 'hello',
  source: {type: 'git', url: 'git@github.com:acme/plugins.git', path: 'plugins/hello', ref: 'main'},
}
const config = (text: string): ProjectConfig => {
  const parsed = parse(text) as ProjectConfig
  return {...parsed, plugins: [...(parsed.plugins ?? []), plugin]}
}
const edit = (text: string) => configWithPlugin(Buffer.from(text), config(text), plugin).toString()

describe('configWithPlugin', () => {
  it('appends to an existing plugins list and keeps comments and key order', () => {
    const text = [
      '# my config',
      'version: "1"',
      'harnesses:',
      '  - id: droid # the one I use',
      '    enabled: true',
      'sources: []',
      'plugins:',
      '  # pinned',
      '  - name: other',
      '    source: {type: local, path: ./other}',
      'lastSync: "2026-01-01T00:00:00.000Z"',
      '',
    ].join('\n')
    const edited = edit(text)
    expect(edited).toContain('# my config')
    expect(edited).toContain('# the one I use')
    expect(edited).toContain('# pinned')
    expect(edited).toContain(
      '  - name: hello\n    source: { type: git, url: git@github.com:acme/plugins.git, path: plugins/hello, ref: main }\n',
    )
    expect(Object.keys(parse(edited))).toEqual(['version', 'harnesses', 'sources', 'plugins', 'lastSync'])
    expect(parse(edited).plugins.map((entry: PluginConfig) => entry.name)).toEqual(['other', 'hello'])
  })

  it('adds the key when absent and turns an empty flow list into a block list', () => {
    for (const tail of ['', 'plugins: []\n', 'plugins:\n']) {
      const text = `# keep\nversion: "1"\nharnesses: []\nsources: []\n${tail}`
      const edited = edit(text)
      expect(edited).toContain('# keep')
      expect(edited).toContain('plugins:\n  - name: hello\n')
      expect(parse(edited).plugins).toEqual([plugin])
    }
  })

  it('falls back to the full serialization for a file it cannot edit in place', () => {
    for (const text of [
      '{version: "1", harnesses: [], sources: []}\n',
      'version: "1"\nplugins: none\n',
      ': bad: [\n',
    ]) {
      const parsed = (() => {
        try {
          return parse(text) as ProjectConfig
        } catch {
          return {version: '1', harnesses: [], sources: []} as unknown as ProjectConfig
        }
      })()
      const whole = {...parsed, plugins: [plugin]} as ProjectConfig
      const edited = configWithPlugin(Buffer.from(text), whole, plugin).toString()
      expect(parse(edited).plugins).toEqual([plugin])
      expect(edited).toStartWith('# ')
    }
    const missing = configWithPlugin(
      null,
      {version: '1', harnesses: [], sources: [], plugins: [plugin]} as never,
      plugin,
    )
    expect(parse(missing.toString()).plugins).toEqual([plugin])
  })
})
