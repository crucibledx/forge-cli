import {lstat} from 'node:fs/promises'
import {join} from 'node:path'

import {behindLink} from '@domain/sync/linked'

/**
 * Spec 0009 §1: the candidate paths under `root` that are symlinks or junctions, read with `lstat` only and never
 * followed. Candidates come outermost first; one under a linked path is not checked.
 */
export async function findLinkedPaths<T extends {path: string}>(root: string, candidates: readonly T[]): Promise<T[]> {
  const linked: T[] = []
  for (const candidate of candidates) {
    if (linked.some(({path}) => behindLink(candidate.path, path))) continue
    try {
      if ((await lstat(join(root, candidate.path))).isSymbolicLink()) linked.push(candidate)
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
  return linked
}
