import {readdir, readFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'

import type {ListingDir, ListingSource} from '@domain/compile'
import {COMPONENT_KINDS} from '@domain/harnesses'

/**
 * The loose entries in a harness's own skill, agent and command directories (spec 0005 §4 foreign listing). Strictly
 * read-only, and an estimate: a missing directory, or an entry that is not a readable skill or markdown file, is
 * skipped. Other read errors (permissions) propagate. A directory reached twice (a project rooted at home) is read once.
 */
export async function readListingSources(
  dirs: readonly ListingDir[],
  base: {root: string; home: string},
): Promise<ListingSource[]> {
  const sources: ListingSource[] = []
  const seen = new Set<string>()
  for (const dir of dirs) {
    const path = dir.path.startsWith('~/') ? join(base.home, dir.path.slice(2)) : join(base.root, dir.path)
    const absolute = resolve(path)
    if (seen.has(absolute)) continue
    seen.add(absolute)
    const skill = dir.kind === COMPONENT_KINDS.SKILL
    const names = ((await readdir(absolute, {recursive: dir.nested && !skill}).catch(absent)) ?? []).sort()
    for (const name of names) {
      if (!skill && !name.endsWith('.md')) continue
      const content = await readFile(skill ? join(absolute, name, 'SKILL.md') : join(absolute, name)).catch(absent)
      const id = skill ? name : name.slice(0, -'.md'.length).split(/[\\/]/).join(':')
      if (content) sources.push({kind: dir.kind, name: id, content})
    }
  }
  return sources
}

function absent(error: NodeJS.ErrnoException): null {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR') return null
  throw error
}
