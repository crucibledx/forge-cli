import {mkdir, readdir, readFile, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {
  ACTIVATION_RECORD_PATH,
  deleteActivationRecord,
  readActivationRecord,
  RECORD_STATES,
  writeActivationRecord,
} from './activation-record'

describe('activation record', () => {
  const home = useTmpDir('activation-record')
  const path = () => join(home(), ACTIVATION_RECORD_PATH)
  const seed = async (content: string) => {
    await mkdir(dirname(path()), {recursive: true})
    await writeFile(path(), content)
  }

  it('reads a missing record as empty', async () => {
    expect(await readActivationRecord(home())).toEqual({state: RECORD_STATES.MISSING, record: {plugins: {}}})
  })

  it('writes the schema by rename and reads it back', async () => {
    await writeActivationRecord(home(), {droid: '/usr/local/bin/droid', plugins: {beta: 'sha256:b', alpha: 'sha256:a'}})
    expect(JSON.parse(await readFile(path(), 'utf8'))).toEqual({
      version: 1,
      droid: '/usr/local/bin/droid',
      plugins: {alpha: 'sha256:a', beta: 'sha256:b'},
    })
    expect(await readdir(dirname(path()))).toEqual(['activation.json'])
    expect(await readActivationRecord(home())).toEqual({
      state: RECORD_STATES.OK,
      record: {droid: '/usr/local/bin/droid', plugins: {alpha: 'sha256:a', beta: 'sha256:b'}},
    })
  })

  it('reads an unparseable or malformed record as empty and unreadable', async () => {
    for (const content of [
      '{oops',
      '[]',
      JSON.stringify({version: 1, droid: '', plugins: {}}),
      JSON.stringify({version: 1}),
    ]) {
      await seed(content)
      expect(await readActivationRecord(home())).toEqual({state: RECORD_STATES.UNREADABLE, record: {plugins: {}}})
    }
  })

  it('reads a plugin named constructor back as its own entry', async () => {
    await writeActivationRecord(home(), {droid: '/bin/droid', plugins: {constructor: 'sha256:c'}})
    const {record} = await readActivationRecord(home())
    expect(Object.entries(record.plugins)).toEqual([['constructor', 'sha256:c']])
  })

  it('reads a record of another version as empty', async () => {
    await seed(JSON.stringify({version: 2, droid: '/bin/droid', plugins: {alpha: 'h'}}))
    expect(await readActivationRecord(home())).toEqual({state: RECORD_STATES.OTHER_VERSION, record: {plugins: {}}})
  })

  it('deletes the record, and a missing one is not an error', async () => {
    await writeActivationRecord(home(), {droid: '/bin/droid', plugins: {}})
    await deleteActivationRecord(home())
    await deleteActivationRecord(home())
    expect((await readActivationRecord(home())).state).toBe(RECORD_STATES.MISSING)
  })
})
