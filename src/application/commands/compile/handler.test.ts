import {readFile, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {afterEach, beforeEach, describe, expect, it, spyOn} from 'bun:test'

import type {CompileResult, DeferStrategy} from '@domain/compile'
import {compile, COMPILE_SUPPORT, DEFER_STRATEGIES} from '@domain/compile'
import type {ProjectConfig} from '@domain/config/types'
import {setGlobalMode} from '@domain/scope'
import {PLUGIN_LOCK_PATHS} from '@infrastructure/plugins'
import {pluginManifest} from '@e2e/fixtures/plugin-packages'
import {writeSourceTree} from '@e2e/fixtures/sources'

import {runSyncWithDependencies} from '../sync/handler'
import {CommandError} from '../types'
import {runCompileWithDependencies} from './handler'
import type {CompileOptions} from './types'

const getDir = useTmpDir('forge-compile-handler')

let out: string[] = []
let err: string[] = []

beforeEach(() => {
  out = []
  err = []
  spyOn(console, 'log').mockImplementation((...args: unknown[]) => void out.push(args.join(' ')))
  spyOn(console, 'error').mockImplementation((...args: unknown[]) => void err.push(args.join(' ')))
  spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out.push(String(chunk))
    return true
  })
})

afterEach(() => {
  ;(console.log as unknown as {mockRestore: () => void}).mockRestore()
  ;(console.error as unknown as {mockRestore: () => void}).mockRestore()
  ;(process.stdout.write as unknown as {mockRestore: () => void}).mockRestore()
  process.exitCode = 0
  setGlobalMode(false)
})

async function project(description = 'Say hello.') {
  const root = getDir()
  const plugin = join(root, 'plugin')
  await writeSourceTree(plugin, {
    'plugin.json': pluginManifest('hello', '1.0.0'),
    skills: {hello: {'SKILL.md': `---\nname: hello\ndescription: ${description}\n---\n\nHello\n`}},
  })
  const config: ProjectConfig = {
    version: '1',
    sources: [],
    harnesses: [{id: 'droid', enabled: true}],
    plugins: [{name: 'hello', source: {type: 'local', path: plugin}}],
  }
  const context = {projectRoot: root, projectConfig: config, hasProjectConfig: true}
  const io = {resolveProjectRoot: () => root, buildContext: async () => context}
  const sync = () =>
    runSyncWithDependencies(
      {dryRun: false, verbose: false, silent: true},
      {
        io,
        reports: {
          writeReport: async () => {},
          rotate: async () => {},
          readLatest: async () => null,
          readHistory: async () => [],
          getReportDir: () => root,
        },
      },
    )
  const run = (options: CompileOptions, compileRun?: typeof compile) =>
    runCompileWithDependencies(options, {io, compileRun})
  return {root, sync, run}
}

/** The real compile with every component rewritten by `change`, as a later pass would. */
const withComponents =
  (change: (row: CompileResult['components'][number]) => CompileResult['components'][number]): typeof compile =>
  (input) => {
    const result = compile(input)
    return {...result, components: result.components.map(change)}
  }

describe('forge compile --check (spec 0005 §10)', () => {
  it('exits 1 on an error diagnostic alone, with the plan matching the lock', async () => {
    const {root, sync, run} = await project()
    await sync()
    expect(process.exitCode ?? 0).toBe(0)
    await run({check: true})
    expect(process.exitCode ?? 0).toBe(0)
    expect(out.join('\n')).toContain('Check passed')

    // An autocrlf checkout of the same lock still matches.
    const lock = join(root, PLUGIN_LOCK_PATHS.project)
    await writeFile(lock, (await readFile(lock, 'utf8')).replace(/\n/g, '\r\n'))
    out = []
    await run({check: true})
    expect(process.exitCode ?? 0).toBe(0)
    expect(out.join('\n')).toContain('Check passed')

    // Without its manifest the unit recompiles; the lock stays in step, the diagnostic is the only failure.
    await rm(join(root, '.crucible', 'compile', 'droid.json'))
    out = []
    await run(
      {check: true},
      withComponents((row) => ({
        ...row,
        diagnostics: [{code: 'link-unresolved', severity: 'error', message: 'broken'}],
      })),
    )
    const text = out.join('\n')
    expect(process.exitCode ?? 0).toBe(1)
    expect(text).toContain('Check failed:')
    expect(text).toContain('1 error diagnostic(s)')
    expect(text).not.toContain('differs from the lock')
    expect(text).toContain('error link-unresolved hello/skill/hello: broken')
  })

  it('passes with an over-cap description, which is a warning and leaves the plan unchanged', async () => {
    const {root, sync, run} = await project(`Say hello. ${'Greets warmly. '.repeat(20)}`)
    await sync()
    expect(process.exitCode ?? 0).toBe(0)
    await run({check: true})
    expect(process.exitCode ?? 0).toBe(0)
    expect(out.join('\n')).toContain('Check passed')
    const manifest = JSON.parse(await readFile(join(root, '.crucible', 'compile', 'droid.json'), 'utf8'))
    const row = manifest.components.find((entry: {id: string}) => entry.id === 'hello/skill/hello')
    expect(row.diagnostics.map((entry: {code: string}) => entry.code)).toEqual(['description-over-cap'])
    expect(out.join('\n')).toContain('warning description-over-cap hello/skill/hello: description is 310 characters')
  })
})

