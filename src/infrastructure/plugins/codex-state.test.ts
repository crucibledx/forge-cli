import {existsSync} from 'node:fs'
import {chmod, mkdir, readdir, readFile, symlink, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {
  CODEX_ACTIVATION_RECORD_PATH,
  CODEX_MARKETPLACE_ENTRY as E,
  deleteCodexActivationRecord,
  isVersionSegment,
  readCodexActivationRecord,
  readCodexMarketplaceEntry,
  readCodexState,
  resolveCodexHome,
  samePath,
  writeCodexActivationRecord,
} from './codex-state'

describe('resolveCodexHome (spec 0008 §6)', () => {
  it('takes $CODEX_HOME, relative to the working directory, else ~/.codex', () => {
    expect(resolveCodexHome({}, '/home/u', '/work')).toBe(join('/home/u', '.codex'))
    expect(resolveCodexHome({CODEX_HOME: ''}, '/home/u', '/work')).toBe(join('/home/u', '.codex'))
    expect(resolveCodexHome({CODEX_HOME: 'rel/codex'}, '/home/u', '/work')).toBe(resolve('/work', 'rel/codex'))
    expect(resolveCodexHome({CODEX_HOME: '/abs/codex'}, '/home/u', '/work')).toBe(resolve('/abs/codex'))
  })
})

describe('readCodexMarketplaceEntry (spec 0008 §6)', () => {
  const dir = useTmpDir('codex-state')
  const setup = async (toml?: string) => {
    const codexHome = join(dir(), 'codex')
    const root = join(dir(), 'home', '.crucible', 'forge', 'marketplaces', 'codex')
    await mkdir(codexHome, {recursive: true})
    await mkdir(root, {recursive: true})
    if (toml !== undefined) await writeFile(join(codexHome, 'config.toml'), toml)
    return {codexHome, root}
  }
  const entry = (source: string, type = 'local') =>
    `# user comment\nmodel = "o3"\n\n[marketplaces.crucible-forge-user]\nsource_type = "${type}"\nsource = ${JSON.stringify(source)}\n`

  it('finds the entry at the root, also through a symlink', async () => {
    const {codexHome, root} = await setup()
    await writeFile(join(codexHome, 'config.toml'), entry(root))
    expect(await readCodexMarketplaceEntry(codexHome, root)).toBe(E.AT_ROOT)
    if (process.platform === 'win32') return
    const link = join(dir(), 'link')
    await symlink(root, link)
    await writeFile(join(codexHome, 'config.toml'), entry(link))
    expect(await readCodexMarketplaceEntry(codexHome, root)).toBe(E.AT_ROOT)
  })

  it('reads another path or a git source as elsewhere', async () => {
    const {codexHome, root} = await setup(entry(join(dir(), 'other')))
    expect(await readCodexMarketplaceEntry(codexHome, root)).toBe(E.ELSEWHERE)
    await writeFile(join(codexHome, 'config.toml'), entry('https://example.com/m.git', 'git'))
    expect(await readCodexMarketplaceEntry(codexHome, root)).toBe(E.ELSEWHERE)
  })

  it('reads a missing file or one without the entry as none, and a file it cannot parse as unreadable', async () => {
    const {codexHome, root} = await setup()
    expect(await readCodexMarketplaceEntry(codexHome, root)).toBe(E.NONE)
    await writeFile(join(codexHome, 'config.toml'), '[marketplaces.other]\nsource_type = "local"\nsource = "/x"\n')
    expect(await readCodexMarketplaceEntry(codexHome, root)).toBe(E.NONE)
    await writeFile(join(codexHome, 'config.toml'), '[marketplaces\n')
    expect(await readCodexMarketplaceEntry(codexHome, root)).toBe(E.UNREADABLE)
  })
})

describe('0008-AC-10 readCodexState', () => {
  const dir = useTmpDir('codex-state-read')
  const layout = async () => {
    const codexHome = join(dir(), 'codex')
    const root = join(dir(), 'home', '.crucible', 'forge', 'marketplaces', 'codex')
    await mkdir(codexHome, {recursive: true})
    await mkdir(root, {recursive: true})
    return {codexHome, root}
  }
  const cache = (codexHome: string, ...parts: string[]) =>
    join(codexHome, 'plugins', 'cache', 'crucible-forge-user', ...parts)
  // The shape `codex plugin marketplace add` and `codex plugin add` left in the probe, around the user's own settings.
  const probeConfig = (root: string) => `# My Codex settings
model = "gpt-5.1-codex"
approval_policy = "on-request" # ask first

[marketplaces.crucible-forge-user]
last_updated = "2026-12-21T09:14:03Z"
source_type = "local"
source = ${JSON.stringify(root)}

# keep these
[plugins."alpha@crucible-forge-user"]
enabled = true

[plugins."beta@crucible-forge-user"]
enabled = false

[plugins."gamma@crucible-forge-user"]
enabled = true

[plugins."alpha@other-market"]
enabled = true
`

  it('reads the probe config.toml: entry at the root, configured and disabled plugins, installs from the cache', async () => {
    const {codexHome, root} = await layout()
    await writeFile(join(codexHome, 'config.toml'), probeConfig(root))
    await mkdir(cache(codexHome, 'alpha', 'local'), {recursive: true})
    await mkdir(cache(codexHome, 'beta', '1.0.0+c.1'), {recursive: true})
    await mkdir(cache(codexHome, 'gamma'), {recursive: true})
    await mkdir(cache(codexHome, 'delta'), {recursive: true})
    await writeFile(cache(codexHome, 'delta', '1.0.0'), '')
    await mkdir(cache(codexHome, 'epsilon', 'bad version!'), {recursive: true})
    await mkdir(join(codexHome, 'plugins', 'cache', 'other-market', 'zeta', 'local'), {recursive: true})
    expect(await readCodexState(codexHome, root)).toEqual({
      status: 'ok',
      state: {
        marketplace: 'at-root',
        plugins: [
          {name: 'alpha', configured: true, disabled: false, installed: true},
          {name: 'beta', configured: true, disabled: true, installed: true},
          {name: 'gamma', configured: true, disabled: false, installed: false},
        ],
      },
    })
    await mkdir(cache(codexHome, 'orphan', '2.0.0'), {recursive: true})
    const read = await readCodexState(codexHome, root)
    expect(read.status === 'ok' && read.state.plugins.at(-1)).toEqual({
      name: 'orphan',
      configured: false,
      disabled: false,
      installed: true,
    })
  })

  it('reads an entry for another path or a git source as elsewhere', async () => {
    const {codexHome, root} = await layout()
    await writeFile(join(codexHome, 'config.toml'), probeConfig(join(dir(), 'other')))
    expect(await readCodexState(codexHome, root)).toMatchObject({state: {marketplace: 'elsewhere'}})
    await writeFile(
      join(codexHome, 'config.toml'),
      '[marketplaces.crucible-forge-user]\nsource_type = "git"\nsource = "https://example.com/m.git"\n',
    )
    expect(await readCodexState(codexHome, root)).toMatchObject({state: {marketplace: 'elsewhere'}})
  })

  it('reads a missing config.toml as an empty state and an unparseable one as unreadable, naming the file', async () => {
    const {codexHome, root} = await layout()
    expect(await readCodexState(codexHome, root)).toEqual({status: 'ok', state: {marketplace: 'none', plugins: []}})
    await writeFile(join(codexHome, 'config.toml'), '[plugins\n')
    expect(await readCodexState(codexHome, root)).toEqual({status: 'unreadable', path: join(codexHome, 'config.toml')})
  })

  it('skips for a set CODEX_HOME that does not exist; a missing default home reads as empty', async () => {
    const missing = join(dir(), 'nowhere')
    expect(await readCodexState(missing, dir(), {homeRequired: true})).toEqual({status: 'missing-home'})
    expect(await readCodexState(missing, dir())).toEqual({status: 'ok', state: {marketplace: 'none', plugins: []}})
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reads a home or cache it cannot list as unreadable, not as empty',
    async () => {
      const locked = join(dir(), 'locked')
      const home = join(locked, 'codex')
      await mkdir(home, {recursive: true})
      await chmod(locked, 0o000)
      try {
        expect(await readCodexState(home, dir())).toEqual({status: 'unreadable', path: home, error: 'EACCES'})
      } finally {
        await chmod(locked, 0o755)
      }
      const {codexHome, root} = await layout()
      await mkdir(cache(codexHome, 'alpha', 'local'), {recursive: true})
      await chmod(cache(codexHome), 0o000)
      try {
        expect(await readCodexState(codexHome, root)).toEqual({
          status: 'unreadable',
          path: cache(codexHome),
          error: 'EACCES',
        })
      } finally {
        await chmod(cache(codexHome), 0o755)
      }
    },
  )

  it.skipIf(process.platform !== 'win32')('matches a \\\\?\\ and differently-cased source on Windows', async () => {
    const {codexHome, root} = await layout()
    await writeFile(join(codexHome, 'config.toml'), probeConfig(`\\\\?\\${root.toUpperCase()}`))
    expect(await readCodexState(codexHome, root)).toMatchObject({state: {marketplace: 'at-root'}})
  })

  it('accepts the version directory names Codex accepts', () => {
    expect(['local', '1.0.0', '1.0.0+c.1', '0.0.0+content-0123456789ab', 'a_b-c'].every(isVersionSegment)).toBe(true)
    expect(['', '.', '..', 'bad version!', 'a/b', 'é'].some(isVersionSegment)).toBe(false)
  })
})

describe('0008-AC-12 Codex activation record', () => {
  const dir = useTmpDir('codex-record')
  const path = (home: string) => join(home, CODEX_ACTIVATION_RECORD_PATH)
  const put = async (home: string, text: string) => {
    await mkdir(dirname(path(home)), {recursive: true})
    await writeFile(path(home), text)
  }

  it('round-trips through an atomic write with sorted plugins, and deletes', async () => {
    const home = dir()
    expect(await readCodexActivationRecord(home)).toEqual({state: 'missing', record: {plugins: {}}})
    await writeCodexActivationRecord(home, {codex: '/bin/codex', codexHome: '/h/.codex', plugins: {b: '2', a: '1'}})
    expect(await readFile(path(home), 'utf8')).toBe(
      '{\n  "version": 1,\n  "codex": "/bin/codex",\n  "codexHome": "/h/.codex",\n  "plugins": {\n    "a": "1",\n    "b": "2"\n  }\n}\n',
    )
    expect(await readdir(dirname(path(home)))).toEqual(['codex-activation.json'])
    expect(await readCodexActivationRecord(home)).toEqual({
      state: 'ok',
      record: {codex: '/bin/codex', codexHome: '/h/.codex', plugins: {a: '1', b: '2'}},
    })
    await deleteCodexActivationRecord(home)
    expect(existsSync(path(home))).toBe(false)
  })

  it('reads an unreadable or other-version record as empty', async () => {
    const home = dir()
    for (const text of ['{', '{"version":1,"codex":"/c","plugins":{}}', '[]']) {
      await put(home, text)
      expect(await readCodexActivationRecord(home)).toEqual({state: 'unreadable', record: {plugins: {}}})
    }
    await put(home, '{"version":2}')
    expect(await readCodexActivationRecord(home)).toEqual({state: 'other-version', record: {plugins: {}}})
  })

  it('leaves the old record in place when the rename fails', async () => {
    if (process.platform === 'win32') return
    const home = dir()
    await mkdir(path(home), {recursive: true})
    await expect(writeCodexActivationRecord(home, {codex: '/c', codexHome: '/h', plugins: {}})).rejects.toThrow()
    expect(await readdir(dirname(path(home)))).toEqual(['codex-activation.json'])
  })
})

describe('samePath', () => {
  it('compares resolved absolute paths', () => {
    expect(samePath('/a/b/../c', '/a/c')).toBe(true)
    expect(samePath('/a/c', '/a/d')).toBe(false)
  })
})
