import {parseTree} from 'jsonc-parser'

import {COMPONENT_KINDS as K} from '../../harnesses/types'
import {codexMcpFile} from '../codex'
import {codexHooks} from '../dialect'
import {isBareHookMap} from '../hooks'
import {deliveredAssets} from '../native'
import type {DeliveredFiles, PluginComponent, PluginFile, PluginManifest, PluginPackage} from '../types'
import {CODEX_EXTENSION_KEYS, CODEX_METADATA_FIELDS, PLUGIN_HARNESSES, PLUGIN_LAYOUTS} from '../types'
import {canonicalPlacement, sortPluginFiles, textFile} from './canonical'

const MANIFEST = '.codex-plugin/plugin.json'
const HOOKS_FILE = 'hooks/hooks.json'
const decoder = new TextDecoder()
const encoder = new TextEncoder()

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Spec 0008 §2: the Codex manifest of a non-Codex package, fields in the spec's order. */
function codexManifest({name, version, description, metadata = {}, openai = {}}: PluginManifest): PluginFile {
  const carried = (keys: readonly string[], from: Record<string, unknown>) =>
    keys.filter((key) => Object.hasOwn(from, key)).map((key) => [key, from[key]])
  const document = Object.fromEntries([
    ['name', name],
    ['version', version],
    ...(description === undefined ? [] : [['description', description]]),
    ...carried(CODEX_METADATA_FIELDS, metadata),
    ...carried(CODEX_EXTENSION_KEYS, openai),
  ])
  return textFile(MANIFEST, JSON.stringify(document, null, 2) + '\n')
}

/**
 * Sets a top-level string property, touching no other byte: an existing value is replaced where it is, and a new
 * property at `index` copies the spacing of the object's first property, so compact and tab-indented manifests keep
 * their style. jsonc-parser's formatter would reflow the surrounding text instead.
 */
function setManifestString(text: string, key: string, value: string, index: number): string {
  const root = parseTree(text)
  const properties = root?.children ?? []
  const existing = properties.findLast((property) => property.children?.[0].value === key)?.children?.[1]
  if (existing)
    return text.slice(0, existing.offset) + JSON.stringify(value) + text.slice(existing.offset + existing.length)
  if (!root) return text
  const [first] = properties
  if (!first)
    return `${text.slice(0, root.offset + 1)}${JSON.stringify(key)}: ${JSON.stringify(value)}${text.slice(root.offset + 1)}`
  const [firstKey, firstValue] = first.children!
  const entry =
    JSON.stringify(key) + text.slice(firstKey.offset + firstKey.length, firstValue.offset) + JSON.stringify(value)
  const lead = text.slice(root.offset + 1, first.offset)
  if (index === 0) return text.slice(0, first.offset) + entry + ',' + lead + text.slice(first.offset)
  const previous = properties[index - 1]
  const end = previous.offset + previous.length
  return text.slice(0, end) + ',' + lead + entry + text.slice(end)
}

/**
 * Spec 0008 §2: a Codex package's own manifest with only the targeted edits that keep the installed plugin named and
 * versioned as forge locked it: Codex would otherwise take the directory name or the raw version string.
 */
function editedCodexManifest(file: PluginFile, {name, version}: PluginManifest): PluginFile {
  const text = decoder.decode(file.content)
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return file
  }
  if (!isObject(raw)) return file
  let out = text
  if (raw.name === undefined || (typeof raw.name === 'string' && raw.name.trim() === ''))
    out = setManifestString(out, 'name', name, 0)
  if (raw.version !== version) {
    const keys = (parseTree(out)?.children ?? []).map((property) => property.children?.[0].value)
    out = setManifestString(out, 'version', version, keys.indexOf('name') + 1)
  }
  return out === text ? file : {...file, content: encoder.encode(out)}
}

/** Claude Code's hook shape inside `{"hooks": …}`, which Codex reads; a wrapped file keeps its bytes. */
function hooksFile(component: PluginComponent, file: PluginFile): PluginFile {
  const {text} = codexHooks(decoder.decode(file.content), component.dialect)
  let document: unknown
  try {
    document = JSON.parse(text)
  } catch {
    return {...file, path: HOOKS_FILE}
  }
  return isBareHookMap(document)
    ? textFile(HOOKS_FILE, JSON.stringify({hooks: document}, null, 2) + '\n')
    : {...file, path: HOOKS_FILE, content: encoder.encode(text)}
}

function placed(component: PluginComponent): PluginFile[] {
  if (component.kind === K.HOOK)
    return component.files.map((file) => {
      const path = `hooks${file.path.slice(component.root.length)}`
      return path === HOOKS_FILE ? hooksFile(component, file) : {...file, path}
    })
  if (component.kind === K.MCP) return [codexMcpFile(component).file]
  if (component.kind !== K.SKILL && component.kind !== K.COMMAND) return []
  return component.files.flatMap((file) => canonicalPlacement(component, file) ?? [])
}

/**
 * The `codex` emitter (spec 0008 §2): Codex's `.codex-plugin/` layout, which in 0.179.0 is the only one whose commands
 * Codex migrates to skills. A Codex package is delivered as it is, apart from the manifest's name and version; any
 * other package gets a generated manifest, its skills, commands, hooks, MCP config and assets, and nothing Codex
 * plugins do not load.
 */
export function emitCodex(pkg: PluginPackage): DeliveredFiles {
  if (pkg.layout === PLUGIN_LAYOUTS.CODEX)
    return {
      plugin: sortPluginFiles(
        pkg.files.map((file) => (file.path === pkg.manifestPath ? editedCodexManifest(file, pkg.manifest) : file)),
      ),
    }
  const components = pkg.components[PLUGIN_HARNESSES.CODEX].flatMap(placed)
  return {plugin: sortPluginFiles([codexManifest(pkg.manifest), ...deliveredAssets(pkg), ...components])}
}
