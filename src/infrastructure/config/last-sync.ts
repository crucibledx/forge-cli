import {isMap, isScalar, parseDocument, stringify as stringifyYaml} from 'yaml'

import type {ProjectConfig} from '@domain/config/types'

import {ALIAS_STATUSES, byteOffsetOf, renameAssistantsKey} from './alias'
import {serializeProjectConfig} from './writer'

const KEY = 'lastSync'

/**
 * The config file bytes with only the top-level `lastSync` value replaced, or appended when the key is absent, so a
 * sync keeps the user's comments, key order and styles. A canonical `assistants:` key is renamed as the first write
 * would. A file that cannot be edited in place (missing, unparsable, not a block mapping, `lastSync` not a scalar)
 * falls back to the full serialization.
 */
export function configWithLastSync(current: Uint8Array | null, config: ProjectConfig, lastSync: string): Buffer {
  const fallback = () => Buffer.from(serializeProjectConfig({...config, lastSync}))
  if (current === null) return fallback()
  const renamed = renameAssistantsKey(current)
  const original = renamed.status === ALIAS_STATUSES.CONVERTED ? renamed.bytes : Buffer.from(current)
  const text = new TextDecoder('utf-8').decode(original)
  const doc = parseDocument(text)
  const contents = doc.contents
  // An explicit document end marker would leave an appended key outside the document.
  if (doc.errors.length || !isMap(contents) || contents.flow || /^\.\.\.[ \t]*$/m.test(text)) return fallback()
  const value = Buffer.from(stringifyYaml(lastSync).trimEnd())
  const pair = contents.items.find((item) => isScalar(item.key) && item.key.value === KEY)
  if (pair) {
    const range = isScalar(pair.value) ? pair.value.range : undefined
    const start = range && byteOffsetOf(original, range[0])
    const end = range && byteOffsetOf(original, range[1])
    if (start === undefined || end === undefined) return fallback()
    return Buffer.concat([original.subarray(0, start), value, original.subarray(end)])
  }
  const first = contents.items[0]?.key
  const keyStart = isScalar(first) ? first.range?.[0] : undefined
  if (keyStart === undefined) return fallback()
  const indent = keyStart - (text.lastIndexOf('\n', keyStart - 1) + 1)
  const separator = original.length && original[original.length - 1] !== 0x0a ? '\n' : ''
  return Buffer.concat([original, Buffer.from(`${separator}${' '.repeat(indent)}${KEY}: `), value, Buffer.from('\n')])
}
