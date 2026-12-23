/**
 * E2E tests for the CLI activation steps at the end of a committed `forge plugin add --global`: the Droid step
 * (spec 0003 §5, rows C1 and C2 of the AC-37 state table) with a fake `droid`, and the Codex step (spec 0008 §6,
 * 0008-AC-18) with a fake `codex`. In `--json` mode the steps' warnings join `warnings`; a dry run, a cancel and a
 * failed commit run neither.
 */

import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {writeConfig} from '@e2e/fixtures'
import {add, codexConfig, MARKETPLACE_ADD, setupCodexHome, writeCodexPlugin} from '@e2e/fixtures/codex-activation'
import {config, ROOT, setupDroidHome, writePlugin} from '@e2e/fixtures/droid-activation'
import {useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-plugin-add-activation')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (output: string): any => JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1))
const flat = (text: string) => text.replace(/\s+/g, ' ')

describe.skipIf(process.platform === 'win32')('forge plugin add --global — CLI activation', () => {
  it('0003-AC-37: C1 adds the marketplace and installs; C2 installs only the new plugin; a failure is a warning', async () => {
    const {home, forge, commands, real} = await setupDroidHome(getDir)
    for (const name of ['hello', 'world', 'third']) await writePlugin(join(home, 'src', name), name)
    await writeConfig(home, config('cli', []))
    const addPlugin = (name: string, args: string[], env: Record<string, string> = {}) =>
      forge(['plugin', 'add', name, '--source', `local:${join(home, 'src', name)}`, ...args], env)

    // Neither a dry run nor a failed commit reaches droid.
    expect((await addPlugin('hello', ['--dry-run'])).exitCode).toBe(0)
    expect(await commands()).toEqual([])
    const failed = await addPlugin('hello', ['--yes'], {FORGE_TEST_FAIL_COMMIT: '.crucible/sync-state.json'})
    expect(failed.exitCode).toBe(1)
    expect(await commands()).toEqual([])

    // C1: no marketplace record.
    const first = await addPlugin('hello', ['--yes', '--json'])
    expect(first.exitCode).toBe(0)
    expect(json(first.output)).toMatchObject({applied: true, scope: 'user', error: null})
    expect(await commands()).toEqual([
      `plugin marketplace add ${join(real, ROOT)}`,
      'plugin install hello@crucible-forge-user --scope user',
    ])

    // C2: Droid records the marketplace at the root; only the added plugin is installed.
    const second = await addPlugin('world', ['--yes'])
    expect(second.exitCode).toBe(0)
    expect(await commands()).toEqual(['plugin install world@crucible-forge-user --scope user'])
    expect(second.output).toContain('ran droid plugin install world@crucible-forge-user --scope user')

    // A failing install keeps the add committed (exit 0) and reports the step's warning in the JSON.
    const failing = await addPlugin('third', ['--yes', '--json'], {FAKE_DROID_FAIL: 'install'})
    expect(failing.exitCode).toBe(0)
    const out = json(failing.output)
    expect(out.applied).toBe(true)
    expect(flat(out.warnings.join(' '))).toContain(
      '`droid plugin install third@crucible-forge-user --scope user` failed (exit 1): Error: install refused.',
    )
  })

  it('0008-AC-18: adds through codex after the commit, and a failing codex command joins the JSON warnings', async () => {
    const {home, forge, commands, root} = await setupCodexHome(getDir)
    for (const name of ['alpha', 'beta']) await writeCodexPlugin(join(home, 'src', name), name)
    await writeConfig(home, codexConfig([]))
    const addPlugin = (name: string, args: string[], env: Record<string, string> = {}) =>
      forge(['plugin', 'add', name, '--source', `local:${join(home, 'src', name)}`, ...args], env)

    expect((await addPlugin('alpha', ['--dry-run', '--json'])).exitCode).toBe(0)
    expect(await commands()).toEqual([])

    const first = await addPlugin('alpha', ['--yes', '--json'])
    expect(first.exitCode).toBe(0)
    expect(json(first.output)).toMatchObject({applied: true, error: null})
    expect(await commands()).toEqual([`${MARKETPLACE_ADD} ${root}`, add('alpha')])

    const failing = await addPlugin('beta', ['--yes', '--json'], {FAKE_CODEX_FAIL: 'add'})
    expect(failing.exitCode).toBe(0)
    expect(await commands()).toEqual([add('beta')])
    expect(flat(json(failing.output).warnings.join(' '))).toContain(
      '`codex plugin add beta@crucible-forge-user` failed (exit 1): Error: add refused.',
    )
  })
})
