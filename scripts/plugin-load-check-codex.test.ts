import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {selectJobs} from './plugin-load-check'
import {
  codexCopyChecks,
  codexListChecks,
  codexMcpChecks,
  codexRemovedChecks,
  migratedSkillChecks,
  npmCodexChecks,
} from './plugin-load-check-codex'

const failing = (checks: {check: string; ok: boolean}[]) => checks.filter((item) => !item.ok).map((item) => item.check)

/** `codex plugin list --json` as Codex 0.179.0 printed it in the probe. */
const listed = (plugins: object[]) =>
  JSON.stringify({
    installed: plugins.map((plugin) => ({
      pluginId: 'p@crucible-forge-user',
      name: 'p',
      marketplaceName: 'crucible-forge-user',
      version: '1.0.0',
      installed: true,
      enabled: true,
      installPolicy: 'AVAILABLE',
      ...plugin,
    })),
    available: [],
  })
const state = (names: string[], extra: object = {}) => ({
  marketplace: 'at-root' as const,
  plugins: names.map((name) => ({name, configured: true, disabled: false, installed: true, ...extra})),
})

describe('0008-AC-22 codex load check', () => {
  it('selects the codex job from the CI matrix env', () => {
    expect(selectJobs({LOAD_CHECK_FIXTURE: 'codex-target'})).toEqual([
      {harness: 'codex', scope: 'user', fixture: 'codex-target'},
    ])
    expect(() => selectJobs({LOAD_CHECK_HARNESS: 'codex'})).toThrow('No load-check job')
  })

  it('requires each plugin installed and enabled at the locked version, nothing else, and the state read to agree', () => {
    const delivered = [{name: 'p', version: '1.0.0'}]
    expect(failing(codexListChecks(listed([{}]), delivered, state(['p'])))).toEqual([])
    expect(failing(codexListChecks(listed([{version: '1.0.1'}]), delivered, state(['p'])))).toEqual([
      'codex plugin list shows p@crucible-forge-user installed and enabled at 1.0.0',
    ])
    expect(failing(codexListChecks(listed([{enabled: false}]), delivered, state(['p'])))).toHaveLength(2)
    // A plugin from another marketplace is not forge's business.
    const other = listed([{}, {name: 'q', marketplaceName: 'other'}])
    expect(failing(codexListChecks(other, delivered, state(['p'])))).toEqual([])
    expect(failing(codexListChecks(listed([{}, {name: 'q'}]), delivered, state(['p', 'q'])))).toEqual([
      'codex plugin list shows no other plugin from crucible-forge-user',
    ])
    expect(failing(codexListChecks(listed([{}]), delivered, state(['p'], {installed: false})))).toEqual([
      "forge's state read agrees with codex plugin list on the installed, enabled plugins",
    ])
    expect(failing(codexListChecks(listed([{}]), delivered, undefined))).toHaveLength(1)
    expect(failing(codexListChecks('not json', delivered, state(['p'])))).toEqual(['codex plugin list --json parses'])
  })

  it("compares every emitted file with Codex's copy and the migrated skills with codexCommandSkips", async () => {
    const root = mkdtempSync(join(tmpdir(), 'load-check-codex-'))
    const [tree, copy] = [join(root, 'tree'), join(root, 'copy')]
    const write = (dir: string, file: string, text: string) => {
      mkdirSync(join(dir, file, '..'), {recursive: true})
      writeFileSync(join(dir, file), text)
    }
    const commands = {
      'commands/plain.md': '---\ndescription: Plain\n---\nDo it.\n',
      'commands/args.md': '---\ndescription: Args\n---\nUse $ARGUMENTS.\n',
      'commands/README.md': '# Commands\n',
    }
    for (const [file, text] of Object.entries({...commands, 'skills/s/SKILL.md': 'skill\n'})) {
      write(tree, file, text)
      write(copy, file, text)
    }
    expect((await codexCopyChecks('p', tree, join(root, 'gone'))).ok).toBe(false)
    expect((await codexCopyChecks('p', tree, copy)).ok).toBe(true)
    write(copy, 'skills/s/SKILL.md', 'changed\n')
    expect((await codexCopyChecks('p', tree, copy)).detail).toBe('missing: none; differing: skills/s/SKILL.md')

    expect((await migratedSkillChecks('p', tree, copy)).detail).toBe(
      'expected: source-command-plain; installed: none; without SKILL.md: none',
    )
    const migrated = join(copy, '.codex-plugin', 'migrated-command-skills')
    mkdirSync(join(migrated, 'source-command-plain'), {recursive: true})
    expect((await migratedSkillChecks('p', tree, copy)).detail).toBe(
      'expected: source-command-plain; installed: source-command-plain; without SKILL.md: source-command-plain',
    )
    write(migrated, 'source-command-plain/SKILL.md', '---\nname: source-command-plain\n---\nDo it.\n')
    expect((await migratedSkillChecks('p', tree, copy)).ok).toBe(true)
    write(migrated, 'source-command-args/SKILL.md', 'args\n')
    expect((await migratedSkillChecks('p', tree, copy)).ok).toBe(false)
  })

  it('requires every emitted server in codex mcp list, each stdio one with cwd inside the installed copy', () => {
    const copy = join(tmpdir(), 'codex', 'plugins', 'cache', 'crucible-forge-user', 'p', '1.0.0')
    const emitted = {mcpServers: {notes: {command: 'node', cwd: '.'}, remote: {type: 'http', url: 'https://x'}}}
    const expected = ['notes', 'remote']
    const mcp = (cwd: string | null) =>
      JSON.stringify([
        {name: 'notes', enabled: true, transport: {type: 'stdio', command: 'node', cwd}},
        {name: 'remote', enabled: true, transport: {type: 'streamable_http', url: 'https://x'}},
      ])
    expect(failing(codexMcpChecks(emitted, mcp(`${copy}/.`), copy, expected))).toEqual([])
    expect(failing(codexMcpChecks(emitted, mcp(join(copy, 'servers')), copy, expected))).toEqual([])
    const cwdCheck = 'codex runs server notes with cwd inside the installed copy'
    expect(failing(codexMcpChecks(emitted, mcp(`${copy}/\${CLAUDE_PLUGIN_ROOT}/servers`), copy, expected))).toEqual([
      cwdCheck,
    ])
    expect(failing(codexMcpChecks(emitted, mcp(join(copy, '..', 'other')), copy, expected))).toEqual([cwdCheck])
    expect(failing(codexMcpChecks(emitted, mcp(null), copy, expected))).toEqual([cwdCheck])
    expect(failing(codexMcpChecks(emitted, '[]', copy, expected))).toEqual([
      'codex mcp list shows server notes',
      'codex mcp list shows server remote',
    ])
    expect(failing(codexMcpChecks(undefined, '[]', copy, expected))).toEqual([
      'the emitted .mcp.json has a stdio server',
      'the emitted .mcp.json has servers notes, remote',
      'codex mcp list shows server notes',
      'codex mcp list shows server remote',
    ])
    expect(failing(codexMcpChecks(emitted, 'nope', copy, expected))).toEqual(['codex mcp list --json parses'])
    // The expected servers come from the fixture: one missing from the emitted file and the listing fails both.
    const reduced = {mcpServers: {notes: {command: 'node', cwd: '.'}}}
    expect(failing(codexMcpChecks(reduced, mcp(`${copy}/.`), copy, expected))).toEqual([
      'the emitted .mcp.json has servers notes, remote',
    ])
    expect(failing(codexMcpChecks(reduced, JSON.stringify([JSON.parse(mcp(`${copy}/.`))[0]]), copy, expected))).toEqual(
      ['the emitted .mcp.json has servers notes, remote', 'codex mcp list shows server remote'],
    )
  })

  it('requires config.toml to keep no crucible-forge-user entry or plugin table after removal', () => {
    const probe = [
      '[marketplaces.crucible-forge-user]',
      'source_type = "local"',
      'source = "/home/u/.crucible/forge/marketplaces/codex"',
      '',
      '[plugins."p@crucible-forge-user"]',
      'enabled = true',
      '',
    ].join('\n')
    expect(failing(codexRemovedChecks(probe))).toHaveLength(2)
    expect(
      failing(codexRemovedChecks('[marketplaces.other]\nsource = "/x"\n[plugins."q@other"]\nenabled = true\n')),
    ).toEqual([])
    expect(failing(codexRemovedChecks(undefined))).toEqual([])
    expect(failing(codexRemovedChecks('[broken'))).toEqual(['config.toml parses'])
  })

  it("on Windows requires npm's codex.cmd on PATH, no codex.exe there, and the bundled codex.exe in the record", () => {
    const prefix = join(tmpdir(), 'codex-cli')
    const bundled = join(prefix, 'node_modules', '@openai', 'codex', 'bin', 'codex.exe')
    const shim = join(prefix, 'codex.cmd')
    expect(
      failing(npmCodexChecks({codex: shim, codexExe: null}, {codex: bundled, plugins: {}}, prefix, bundled)),
    ).toEqual([])
    expect(
      failing(npmCodexChecks({codex: null, codexExe: '/elsewhere/codex.exe'}, undefined, prefix, bundled)),
    ).toEqual([
      `codex on PATH is npm's codex.cmd in ${prefix}`,
      'PATH has no codex.exe',
      `the activation record's codex is the bundled ${bundled}`,
    ])
    expect(
      failing(npmCodexChecks({codex: join(tmpdir(), 'codex.cmd'), codexExe: null}, {codex: shim}, prefix, bundled)),
    ).toEqual([
      `codex on PATH is npm's codex.cmd in ${prefix}`,
      `the activation record's codex is the bundled ${bundled}`,
    ])
  })
})
