import {parse as parseYaml} from 'yaml'

import type {ComponentKind} from '../harnesses/types'
import {COMPONENT_KINDS as K} from '../harnesses/types'
import {MANIFEST_PATHS, NATIVE_MESSAGES, nativeContext, nativeSlot} from './native'
import type {
  PluginComponent,
  PluginDialect,
  PluginFile,
  PluginHarnessId,
  PluginLayout,
  PluginManifest,
  PluginPackage,
} from './types'
import {FORGE_NAMESPACE, PLUGIN_HARNESS_IDS, PLUGIN_LAYOUTS, VENDOR_NAMESPACES} from './types'

const PORTABLE_KINDS = new Set<ComponentKind>([K.SKILL, K.MCP])
const SINGLE_FILES: Record<string, ComponentKind> = {
  'mcp.json': K.MCP,
  'lsp.json': K.LSP,
  'settings.json': K.SETTING,
}
const MARKDOWN_DIRS: Record<string, ComponentKind> = {
  agents: K.AGENT,
  commands: K.COMMAND,
  rules: K.RULE,
  'output-styles': K.OUTPUT_STYLE,
}
/** Directory components exist only when they carry this file. */
const REQUIRED_FILE: Partial<Record<ComponentKind, string>> = {[K.SKILL]: 'SKILL.md', [K.HOOK]: 'hooks.json'}
const LAYERS = new Set([FORGE_NAMESPACE, ...Object.values(VENDOR_NAMESPACES)])

interface Slot {
  kind: ComponentKind
  name: string
  root: string
  dialect?: PluginDialect
}

function classify(rel: string): Slot | undefined {
  const parts = rel.split('/')
  const [top, second] = parts
  if (parts.length === 1)
    return Object.hasOwn(SINGLE_FILES, top) ? {kind: SINGLE_FILES[top], name: SINGLE_FILES[top], root: top} : undefined
  if (top === 'skills' && parts.length >= 3) return {kind: K.SKILL, name: second, root: `skills/${second}`}
  if (top === 'hooks') return {kind: K.HOOK, name: 'hooks', root: 'hooks'}
  const kind = Object.hasOwn(MARKDOWN_DIRS, top) ? MARKDOWN_DIRS[top] : undefined
  if (kind && parts.length === 2 && second.endsWith('.md')) return {kind, name: second.slice(0, -3), root: rel}
}

const isSkillFile = (file: PluginFile) => file.path.endsWith('/SKILL.md')

/** Read as YAML: `paths` may be quoted or sit in a flow mapping. Frontmatter that is not YAML scopes nothing. */
function isPathScoped(content: Uint8Array): boolean {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(new TextDecoder().decode(content))
  if (!frontmatter) return false
  try {
    const data: unknown = parseYaml(frontmatter[1], {logLevel: 'error'})
    return typeof data === 'object' && data !== null && (data as Record<string, unknown>).paths != null
  } catch {
    return false
  }
}

/**
 * Components per layer. A native file can map to a component an explicit layer folder already defines (`mcp.json`
 * and `dev.crucibledx.forge/mcp.json`); that is an error in `errors`, and only the first root's files are kept.
 */
