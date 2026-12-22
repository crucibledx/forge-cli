import type {HarnessResolution} from './harness-cli'
import {meetsMinimum, resolveHarnessCli} from './harness-cli'

/** The Codex CLI version the activation commands were probed with (spec 0008 §6, Sources). */
export const CODEX_MIN_VERSION = '0.179.0'
export const CODEX_COMMAND_TIMEOUT_MS = 120_000

/** `codex` on PATH, else the recorded one while it is still executable (see `resolveHarnessCli`). */
export const resolveCodex = (recorded?: string, which?: (name: string) => string | null): HarnessResolution =>
  resolveHarnessCli('codex', recorded, which)

/** The semver `codex --version` prints as `codex-cli <semver>`, without pre-release or build parts; null otherwise. */
export function parseCodexVersion(output: string): string | null {
  return /^codex-cli (\d+\.\d+\.\d+)(?:[-+][0-9A-Za-z.+-]*)?\s*$/m.exec(output)?.[1] ?? null
}

export const meetsCodexMinimum = (version: string): boolean => meetsMinimum(version, CODEX_MIN_VERSION)
