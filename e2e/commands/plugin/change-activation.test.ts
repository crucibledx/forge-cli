/**
 * E2E tests for the CLI activation steps at the end of a committed `forge plugin remove --global` and
 * `forge plugin update --global`: the Droid step (spec 0003 §5, AC-37 rows C2, C3 and C4) with a fake `droid`, and
 * the Codex step (spec 0008 §6, 0008-AC-18) with a fake `codex`. In `--json` mode the steps' warnings join `warnings`.
 */

import {existsSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {writeConfig} from '@e2e/fixtures'
import {add, codexConfig, remove, setupCodexHome, writeCodexPlugin} from '@e2e/fixtures/codex-activation'
import {config, KNOWN_MARKETPLACES, RECORD, ROOT, setupDroidHome, writePlugin} from '@e2e/fixtures/droid-activation'
import {useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-plugin-change-activation')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (output: string): any => JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1))
const flat = (text: string) => text.replace(/\s+/g, ' ')
const UNINSTALL = 'plugin uninstall hello@crucible-forge-user --scope user'
const CLEANUP = 'plugin marketplace remove crucible-forge-user'

async function droidHome() {
  const s = await setupDroidHome(getDir)
  const hello = join(s.home, 'src', 'hello')
  await writePlugin(hello, 'hello')
  await writeConfig(s.home, config('cli', []))
  expect((await s.forge(['plugin', 'add', 'hello', '--source', `local:${hello}`, '--yes'])).exitCode).toBe(0)
  return {...s, hello, has: (path: string) => existsSync(join(s.home, path))}
}

describe.skipIf(process.platform === 'win32')('forge plugin remove/update --global — CLI activation', () => {
  it('0003-AC-37 C2: update of a changed plugin runs droid plugin update, and a failure joins the JSON warnings', async () => {
    const {forge, commands, hello} = await droidHome()
    await writePlugin(hello, 'hello', 'Hello again')
    const failing = await forge(['plugin', 'update', 'hello', '--yes', '--json'], {FAKE_DROID_FAIL: 'update'})
    expect(failing.exitCode).toBe(0)
    expect(await commands()).toEqual(['plugin update hello@crucible-forge-user --scope user'])
    const out = json(failing.output)
    expect(out).toMatchObject({applied: true, updated: ['hello']})
    expect(flat(out.warnings.join(' '))).toContain(
      '`droid plugin update hello@crucible-forge-user --scope user` failed (exit 1): Error: update refused.',
    )
    // The next run retries the failed command.
    expect((await forge(['plugin', 'update', '--yes'])).exitCode).toBe(0)
    expect(await commands()).toEqual(['plugin update hello@crucible-forge-user --scope user'])
  })

  it('0003-AC-37 C3: removing the last plugin while Droid records the root uninstalls and cleans up', async () => {
    const {forge, commands, has} = await droidHome()
    expect((await forge(['plugin', 'remove', 'hello', '--dry-run'])).exitCode).toBe(0)
    expect(await commands()).toEqual([])
    const result = await forge(['plugin', 'remove', 'hello', '--yes', '--json'])
    expect(result.exitCode).toBe(0)
    expect(json(result.output)).toMatchObject({applied: true, error: null})
    expect(await commands()).toEqual([UNINSTALL, CLEANUP])
    expect(has(ROOT)).toBe(false)
    expect(has(RECORD)).toBe(false)
  })

  it('0003-AC-37 C4: removing the last plugin while Droid records no marketplace only uninstalls', async () => {
    const {home, forge, commands, has} = await droidHome()
    await rm(join(home, KNOWN_MARKETPLACES), {recursive: true})
    const result = await forge(['plugin', 'remove', 'hello', '--yes'])
    expect(result.exitCode).toBe(0)
    expect(await commands()).toEqual([UNINSTALL])
    expect(has(ROOT)).toBe(false)
    expect(has(RECORD)).toBe(false)
  })

  it('0008-AC-18: update re-adds a changed plugin and remove removes it through codex; failures join the JSON warnings', async () => {
    const {home, forge, commands} = await setupCodexHome(getDir)
    for (const name of ['alpha', 'beta']) await writeCodexPlugin(join(home, 'src', name), name)
    await writeConfig(home, codexConfig(['alpha', 'beta'].map((name) => join(home, 'src', name))))
    expect((await forge(['sync'])).exitCode).toBe(0)

    await writeCodexPlugin(join(home, 'src', 'alpha'), 'alpha', {body: 'Hello again'})
    const updated = await forge(['plugin', 'update', 'alpha', '--yes', '--json'], {FAKE_CODEX_FAIL: 'add'})
    expect(updated.exitCode).toBe(0)
    expect(await commands()).toEqual([add('alpha')])
    expect(flat(json(updated.output).warnings.join(' '))).toContain(
      '`codex plugin add alpha@crucible-forge-user` failed (exit 1): Error: add refused.',
    )

    const removed = await forge(['plugin', 'remove', 'beta', '--yes', '--json'], {FAKE_CODEX_FAIL: 'remove'})
    expect(removed.exitCode).toBe(0)
    expect(await commands()).toEqual([add('alpha'), remove('beta')])
    expect(flat(json(removed.output).warnings.join(' '))).toContain(
      '`codex plugin remove beta@crucible-forge-user` failed (exit 1): Error: remove refused.',
    )
  })
})
