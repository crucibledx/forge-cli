import {mkdir, symlink, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {CODEX_MARKETPLACE_ENTRY as E, readCodexMarketplaceEntry, resolveCodexHome} from './codex-state'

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
