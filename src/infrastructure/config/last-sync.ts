import {isDeepStrictEqual} from 'node:util'

import {isMap, isScalar, parseDocument, Scalar, stringify as stringifyYaml} from 'yaml'

import type {ProjectConfig} from '@domain/config/types'

import {ALIAS_STATUSES, byteOffsetOf, renameAssistantsKey} from './alias'
import {serializeProjectConfig} from './writer'

const KEY = 'lastSync'
const NEWLINE = 0x0a
const CR = 0x0d
const HASH = 0x23

/**
 * The config file bytes with only the top-level `lastSync` value replaced, or appended when the key is absent, so a
 * sync keeps the user's comments, key order and styles. A canonical `assistants:` key is renamed as the first write
 * would. A file that cannot be edited in place (missing, unparsable, not a block mapping, `lastSync` not a scalar,
 * an explicit document end) falls back to the full serialization, as does any edit that would not read back as the
 * same config with the new `lastSync`.
 */
export function configWithLastSync(current: Uint8Array | null, config: ProjectConfig, lastSync: string): Buffer {
  const fallback = () => Buffer.from(serializeProjectConfig({...config, lastSync}))
  if (current === null) return fallback()
  const renamed = renameAssistantsKey(current)
  const original = renamed.status === ALIAS_STATUSES.CONVERTED ? renamed.bytes : Buffer.from(current)
  const doc = parseDocument(decode(original))
  const contents = doc.contents
  // After `...` an appended key would start a second document.
  if (doc.errors.length || !isMap(contents) || contents.flow || doc.directives.docEnd) return fallback()
  // The document's own YAML version decides how the timestamp must be quoted: 1.1 would read it back as a date.
  const value = Buffer.from(stringifyYaml(lastSync, {version: doc.directives.yaml.version}).trimEnd())
  const pair = contents.items.find((item) => isScalar(item.key) && item.key.value === KEY)
  let edited: Buffer | undefined
  if (pair) edited = isScalar(pair.value) ? replaceScalar(original, pair.value, value) : undefined
  else edited = append(original, contents.range?.[0], value)
  if (edited === undefined) return fallback()
  // The splices above work on source positions; anything YAML can express that they misjudge must not reach disk.
  const reread = parseDocument(decode(edited), {version: doc.directives.yaml.version})
  const expected = {...doc.toJS(), [KEY]: lastSync}
  return reread.errors.length || !isDeepStrictEqual(reread.toJS(), expected) ? fallback() : edited
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes)
}

function replaceScalar(original: Buffer, scalar: Scalar, value: Buffer): Buffer | undefined {
  if (!scalar.range) return undefined
  const start = byteOffsetOf(original, scalar.range[0])
  const end = byteOffsetOf(original, scalar.range[1])
  if (start === undefined || end === undefined) return undefined
  if (scalar.type !== Scalar.BLOCK_LITERAL && scalar.type !== Scalar.BLOCK_FOLDED) {
    return Buffer.concat([original.subarray(0, start), value, original.subarray(end)])
  }
  // A block scalar's range runs from its `|`/`>` header through its terminating line break; the header may carry a
  // comment that belongs to the user.
  const lineEnd = original.indexOf(NEWLINE, start)
  let headerEnd = lineEnd === -1 || lineEnd > end ? end : lineEnd
  if (original[headerEnd - 1] === CR) headerEnd--
  const hash = original.indexOf(HASH, start)
  let comment: Buffer = Buffer.alloc(0)
  if (hash !== -1 && hash < headerEnd) {
    let commentStart = hash
    while (original[commentStart - 1] === 0x20 || original[commentStart - 1] === 0x09) commentStart--
    comment = original.subarray(commentStart, headerEnd)
  }
  let breakStart = end
  if (original[breakStart - 1] === NEWLINE) breakStart--
  if (breakStart < end && original[breakStart - 1] === CR) breakStart--
  return Buffer.concat([original.subarray(0, start), value, comment, original.subarray(breakStart)])
}

function append(original: Buffer, mappingStart: number | undefined, value: Buffer): Buffer | undefined {
  const start = mappingStart === undefined ? undefined : byteOffsetOf(original, mappingStart)
  if (start === undefined) return undefined
  // A mapping's entries share the indentation of the line it starts on, whatever precedes its first key there
  // (`? `, an anchor, a tag).
  const lineStart = start === 0 ? 0 : original.lastIndexOf(NEWLINE, start - 1) + 1
  let indent = 0
  while (original[lineStart + indent] === 0x20) indent++
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const separator = original.length && original[original.length - 1] !== NEWLINE ? eol : ''
  return Buffer.concat([original, Buffer.from(`${separator}${' '.repeat(indent)}${KEY}: `), value, Buffer.from(eol)])
}
