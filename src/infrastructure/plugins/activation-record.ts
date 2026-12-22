import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import {z} from 'zod'

import type {ActivationRecord} from '@domain/plugins'
import {USER_MARKETPLACE} from '@domain/plugins'

/** The Droid-only marketplace root `plugin_activation: cli` registers with Droid (spec 0003 §5), relative to home. */
export const DROID_ACTIVATION_ROOT = join('.crucible', 'forge', 'marketplaces', USER_MARKETPLACE)
/** What forge last activated through the droid CLI, relative to home. Outside the sync transaction and state. */
export const ACTIVATION_RECORD_PATH = join('.crucible', 'forge', 'marketplaces', 'activation.json')

const recordSchema = z.object({
  version: z.literal(1),
  droid: z.string().min(1),
  plugins: z.record(z.string(), z.string()),
})

export const RECORD_STATES = {
  MISSING: 'missing',
  OK: 'ok',
  UNREADABLE: 'unreadable',
  OTHER_VERSION: 'other-version',
} as const
export type RecordState = (typeof RECORD_STATES)[keyof typeof RECORD_STATES]

/** Every state but `ok` reads as an empty record; `unreadable` also warns. */
export interface ActivationRecordRead {
  state: RecordState
  record: ActivationRecord
}

export async function readActivationRecord(home: string): Promise<ActivationRecordRead> {
  const empty = (state: RecordState): ActivationRecordRead => ({state, record: {plugins: {}}})
  let text: string
  try {
    text = await readFile(join(home, ACTIVATION_RECORD_PATH), 'utf8')
  } catch (error) {
    return empty((error as NodeJS.ErrnoException).code === 'ENOENT' ? RECORD_STATES.MISSING : RECORD_STATES.UNREADABLE)
  }
  let content: unknown
  try {
    content = JSON.parse(text)
  } catch {
    return empty(RECORD_STATES.UNREADABLE)
  }
  const version = typeof content === 'object' && content !== null ? (content as {version?: unknown}).version : undefined
  if (version !== undefined && version !== 1) return empty(RECORD_STATES.OTHER_VERSION)
  const parsed = recordSchema.safeParse(content)
  if (!parsed.success) return empty(RECORD_STATES.UNREADABLE)
  return {state: RECORD_STATES.OK, record: {droid: parsed.data.droid, plugins: parsed.data.plugins}}
}

/** Writes `text` to `path` by rename, so a crash leaves the old file or the new one, never a partial file. */
export async function replaceFile(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), {recursive: true})
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, text)
  try {
    await rename(temp, path)
  } catch (error) {
    await rm(temp, {force: true})
    throw error
  }
}

/** Replaces the record by rename, so a crash leaves the old record or the new one, never a partial file. */
export async function writeActivationRecord(home: string, record: {droid: string; plugins: Record<string, string>}) {
  const plugins = Object.fromEntries(Object.entries(record.plugins).sort(([a], [b]) => a.localeCompare(b)))
  await replaceFile(
    join(home, ACTIVATION_RECORD_PATH),
    JSON.stringify({version: 1, droid: record.droid, plugins}, null, 2) + '\n',
  )
}

export async function deleteActivationRecord(home: string): Promise<void> {
  await rm(join(home, ACTIVATION_RECORD_PATH), {force: true})
}
