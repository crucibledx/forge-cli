import {readFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'

import {USER_MARKETPLACE} from '@domain/plugins'

import {resolvedPath} from './install-check'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Spec 0008 §6: `$CODEX_HOME`, relative to the working directory as Codex resolves it, else `~/.codex`. */
export function resolveCodexHome(env: Readonly<Record<string, string | undefined>>, home: string, cwd: string): string {
  return env.CODEX_HOME ? resolve(cwd, env.CODEX_HOME) : join(home, '.codex')
}

export const CODEX_MARKETPLACE_ENTRY = {
  AT_ROOT: 'at-root',
  ELSEWHERE: 'elsewhere',
  NONE: 'none',
  UNREADABLE: 'unreadable',
} as const
export type CodexMarketplaceEntry = (typeof CODEX_MARKETPLACE_ENTRY)[keyof typeof CODEX_MARKETPLACE_ENTRY]

/** Windows paths may carry the `\\?\` prefix and differ in case; elsewhere paths compare as they resolve. */
const comparable = (path: string) => (process.platform === 'win32' ? path.replace(/^\\\\\?\\/, '').toLowerCase() : path)

/**
 * Where Codex's `crucible-forge-user` marketplace entry (`marketplaces.crucible-forge-user` in `config.toml`) points,
 * relative to `root` (spec 0008 §6 "State"): at the root when its `source_type` is `local` and its `source` resolves to
 * the root. A missing file has no entry; a file that cannot be read or parsed is `unreadable`. Read-only.
 */
export async function readCodexMarketplaceEntry(codexHome: string, root: string): Promise<CodexMarketplaceEntry> {
  let text: string
  try {
    text = await readFile(join(codexHome, 'config.toml'), 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? CODEX_MARKETPLACE_ENTRY.NONE
      : CODEX_MARKETPLACE_ENTRY.UNREADABLE
  }
  let config: unknown
  try {
    config = Bun.TOML.parse(text)
  } catch {
    return CODEX_MARKETPLACE_ENTRY.UNREADABLE
  }
  const marketplaces = isRecord(config) ? config.marketplaces : undefined
  const entry = isRecord(marketplaces) ? marketplaces[USER_MARKETPLACE] : undefined
  if (!isRecord(entry)) return CODEX_MARKETPLACE_ENTRY.NONE
  if (entry.source_type !== 'local' || typeof entry.source !== 'string') return CODEX_MARKETPLACE_ENTRY.ELSEWHERE
  const [source, target] = await Promise.all([resolvedPath(entry.source), resolvedPath(root)])
  return comparable(source) === comparable(target) ? CODEX_MARKETPLACE_ENTRY.AT_ROOT : CODEX_MARKETPLACE_ENTRY.ELSEWHERE
}
