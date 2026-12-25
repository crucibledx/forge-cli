import {join} from 'node:path'

import {expect, it} from 'bun:test'

import {bunInstall, claudeMadeNoModelCall, codexInstall, installedCli} from './harness-cli'

const synthetic = {type: 'assistant', message: {model: '<synthetic>'}}
const result = {type: 'result', total_cost_usd: 0, duration_api_ms: 0, modelUsage: {}}

it.each([
  ['a synthetic "Not logged in" run', [synthetic, result], true],
  ['a run that cost money', [synthetic, {...result, total_cost_usd: 0.01}], false],
  ['a run that spent API time', [synthetic, {...result, duration_api_ms: 120}], false],
  ['a run with model usage', [synthetic, {...result, modelUsage: {'claude-x': {inputTokens: 1}}}], false],
  ['a run answered by a real model', [{type: 'assistant', message: {model: 'claude-x'}}, result], false],
  ['a run with no result event', [synthetic], false],
])('0004-AC-2 the no-model guard judges %s', (_, events, ok) => {
  expect(claudeMadeNoModelCall(events).ok).toBe(ok)
})

it.each([
  ['linux', 'codex'],
  ['darwin', 'codex'],
  ['win32', 'codex.exe'],
] as const)('0008-AC-34 on %s forge finds the bun-installed CLI as %s, runnable without a shell', (platform, file) => {
  expect(installedCli('/sandbox/codex-cli', 'codex', platform)).toBe(
    join('/sandbox/codex-cli', 'node_modules', '.bin', file),
  )
})

it.each(['linux', 'darwin'] as const)(
  '0008-AC-34 on %s the codex job installs Codex with bun add --exact',
  (platform) => {
    expect(codexInstall('/sandbox/codex-cli', platform)).toEqual({
      command: ['bun', 'add', '--exact', '@openai/codex@0.179.0'],
      bin: join('/sandbox/codex-cli', 'node_modules', '.bin'),
      cli: join('/sandbox/codex-cli', 'node_modules', '.bin', 'codex'),
    })
    expect(bunInstall('/sandbox/droid-cli', 'droid', 'droid@1.27.0', platform).command).toEqual([
      'bun',
      'add',
      '--exact',
      'droid@1.27.0',
    ])
  },
)

it.each([
  ['x64', 'x64', 'x86_64-pc-windows-msvc'],
  ['arm64', 'arm64', 'aarch64-pc-windows-msvc'],
] as const)(
  '0008-AC-34 on Windows %s the codex job installs Codex with npm into its prefix and runs the bundled codex.exe',
  (arch, platformArch, triple) => {
    const node = join('C:/Program Files/nodejs', 'node.exe')
    const npm = join('C:/Program Files/nodejs', 'node_modules', 'npm', 'bin', 'npm-cli.js')
    expect(codexInstall('C:/sandbox/codex-cli', 'win32', arch, node)).toEqual({
      command: [node, npm, 'install', '-g', '--prefix', 'C:/sandbox/codex-cli', '@openai/codex@0.179.0'],
      bin: 'C:/sandbox/codex-cli',
      cli: join(
        'C:/sandbox/codex-cli',
        ...['node_modules', '@openai', 'codex', 'node_modules', '@openai', `codex-win32-${platformArch}`],
        ...['vendor', triple, 'bin', 'codex.exe'],
      ),
    })
    expect(bunInstall('C:/sandbox/droid-cli', 'droid', 'droid@1.27.0', 'win32')).toEqual({
      command: ['bun', 'add', '--exact', 'droid@1.27.0'],
      bin: join('C:/sandbox/droid-cli', 'node_modules', '.bin'),
      cli: join('C:/sandbox/droid-cli', 'node_modules', '.bin', 'droid.exe'),
    })
  },
)
