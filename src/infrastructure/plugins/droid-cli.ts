import type {HarnessResolution, HarnessRun} from './harness-cli'
import {HARNESS_OUTPUT_LIMIT, meetsMinimum, resolveHarnessCli, runHarnessCli} from './harness-cli'

/** The Droid CLI version the activation commands were probed with (spec 0003 §11). */
export const DROID_MIN_VERSION = '1.27.0'
export const DROID_COMMAND_TIMEOUT_MS = 120_000

export type DroidResolution = HarnessResolution
export type DroidRun = HarnessRun
export const DROID_OUTPUT_LIMIT = HARNESS_OUTPUT_LIMIT

/** `droid` on PATH, else the recorded one while it is still executable (see `resolveHarnessCli`). */
export const resolveDroid = (
  recorded?: string,
  which?: (name: string) => string | null,
  platform?: NodeJS.Platform,
): DroidResolution => resolveHarnessCli('droid', recorded, which, platform)

export const runDroid = runHarnessCli

/** The first `x.y.z` in `droid --version` output, or null when there is none. */
export function parseDroidVersion(output: string): string | null {
  return /(\d+)\.(\d+)\.(\d+)/.exec(output)?.[0] ?? null
}

export const meetsDroidMinimum = (version: string): boolean => meetsMinimum(version, DROID_MIN_VERSION)
