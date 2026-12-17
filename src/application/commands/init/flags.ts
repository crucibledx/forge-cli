import {existsSync, statSync} from 'node:fs'
import {homedir} from 'node:os'

import type {Source} from '@domain/config/types'
import type {HarnessConfig, HarnessDefinition} from '@domain/harnesses'
import {DEFAULT_SOURCE_NAME, type GitSourceConfig, type LocalSourceConfig} from '@infrastructure/source'

import {CommandError} from '../types'
import {INIT_MESSAGES} from './messages'

const M = INIT_MESSAGES.flags

/** `--harness a,b`: every id must name a known harness; the order and duplicates of the list do not matter. */
export function parseHarnessFlag(value: string, all: readonly HarnessDefinition[]): HarnessConfig[] {
  const ids = [...new Set(value.split(',').map((id) => id.trim()))].filter(Boolean)
  const known = all.map((harness) => harness.id)
  const unknown = ids.find((id) => !known.includes(id))
  if (unknown !== undefined || !ids.length)
    throw new CommandError(M.unknownHarness(unknown ?? value), M.harnessHint(known.join(', ')))
  return ids.map((id) => ({id, enabled: true}))
}

/** The URL schemes git clones over, and the scp-like `user@host:path` form. */
const GIT_URL = /^(?:(?:https?|ssh|git|file):\/\/|[^\s/@:]+@[^\s/:]+:)/i

/**
 * `--source <url-or-path>`: an existing directory is a local source, anything else must look like a git URL. A git
 * source tracks `main` at the repository root, the interactive defaults; edit the config for another branch or path.
 */
export function parseSourceFlag(value: string): Source {
  const trimmed = value.trim()
  const resolved = trimmed.replace(/^~(?=$|[/\\])/, homedir())
  if (trimmed && existsSync(resolved) && statSync(resolved).isDirectory())
    return {name: DEFAULT_SOURCE_NAME, type: 'local', path: trimmed} satisfies LocalSourceConfig
  if (!trimmed.startsWith('-') && GIT_URL.test(trimmed))
    return {name: DEFAULT_SOURCE_NAME, type: 'git', url: trimmed, branch: 'main'} satisfies GitSourceConfig
  throw new CommandError(M.badSource(value), M.badSourceHint)
}
