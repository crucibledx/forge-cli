import {describe, expect, it} from 'bun:test'

import {compileCorpusDocument, compileCorpusGolden, compileCorpusPackages} from '@e2e/fixtures/compile-corpus'

import {COMPILE_CONFIG_DEFAULTS} from '../config/types'
import type {PluginHarnessId} from '../plugins/types'
import {compile} from './compile'
import {COMPILE_SUPPORT} from './harness-data'
import {primaryFile, splitFrontmatter} from './link'
import type {DiagnosticCode} from './types'
import {DIAGNOSTIC_CODES as D} from './types'

const HARNESSES: PluginHarnessId[] = ['droid', 'claude-code']
const decoder = new TextDecoder()

/** The diagnostic (or status) that must accompany a change to each frontmatter key. */
const EDIT_EVIDENCE: Record<string, DiagnosticCode[] | 'deferred'> = {
  name: [D.NAME_ADDED],
  description: [D.DESCRIPTION_ADDED, D.DESCRIPTION_MINIFIED],
  when_to_use: [D.DESCRIPTION_MINIFIED],
  model: [D.MODEL_MAPPED],
  tools: [D.TOOLS_MAPPED],
  'disable-model-invocation': 'deferred',
}

/** Frontmatter text with the lines of the given top-level keys removed. */
function withoutKeys(text: string, keys: ReadonlySet<string>): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)
  if (!match) return ''
  const kept: string[] = []
  let skipping = false
  for (const line of match[1].split(/\r?\n/)) {
    const key = /^([^\s:#-][^:]*):/.exec(line)?.[1]
    if (key !== undefined) skipping = keys.has(key)
    if (!skipping) kept.push(line)
  }
  return kept.join('\n')
}

// Entries of a tools string: runs of anything but commas and parentheses, or whole parenthesized scopes.
const toolList = (value: unknown) =>
  (Array.isArray(value)
    ? value.map(String)
    : value === undefined
      ? []
      : (String(value).match(/(?:[^,()]|\([^)]*\))+/g) ?? [])
  )
    .map((tool) => tool.trim())
    .filter(Boolean)

describe('AC-9 normalize per harness on compile-corpus', () => {
  for (const harness of HARNESSES)
    it(`matches the ${harness} golden`, async () => {
      expect(await compileCorpusDocument(harness)).toEqual(await Bun.file(compileCorpusGolden(harness)).json())
    })

  it('adds no model, never widens tools, keeps bodies, and every edit is a targeted, reported frontmatter edit', async () => {
    const packages = await compileCorpusPackages()
    let edits = 0
    for (const [harness, minify] of HARNESSES.flatMap((each) => [false, true].map((on) => [each, on] as const))) {
      const tools = COMPILE_SUPPORT[harness]!.normalize.tools ?? {}
      const result = compile({packages, harness, scope: 'project', config: {...COMPILE_CONFIG_DEFAULTS, minify}})
      const rows = new Map(result.components.map((row) => [row.id, row]))
      result.packages.forEach(({pkg}, index) => {
        const plugin = pkg.manifest.name
        const emitted = new Map(pkg.components[harness].map((entry) => [`${entry.kind}/${entry.name}`, entry]))
        for (const before of packages[index].components[harness]) {
          const row = rows.get(`${plugin}/${before.kind}/${before.name}`)!
          const after = emitted.get(`${before.kind}/${before.name}`)
          if (!after) {
            // Left out of its plugin: an invalid component, or a Claude Code rule file emitted once.
            const once = before.kind === 'rule' && row.diagnostics.some((entry) => entry.code === D.DUPLICATE)
            expect(row.status === 'invalid' || (harness === 'claude-code' && once)).toBe(true)
            continue
          }
          expect(after.name).toBe(before.name)
          const [source, target] = [primaryFile(before), primaryFile(after)]
          if (!source || !target || source.content === target.content) continue
          const [was, now] = [splitFrontmatter(source.content), splitFrontmatter(target.content)]
          expect(now.body).toBe(was.body)
          if (was.data.model === undefined) expect(now.data.model).toBeUndefined()
          if (now.data.tools !== undefined) {
            const reachable = new Set(toolList(was.data.tools).map((tool) => tools[tool] ?? tool))
            for (const tool of toolList(now.data.tools)) expect(reachable.has(tool)).toBe(true)
          }
          const changed = new Set(
            Object.keys(now.data).filter((key) => JSON.stringify(now.data[key]) !== JSON.stringify(was.data[key])),
          )
          expect(changed.size).toBeGreaterThan(0)
          for (const key of changed) {
            const evidence = EDIT_EVIDENCE[key]
            if (evidence === 'deferred') expect(row.status).toBe('deferred')
            else expect(row.diagnostics.some((entry) => evidence.includes(entry.code))).toBe(true)
            edits++
          }
          expect(withoutKeys(decoder.decode(target.content), changed)).toBe(
            withoutKeys(decoder.decode(source.content), changed),
          )
        }
      })
    }
    expect(edits).toBeGreaterThan(5)
  })

  it('Claude Code normalize only warns: claude-port changes only by compile.minify and a missing description is a warning', async () => {
    const packages = await compileCorpusPackages()
    const port = (minify: boolean) => {
      const result = compile({
        packages,
        harness: 'claude-code',
        scope: 'project',
        config: {...COMPILE_CONFIG_DEFAULTS, minify},
      })
      const emitted = result.packages.find((entry) => entry.pkg.manifest.name === 'claude-port')!
      const source = packages.find((entry) => entry.manifest.name === 'claude-port')!
      const edited = emitted.pkg.components['claude-code'].filter(
        (entry, index) => entry !== source.components['claude-code'][index],
      )
      const codes = result.components.find((row) => row.id === 'claude-port/skill/release-notes')?.diagnostics
      return {result, edited: edited.map((entry) => entry.name), codes: codes?.map((d) => d.code)}
    }
    const {result} = port(false)
    const normalizeCodes = new Set<string>([D.NAME_ADDED, D.DESCRIPTION_ADDED, D.MODEL_MAPPED, D.TOOLS_MAPPED])
    for (const row of result.components)
      expect(row.diagnostics.filter((entry) => normalizeCodes.has(entry.code) || entry.severity === 'error')).toEqual(
        [],
      )
    expect(result.components.find((row) => row.id === 'claude-port/skill/ci-logs')?.diagnostics).toEqual([
      {code: D.DESCRIPTION_MISSING, severity: 'warning', message: 'no description'},
    ])
    // release-notes' description is over Claude Code's 1,536-character cap: warned about by default, shortened only
    // with compile.minify.
    expect(port(false)).toMatchObject({edited: [], codes: [D.DESCRIPTION_OVER_CAP]})
    expect(port(true)).toMatchObject({edited: ['release-notes'], codes: [D.DESCRIPTION_MINIFIED]})
  })
})