function groupLayers(
  files: PluginFile[],
  warnings: string[],
  layout: PluginLayout,
  errors: string[] = [],
): Map<string, Map<string, PluginComponent>> {
  const misplaced = new Set<string>()
  const collided = new Set<string>()
  const layers = new Map<string, Map<string, PluginComponent>>()
  const add = (origin: string, slot: Slot, root: string, file: PluginFile, diskPath = file.path) => {
    const layer = layers.get(origin) ?? layers.set(origin, new Map()).get(origin)!
    const key = `${slot.kind}:${slot.name}`
    const component = layer.get(key) ?? layer.set(key, {...slot, origin, root, files: []}).get(key)!
    if (component.root === root) component.files.push(file)
    else if (!collided.has(`${component.root}\0${root}`)) {
      collided.add(`${component.root}\0${root}`)
      errors.push(NATIVE_MESSAGES.collision(diskPath, component.root, slot.kind, slot.name))
    }
  }
  const native = layout === PLUGIN_LAYOUTS.AGENT_PLUGINS ? undefined : {layout, context: nativeContext(files, layout)}
  for (const file of files) {
    const [top] = file.path.split('/')
    const origin = LAYERS.has(top) ? top : ''
    if (native && !origin) {
      const mapped = nativeSlot(file.path, native.layout, native.context)
      // One line per message: a directory the mapping drops whole is reported once.
      if (typeof mapped === 'string') {
        if (!warnings.includes(mapped)) warnings.push(mapped)
      } else if (mapped) {
        const {origin: layer, path, ...slot} = mapped
        add(layer, slot, slot.root, path ? {...file, path} : file, file.path)
      }
      continue
    }
    const rel = origin ? file.path.slice(origin.length + 1) : file.path
    const slot = classify(rel)
    if (!slot || (!origin && !PORTABLE_KINDS.has(slot.kind))) {
      if (origin) warnings.push(`Unrecognized file in ${origin}/: ${rel} (ignored)`)
      else if (slot && !misplaced.has(slot.root)) {
        misplaced.add(slot.root)
        warnings.push(`${slot.root}: ${slot.kind} is not portable; move it under ${FORGE_NAMESPACE}/ (ignored)`)
      }
      continue
    }
    add(origin, slot, origin ? `${origin}/${slot.root}` : slot.root, file)
  }
  for (const layer of layers.values())
    for (const [key, component] of layer) {
      const required = REQUIRED_FILE[component.kind]
      if (required && !component.files.some((file) => file.path === `${component.root}/${required}`)) {
        // Spec 0007 §3: Codex finds skills at any depth, so a folder of skills without its own SKILL.md is an error.
        if (layout === PLUGIN_LAYOUTS.CODEX && component.kind === K.SKILL && component.files.some(isSkillFile))
          errors.push(NATIVE_MESSAGES.codexSkillGroup(component.root))
        else warnings.push(`${component.root} has no ${required} (ignored)`)
        layer.delete(key)
      } else if (component.kind === K.RULE) component.pathScoped = isPathScoped(component.files[0].content)
    }
  return layers
}

/**
 * Every component of every layer, including those each harness's view overrides. Files that define a component a
 * second time, from another root of the same layer, are reported in `errors`.
 */
export function layerComponents(
  files: PluginFile[],
  layout: PluginLayout = PLUGIN_LAYOUTS.AGENT_PLUGINS,
  errors: string[] = [],
): PluginComponent[] {
  return [...groupLayers(files, [], layout, errors).values()].flatMap((layer) => [...layer.values()])
}

/**
 * Group package files into components per layer, then resolve each harness's view by layer precedence. A native
 * layout maps its paths onto the same layers (spec 0006 §3) and adds none.
 */
export function buildPluginPackage(
  manifest: PluginManifest,
  files: PluginFile[],
  layout: PluginLayout = PLUGIN_LAYOUTS.AGENT_PLUGINS,
  manifestPath: string | null = MANIFEST_PATHS[layout],
): PluginPackage {
  const warnings: string[] = []
  const layers = groupLayers(files, warnings, layout)
  const components = Object.fromEntries(
    PLUGIN_HARNESS_IDS.map((harness) => {
      const merged = new Map([
        ...(layers.get('') ?? []),
        ...(layers.get(FORGE_NAMESPACE) ?? []),
        ...(layers.get(VENDOR_NAMESPACES[harness]) ?? []),
      ])
      const list = [...merged.values()].sort((a, b) => compare(a.kind, b.kind) || compare(a.name, b.name))
      return [harness, list]
    }),
  ) as Record<PluginHarnessId, PluginComponent[]>
  return {manifest, layout, manifestPath, files, components, warnings}
}

export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
