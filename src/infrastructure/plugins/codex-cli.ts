import {closeSync, openSync, readSync} from 'node:fs'
import {dirname, join} from 'node:path'

import type {HarnessResolution} from './harness-cli'
import {isExecutableFile, meetsMinimum, resolveHarnessCli} from './harness-cli'

/** The Codex CLI version the activation commands were probed with (spec 0008 §6, Sources). */
export const CODEX_MIN_VERSION = '0.179.0'
export const CODEX_COMMAND_TIMEOUT_MS = 120_000

/** A harness resolution, or npm's verified `codex.cmd` whose package holds no bundled `codex.exe`. */
export type CodexResolution = HarnessResolution | {missing: true; npmShim: string}

const NPM_SHIM_READ_BYTES = 4 * 1024
/** npm's cmd-shim runs `codex.js` from the shim's own folder: `%dp0%\…` in current npm, `%~dp0\…` in older npm. */
const NPM_CODEX_ENTRY = /%(?:dp0%|~dp0)\\node_modules\\@openai\\codex\\bin\\codex\.js/i
/** x64 first: forge ships a windows-x64 binary, which may run emulated on Windows on Arm beside an arm64 install. */
const BUNDLED_TARGETS = [
  {arch: 'x64', triple: 'x86_64-pc-windows-msvc'},
  {arch: 'arm64', triple: 'aarch64-pc-windows-msvc'},
] as const

function readHead(path: string): string {
  try {
    const fd = openSync(path, 'r')
    try {
      const buffer = Buffer.alloc(NPM_SHIM_READ_BYTES)
      return buffer.toString('utf8', 0, readSync(fd, buffer, 0, NPM_SHIM_READ_BYTES, 0))
    } finally {
      closeSync(fd)
    }
  } catch {
    return ''
  }
}

const isNpmCodexShim = (path: string) => /\.cmd$/i.test(path) && NPM_CODEX_ENTRY.test(readHead(path))

/** The first executable `codex.exe` at codex.js's own lookup locations under npm's prefix `dir`, or null. */
function bundledCodexExe(dir: string): string | null {
  const codexPackage = ['node_modules', '@openai', 'codex']
  for (const {arch, triple} of BUNDLED_TARGETS) {
    const platformPackage = ['node_modules', '@openai', `codex-win32-${arch}`]
    const binary = ['vendor', triple, 'bin', 'codex.exe']
    const found = [
      join(dir, ...codexPackage, ...platformPackage, ...binary),
      join(dir, ...platformPackage, ...binary),
      join(dir, ...codexPackage, ...binary),
    ].find(isExecutableFile)
    if (found) return found
  }
  return null
}

/**
 * `codex` on PATH, else the recorded one while it is still executable (see `resolveHarnessCli`). On Windows, npm's
 * `codex.cmd` leads to the `codex.exe` its package bundles, which runs without a shell or Node.js; any other `.cmd`
 * or `.bat` stays missing.
 */
export function resolveCodex(
  recorded?: string,
  which?: (name: string) => string | null,
  platform: NodeJS.Platform = process.platform,
): CodexResolution {
  const resolved = resolveHarnessCli('codex', recorded, which, platform)
  if (!('missing' in resolved) || !resolved.shellScript || !isNpmCodexShim(resolved.shellScript)) return resolved
  const exe = bundledCodexExe(dirname(resolved.shellScript))
  return exe ? {path: exe} : {missing: true, npmShim: resolved.shellScript}
}

/** The semver `codex --version` prints as `codex-cli <semver>`, without pre-release or build parts; null otherwise. */
export function parseCodexVersion(output: string): string | null {
  return /^codex-cli (\d+\.\d+\.\d+)(?:[-+][0-9A-Za-z.+-]*)?\s*$/m.exec(output)?.[1] ?? null
}

export const meetsCodexMinimum = (version: string): boolean => meetsMinimum(version, CODEX_MIN_VERSION)
