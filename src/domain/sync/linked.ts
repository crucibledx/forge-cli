import type {SyncState, SyncStateEntry} from './state'

/** Whether `path` is `link` itself or lies under it. */
export const behindLink = (path: string, link: string) => path === link || path.startsWith(`${link}/`)

export interface LinkedEntries {
  link: string
  entries: Record<string, SyncStateEntry>
}

/**
 * Spec 0009 §1: takes every state entry whose path is a linked path or lies under one out of the run, so nothing reads,
 * writes or deletes through the link. `linked` lists, per link with entries, what was taken out, to carry unchanged.
 */
export function splitLinkedEntries(
  state: SyncState,
  links: readonly string[],
): {state: SyncState; linked: LinkedEntries[]} {
  const files: Record<string, SyncStateEntry> = {}
  const byLink = new Map<string, Record<string, SyncStateEntry>>()
  for (const [path, entry] of Object.entries(state.files)) {
    const link = links.find((candidate) => behindLink(path, candidate))
    if (link === undefined) files[path] = entry
    else byLink.set(link, {...byLink.get(link), [path]: entry})
  }
  if (!byLink.size) return {state, linked: []}
  return {state: {...state, files}, linked: [...byLink].map(([link, entries]) => ({link, entries}))}
}
