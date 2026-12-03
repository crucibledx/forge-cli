import {join} from 'node:path'

import {compile} from '@domain/compile'
import {COMPILE_CONFIG_DEFAULTS} from '@domain/config/types'
import {getHarness} from '@domain/harnesses'
import {buildPluginPackage, PLUGIN_EMITTERS} from '@domain/plugins'
import type {DeliveredFiles, PluginFile, PluginHarnessId, PluginManifest, PluginPackage} from '@domain/plugins/types'

import {COVER_ALL_DIR} from './plugin-packages'

/**
 * The `compile-corpus` fixture (spec 0005 issue 3): cover-all plus the plugins under `plugins/compile-corpus/`, which
 * repeat cover-all components exactly and nearly, and carry Claude Code-authored skills and agents with missing
 * `name` and `description`, model aliases, Claude tool names and an oversized description.
 */
export const COMPILE_CORPUS_DIR = join(import.meta.dir, 'plugins', 'compile-corpus')
export const compileCorpusGolden = (harness: PluginHarnessId) =>
  join(import.meta.dir, 'plugins', `compile-corpus.${harness}.json`)

export async function readFixturePackage(dir: string): Promise<PluginPackage> {
  const files: PluginFile[] = []
  for await (const path of new Bun.Glob('**/*').scan({cwd: dir, dot: true}))
    files.push({path: path.replaceAll('\\', '/'), content: await Bun.file(join(dir, path)).bytes()})
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const raw = (await Bun.file(join(dir, 'plugin.json')).json()) as PluginManifest
  return buildPluginPackage({name: raw.name, version: raw.version, description: raw.description, forge: {}}, files)
}

export async function compileCorpusPackages(): Promise<PluginPackage[]> {
  const names = ['claude-port', 'mirror']
  return Promise.all([COVER_ALL_DIR, ...names.map((name) => join(COMPILE_CORPUS_DIR, name))].map(readFixturePackage))
}

const decoder = new TextDecoder()
const texts = (delivered: DeliveredFiles) =>
  new Map([
    ...delivered.plugin.map((file): [string, string] => [file.path, decoder.decode(file.content)]),
    ...(delivered.claudeRules ?? []).map((file): [string, string] => [
      `rules/${file.path}`,
      decoder.decode(file.content),
    ]),
  ])

/**
 * The golden document of one harness: the manifest rows, and per plugin what compile changed in the emitted tree
 * against v0.8's emission of the same package (edited files in full, removed paths). Every file not listed is
 * byte-identical to v0.8.
 */
export async function compileCorpusDocument(harness: PluginHarnessId) {
  const packages = await compileCorpusPackages()
  const emit = PLUGIN_EMITTERS[getHarness(harness).plugin!.emit]
  const result = compile({packages, harness, scope: 'project', config: COMPILE_CONFIG_DEFAULTS})
  const plugins = result.packages.map(({pkg, changed}, index) => {
    const before = texts(emit(packages[index]))
    const after = texts(emit(pkg))
    const edited = Object.fromEntries([...after].filter(([path, text]) => before.get(path) !== text))
    const removed = [...before.keys()].filter((path) => !after.has(path))
    return [pkg.manifest.name, {changed, edited, removed}]
  })
  return {components: result.components, plugins: Object.fromEntries(plugins)}
}
