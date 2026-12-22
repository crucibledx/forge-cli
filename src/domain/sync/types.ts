import type {HarnessId} from '../harnesses/types'

export const MUTATION_TYPES = {
  FILE_WRITE: 'file_write',
  FILE_DELETE: 'file_delete',
  DIR_CREATE: 'dir_create',
  SYMLINK_CREATE: 'symlink_create',
  KEYED_MERGE: 'keyed_merge',
} as const

export type MutationType = (typeof MUTATION_TYPES)[keyof typeof MUTATION_TYPES]

export type Mutation =
  | {
      type: typeof MUTATION_TYPES.FILE_WRITE
      path: string
      content: string | Uint8Array
      backup?: true
      executable?: boolean
    }
  | {type: typeof MUTATION_TYPES.FILE_DELETE; path: string}
  | {type: typeof MUTATION_TYPES.DIR_CREATE; path: string}
  | {type: typeof MUTATION_TYPES.SYMLINK_CREATE; path: string; target: string}
  /** Whole-file result of targeted key edits; `base` is the planned-from bytes, re-checked before commit. */
  | {type: typeof MUTATION_TYPES.KEYED_MERGE; path: string; base: Uint8Array | null; content: string}

export const SYNC_FILE_STATUSES = {
  NEW: 'new',
  UPDATE: 'update',
  NO_CHANGE: 'no_change',
  SKIPPED: 'skipped',
  DELETED: 'deleted',
  /** Dropped by its source but kept on disk, untracked, because it existed before forge tracked it. */
  RELEASED: 'released',
  /** Dropped by its source but kept on disk, and still tracked, because `keep_local` is true. */
  KEPT: 'kept',
  ERROR: 'error',
} as const

export type SyncFileStatus = (typeof SYNC_FILE_STATUSES)[keyof typeof SYNC_FILE_STATUSES]

export interface SyncFileSummary {
  targetPath: string
  sourcePath: string
  harnessId: HarnessId
  status: SyncFileStatus
  error?: string
  /** The target holds bytes forge did not write, and this run replaces or deletes them. */
  localEdit?: true
  /** Where those bytes are backed up: the target's path plus `.bak`. */
  backup?: string
}

export interface SourceFile {
  relativePath: string
  content: string
}

export interface ResolvedTarget {
  sourcePath: string
  targetPath: string
  content: string
  harnessId: HarnessId
  sourceName: string
}
