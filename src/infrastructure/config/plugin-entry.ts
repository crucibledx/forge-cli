import {isDeepStrictEqual} from 'node:util'

import type {YAMLMap} from 'yaml'
import {isMap, isSeq, parseDocument, YAMLSeq} from 'yaml'

import type {ProjectConfig} from '@domain/config/types'
import type {PluginConfig} from '@domain/plugins'

import {serializeProjectConfig} from './writer'

const KEY = 'plugins'

/**
 * The config file bytes with `plugin` appended to `plugins:`, edited through the YAML document so the user's comments
 * and key order stay. `config` is the whole config after the edit: a missing or unparsable file, one that is not a
 * block mapping, or an edit that would not read back as the old file plus `plugin`, falls back to its full
 * serialization.
 */
export function configWithPlugin(current: Uint8Array | null, config: ProjectConfig, plugin: PluginConfig): Buffer {
  const fallback = () => Buffer.from(serializeProjectConfig(config))
  if (current === null) return fallback()
  const doc = parseDocument(new TextDecoder('utf-8').decode(current))
  const contents = doc.contents
  if (doc.errors.length || !isMap(contents) || contents.flow) return fallback()
  const before = doc.toJS() as Record<string, unknown>
  const listed = before[KEY] ?? []
  if (!Array.isArray(listed)) return fallback()
  const node = doc.createNode(plugin) as YAMLMap
  // The documented style: one line per source, as in `source: {type: git, url: …, ref: main}`.
  const source = node.get('source', true)
  if (isMap(source)) source.flow = true
  const root = contents as YAMLMap<unknown, unknown>
  const existing = root.get(KEY, true)
  // An empty `plugins: []` would otherwise stay a flow sequence with a block mapping in it.
  const sequence = isSeq(existing) ? existing : new YAMLSeq()
  sequence.flow = false
  sequence.items.push(node)
  if (!isSeq(existing)) root.set(KEY, sequence)
  const edited = doc.toString({lineWidth: 0})
  const reread = parseDocument(edited)
  const expected = {...before, [KEY]: [...listed, plugin]}
  return reread.errors.length || !isDeepStrictEqual(reread.toJS(), expected) ? fallback() : Buffer.from(edited)
}

/**
 * The config file bytes with the `plugins:` entry named `name` deleted, edited the same way as `configWithPlugin`;
 * `config` is the whole config after the edit, serialized in full when the file cannot be edited in place.
 */
export function configWithoutPlugin(current: Uint8Array | null, config: ProjectConfig, name: string): Buffer {
  const fallback = () => Buffer.from(serializeProjectConfig(config))
  if (current === null) return fallback()
  const doc = parseDocument(new TextDecoder('utf-8').decode(current))
  const contents = doc.contents
  if (doc.errors.length || !isMap(contents) || contents.flow) return fallback()
  const before = doc.toJS() as Record<string, unknown>
  const listed = before[KEY]
  const sequence = (contents as YAMLMap<unknown, unknown>).get(KEY, true)
  if (!Array.isArray(listed) || !isSeq(sequence)) return fallback()
  const index = listed.findIndex((entry) => (entry as {name?: unknown} | null)?.name === name)
  if (index === -1) return fallback()
  sequence.items.splice(index, 1)
  // An emptied block list would print as a bare `plugins:`, which reads back as null.
  if (!sequence.items.length) sequence.flow = true
  const edited = doc.toString({lineWidth: 0})
  const reread = parseDocument(edited)
  const expected = {...before, [KEY]: listed.filter((_, position) => position !== index)}
  return reread.errors.length || !isDeepStrictEqual(reread.toJS(), expected) ? fallback() : Buffer.from(edited)
}
