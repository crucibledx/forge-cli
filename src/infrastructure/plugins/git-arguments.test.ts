import {rm} from 'node:fs/promises'

import {afterEach, describe, expect, it, spyOn} from 'bun:test'

import {PluginLockError} from './errors'
import {pluginGitCacheDir, resolveGitCommit} from './git'
import {parsePluginLock} from './lockfile'

const SHA = 'a'.repeat(40)
const OPTION = '--upload-pack=touch pwned'

/** Every git call succeeds except `cat-file`, so a cold cache always fetches. */
function stubGit() {
  return spyOn(Bun, 'spawn').mockImplementation(((argv: string[]) => {
    const failed = argv[1] === 'cat-file'
    return {
      exited: Promise.resolve(failed ? 1 : 0),
      exitCode: failed ? 1 : 0,
      stdout: argv[1] === 'ls-remote' ? `${SHA}\trefs/heads/main\n` : `${SHA}\n`,
      stderr: '',
      kill: () => {},
    }
  }) as never)
}

let spawnSpy: ReturnType<typeof stubGit> | undefined
const caches: string[] = []
afterEach(async () => {
  spawnSpy?.mockRestore()
  spawnSpy = undefined
  await Promise.all(caches.splice(0).map((dir) => rm(dir, {recursive: true, force: true})))
})

const fetches = (spy: ReturnType<typeof stubGit>) =>
  spy.mock.calls.map((call) => (call[0] as string[]).slice(1)).filter((args) => args[0] === 'fetch')

describe('plugin git fetches end option parsing before the url', () => {
  it('fetching a locked commit', async () => {
    const url = 'git@github.com:org/plugin-locked.git'
    caches.push(pluginGitCacheDir(url, 'sha1'))
    spawnSpy = stubGit()
    await resolveGitCommit(url, 'main', SHA)
    expect(fetches(spawnSpy)).toEqual([['fetch', '--quiet', '--depth', '1', '--', url, SHA]])
  })

  it('resolving a ref', async () => {
    const url = 'git@github.com:org/plugin-ref.git'
    caches.push(pluginGitCacheDir(url, 'sha1'))
    spawnSpy = stubGit()
    await resolveGitCommit(url, 'main')
    const [fetch] = fetches(spawnSpy)
    expect(fetch.slice(0, 6)).toEqual(['fetch', '--quiet', '--depth', '1', '--', url])
    expect(fetch[6]).toStartWith('+main:refs/forge/resolve-')
  })

  it.each([
    ['url', OPTION, 'main'],
    ['ref', 'git@github.com:org/plugin.git', OPTION],
  ])('rejects an option-like %s before any git process starts', async (field, url, ref) => {
    spawnSpy = stubGit()
    await expect(resolveGitCommit(url, ref, SHA)).rejects.toThrow(`git ${field} must not start with a dash`)
    expect(spawnSpy).not.toHaveBeenCalled()
  })
})

describe('the lockfile rejects option-like git values', () => {
  const lockOf = (source: object) =>
    JSON.stringify({
      version: 2,
      plugins: [{name: 'p', version: '1.0.0', source, resolved: SHA, contentHash: '0'.repeat(64), outputs: {}}],
      variants: {},
    })
  const git = {type: 'git' as const, url: 'git@github.com:org/plugin.git', ref: 'main'}

  it('accepts a plain git source', () => {
    expect(parsePluginLock(lockOf(git), 'forge.lock').plugins[0].source).toEqual(git)
  })

  it.each(['url', 'ref'])('refuses a %s that starts with a dash', (field) => {
    const parse = () => parsePluginLock(lockOf({...git, [field]: OPTION}), 'forge.lock')
    expect(parse).toThrow(PluginLockError)
    expect(parse).toThrow(`plugins.0.source.${field}: must not start with a dash`)
  })
})