describe('forge compile --explain', () => {
  it('prints the status, the numbered reason chain and the remedy', async () => {
    const {run} = await project()
    await run(
      {explain: 'hello/skill/hello'},
      withComponents((row) => ({
        ...row,
        status: 'deferred',
        reasons: ['over the skills budget', 'not in compile.keep'],
      })),
    )
    const text = out.join('\n')
    expect(out[0]).toBe('Plan only; nothing written. Run `forge sync` to apply.')
    expect(text).toContain('hello/skill/hello (droid, project scope): deferred')
    expect(text).toContain('1. over the skills budget')
    expect(text).toContain('2. not in compile.keep')
    expect(text).toContain('remedy: add the id to compile.keep to keep it listed')
  })

  it('names similar ids for an unknown component', async () => {
    const {run} = await project()
    const error = await run({explain: 'other/skill/hello'}).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(CommandError)
    expect((error as CommandError).suggestion).toBe('Did you mean hello/skill/hello?')
  })
})

describe('forge compile budget reports (spec 0005 §2, §5)', () => {
  const droid = COMPILE_SUPPORT.droid!
  /** Droid with a one-character skills budget, so the hello skill is deferred for budget. */
  const tight = (strategy: DeferStrategy): typeof compile => {
    const harnessData = {
      ...droid,
      strategy,
      listings: {...droid.listings, skills: {...droid.listings.skills, budget: 1}},
    }
    return (input) => compile({...input, harnessData})
  }

  it('AC-15 prints the priority hint when skills are deferred for budget and compile.priority is empty', async () => {
    const {run} = await project()
    await run({}, tight(DEFER_STRATEGIES.FLAG))
    const text = out.join('\n')
    expect(text).toContain('components: 0 listed, 1 deferred, 0 pruned, 0 invalid')
    expect(text).toContain('skills listing: forge 0 chars (0 entries), budget 1')
    expect(text).toContain(
      'droid: most deferred skills come from hello (1). To list a plugin first, add it to compile.priority, for example:',
    )
    expect(text).toContain('priority: [hello]   # under compile:')
  })

  it('AC-13 --explain says a stored skill is not user-invocable and names compile.keep', async () => {
    const {run} = await project()
    await run({explain: 'hello/skill/hello'}, tight(DEFER_STRATEGIES.STORE))
    const text = out.join('\n')
    expect(text).toContain('hello/skill/hello (droid, project scope): deferred')
    expect(text).toContain('1. over budget: costs 18 characters, 1 of the 1-character skills budget left')
    expect(text).toContain('2. store')
    expect(text).toContain(
      'remedy: not user-invocable on droid: the store strategy left it out of its plugin; add the id to `compile.keep` to restore it',
    )
  })
})
describe('forge compile options', () => {
  it.each([
    [{scope: 'team'}, 'Unknown scope "team"'],
    [{harness: 'cursor'}, '"cursor" is not a compile harness'],
    [{harness: 'codex'}, 'compile is not supported for codex yet'],
    [{strictCap: true}, '--strict-cap only changes the exit code of --check'],
    [{explain: 'hello/skill/hello', check: true}, '--explain prints one component'],
    [{harness: 'claude-code'}, 'claude-code is not compiled in project scope'],
  ] as Array<[CompileOptions, string]>)('rejects %p', async (options, message) => {
    const {run} = await project()
    const error = await run(options).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(CommandError)
    expect((error as CommandError).message).toContain(message)
  })

  it('reports errors on stderr under --json and keeps stdout empty', async () => {
    const {run} = await project()
    await run({json: true, scope: 'team'})
    expect(process.exitCode ?? 0).toBe(1)
    expect(out).toEqual([])
    expect(err[0]).toContain('Unknown scope "team"')
    err = []
    await run({json: true, explain: 'a/skill/b'})
    expect(out).toEqual([])
    expect(err[0]).toContain('--explain prints text')
  })

  it('prints only the manifest document on stdout under --json', async () => {
    const {run} = await project()
    await run({json: true})
    expect(err[0]).toBe('Plan only; nothing written. Run `forge sync` to apply.')
    expect(out).toHaveLength(1)
    expect(JSON.parse(out[0])).toMatchObject({schema: 1, harness: 'droid', scope: 'project'})
  })
})
