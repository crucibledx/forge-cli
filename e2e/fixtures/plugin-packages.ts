import {readFileSync, statSync} from 'node:fs'
import {join} from 'node:path'

import type {PluginFile} from '@domain/plugins'

export const PLUGIN_SCHEMA_ID = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
/** Every component kind of spec 0003 §2; its expected portability report sits next to it. */
export const COVER_ALL_DIR = join(import.meta.dir, 'plugins', 'cover-all')
export const COVER_ALL_EXPECTED = join(import.meta.dir, 'plugins', 'cover-all.expected.json')
/** Spec 0006 §3: every native path in Claude Code's layout, and the same content in Droid's. */
export const NATIVE_CLAUDE_DIR = join(import.meta.dir, 'plugins', 'native-claude')
export const NATIVE_DROID_DIR = join(import.meta.dir, 'plugins', 'native-droid')
/** Spec 0007: every Codex manifest field and path, and an MCP server per §4 row. */
export const NATIVE_CODEX_DIR = join(import.meta.dir, 'plugins', 'native-codex')
/**
 * Spec 0008 §2, §4: every component kind for the Codex emitter, one command per Codex migration skip reason, and a
 * hooks file with every Codex hook case.
 */
export const CODEX_TARGET_DIR = join(import.meta.dir, 'plugins', 'codex-target')
/** Spec 0006 §2 part 3: a Claude Code manifest without `version`, and a Claude Code plugin with no manifest. */
export const NATIVE_CLAUDE_VERSIONLESS_DIR = join(import.meta.dir, 'plugins', 'native-claude-versionless')
export const NATIVE_CLAUDE_BARE_DIR = join(import.meta.dir, 'plugins', 'native-claude-bare')
/**
 * The plugin of #108: crucibledx/factory-loop `plugins/crucible-loop` at 8b13be2c2687 (MIT, Copyright (c) 2026
 * Crucible DX), copied byte for byte. Prettier leaves it alone, so the bytes stay the upstream bytes.
 */
export const CRUCIBLE_LOOP_DIR = join(import.meta.dir, 'plugins', 'crucible-loop')

/** A fixture package's files as the package reader returns them: `/` paths, sorted, with the executable bit. */
export function fixtureFiles(dir: string): PluginFile[] {
  return [...new Bun.Glob('**/*').scanSync({cwd: dir, dot: true})]
    .map((path) => path.replaceAll('\\', '/'))
    .sort()
    .map((path) => {
      const executable = process.platform !== 'win32' && (statSync(join(dir, path)).mode & 0o111) !== 0
      return {path, content: new Uint8Array(readFileSync(join(dir, path))), ...(executable ? {executable} : {})}
    })
}

export const pluginManifest = (name: string, version: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({$schema: PLUGIN_SCHEMA_ID, name, version, ...extra}, null, 2) + '\n'

const helloPlugin = (version: string, body: string) => ({
  'plugins/hello/plugin.json': pluginManifest('hello', version),
  'plugins/hello/skills/hello/SKILL.md': `---\nname: hello\ndescription: Say hello.\n---\n\n${body}\n`,
})
/** Git fixture branches: the same plugin before and after an upstream change. */
export const HELLO_PLUGIN_V1 = helloPlugin('1.0.0', 'Hello v1')
export const HELLO_PLUGIN_V2 = helloPlugin('1.1.0', 'Hello v2')
/** Git fixture branch: `crucible-loop` under `plugins/crucible-loop`, as in factory-loop. */
export const CRUCIBLE_LOOP_GIT = Object.fromEntries(
  fixtureFiles(CRUCIBLE_LOOP_DIR).map((file) => [
    `plugins/crucible-loop/${file.path}`,
    new TextDecoder().decode(file.content),
  ]),
)
/** Git fixture branch: `native-codex` under `plugins/native-codex`, as in a Codex marketplace repository. */
export const NATIVE_CODEX_GIT = Object.fromEntries(
  fixtureFiles(NATIVE_CODEX_DIR).map((file) => [
    `plugins/native-codex/${file.path}`,
    new TextDecoder().decode(file.content),
  ]),
)
const versionlessAt = (readme: string, skill?: string) => ({
  'README.md': readme,
  ...Object.fromEntries(
    fixtureFiles(NATIVE_CLAUDE_VERSIONLESS_DIR).map((file) => [
      `plugins/native-claude-versionless/${file.path}`,
      new TextDecoder().decode(file.content),
    ]),
  ),
  ...(skill ? {'plugins/native-claude-versionless/skills/hello/SKILL.md': skill} : {}),
})
/** Git fixture branches: a versionless plugin in a monorepo, a commit outside its path, then one inside it. */
export const VERSIONLESS_GIT_V1 = versionlessAt('# Monorepo v1\n')
export const VERSIONLESS_GIT_OUTSIDE = versionlessAt('# Monorepo v2\n')
export const VERSIONLESS_GIT_INSIDE = versionlessAt(
  '# Monorepo v2\n',
  '---\nname: hello\ndescription: Say hello.\n---\n\nHello, edited upstream.\n',
)
