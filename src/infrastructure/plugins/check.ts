import {stat} from 'node:fs/promises'
import {basename, resolve} from 'node:path'

import {COMPONENT_KINDS as K} from '@domain/harnesses/types'
import type {PluginFile, PluginLayout, PluginManifest, PluginPackage} from '@domain/plugins'
import {
  bareManifest,
  buildPluginPackage,
  CODEX_DIALECT,
  codexMcpFile,
  DROID_ROOT_HOOKS,
  hashPluginFiles,
  layerComponents,
  MANIFEST_PATHS,
  manifestConflict,
  NATIVE_MESSAGES,
  PLUGIN_HARNESSES,
  PLUGIN_LAYOUTS,
  readPluginLayout,
} from '@domain/plugins'

import {readPluginFiles, readRootDirs} from './files'
import {checkManifest, checkMcpConfig, checkNativeManifest, isPluginName} from './manifest'
import {checkCodexMcp, checkNativeMcp} from './mcp'

export interface PluginCheck {
  pkg?: PluginPackage
  errors: string[]
  warnings: string[]
}

const JSON_FILES: Partial<Record<string, string>> = {[K.MCP]: '', [K.LSP]: '', [K.SETTING]: '', [K.HOOK]: '/hooks.json'}

function parseJson(file: PluginFile, path = file.path): {value?: unknown; error?: string} {
  try {
    return {value: JSON.parse(new TextDecoder().decode(file.content))}
  } catch (error) {
    return {error: `${path}: not valid JSON (${error instanceof Error ? error.message : String(error)})`}
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * A hooks file is either a direct event map ({SessionStart: [...]}) or a {"hooks": {...}} wrapper around one; every
 * event value must be an array. Anything else would fail or be silently dropped when Droid reads it.
 */
function checkHooksConfig(path: string, value: unknown): string[] {
  if (!isObject(value))
    return [`${path}: hooks must be a JSON object keyed by event name or a {"hooks": {...}} wrapper`]
  const events = 'hooks' in value ? value.hooks : value
  if (!isObject(events)) return [`${path}: "hooks" must be an object keyed by event name`]
  return Object.entries(events)
    .filter(([, entries]) => !Array.isArray(entries))
    .map(([event]) => `${path}: hook event "${event}" must be an array`)
}

function readManifest(files: PluginFile[], path: string): {value?: unknown; error?: string} {
  return parseJson(files.find((file) => file.path === path)!)
}

/**
 * Spec 0006 §1–§2: the layout, then its manifest; both native manifests must agree on name and version. A package
 * without a manifest is named `name` (`label` names it in the error when that is not a valid plugin name).
 */
function checkLayoutManifest(
  files: PluginFile[],
  {name, label = name}: PackageName,
  dirs: readonly string[],
): {
  manifest?: PluginManifest
  layout?: PluginLayout
  manifestPath?: string | null
  errors: string[]
  warnings: string[]
} {
  const detected = readPluginLayout(
    files.map((file) => file.path),
    dirs,
  )
  if ('error' in detected) return {errors: [detected.error], warnings: []}
  const {layout, manifestPath} = detected
  if (manifestPath === null) {
    if (name === undefined || !isPluginName(name))
      return {errors: [NATIVE_MESSAGES.name(label ?? '.', name)], warnings: detected.warnings}
    return {
      manifest: bareManifest(name, hashPluginFiles(files)),
      layout,
      manifestPath,
      errors: [],
      warnings: detected.warnings,
    }
  }
  const raw = readManifest(files, manifestPath)
  if (raw.error) return {errors: [raw.error], warnings: detected.warnings}
  if (layout === PLUGIN_LAYOUTS.AGENT_PLUGINS) {
    const check = checkManifest(raw.value)
    return {...check, layout, manifestPath, warnings: [...detected.warnings, ...check.warnings]}
  }
  const check = checkNativeManifest(manifestPath, raw.value, hashPluginFiles(files), {layout, name, label})
  const claude = MANIFEST_PATHS[PLUGIN_LAYOUTS.CLAUDE_CODE]
  if (check.manifest && layout === PLUGIN_LAYOUTS.DROID && files.some((file) => file.path === claude)) {
    const other = readManifest(files, claude)
    const conflict = other.error ?? manifestConflict(raw.value, other.value)
    if (conflict) return {errors: [conflict], warnings: detected.warnings}
  }
  return {...check, layout, manifestPath, warnings: detected.warnings}
}

/** The name of a package without a manifest (spec 0006 §2): its `plugins[].name`, or a directory's basename. */
export interface PackageName {
  name?: string
  label?: string
}

/**
 * Static validation of package files: the layout and manifest, then every JSON component in any layer. `dirs` names
 * the directories at the package root, so an empty one counts in layout detection.
 */
export function checkPluginFiles(
  files: PluginFile[],
  name: PackageName = {},
  dirs: readonly string[] = [],
): PluginCheck {
  const {manifest, layout, manifestPath, errors, warnings} = checkLayoutManifest(files, name, dirs)
  if (!manifest || !layout || manifestPath === undefined) return {errors, warnings}
  const pkg = buildPluginPackage(manifest, files, layout, manifestPath)
  // The emitters generate forge/rules.md and forge/print-rules.cjs at the package root; a packaged file there
  // would collide with them (duplicate emitted paths).
  for (const file of files)
    if (file.path.startsWith('forge/'))
      errors.push(`${file.path}: the forge/ directory is reserved for forge-generated plugin files`)
  for (const component of layerComponents(files, layout, errors)) {
    const suffix = JSON_FILES[component.kind]
    if (suffix === undefined) continue
    const file = component.files.find((candidate) => candidate.path === component.root + suffix)!
    // Messages name on-disk paths: only Droid's root hooks.json is mapped to another path.
    const path = files.includes(file) ? file.path : DROID_ROOT_HOOKS
    const parsed = parseJson(file, path)
    if (parsed.error) errors.push(parsed.error)
    else if (component.kind === K.MCP && component.dialect) {
      const mcp = (component.dialect === CODEX_DIALECT ? checkCodexMcp : checkNativeMcp)(path, parsed.value)
      errors.push(...mcp.errors)
      warnings.push(...mcp.warnings)
    } else if (component.kind === K.MCP) errors.push(...checkMcpConfig(path, parsed.value))
    else if (component.kind === K.HOOK) errors.push(...checkHooksConfig(path, parsed.value))
  }
  // Spec 0008 §3: Codex resolves the converted paths from the server's plugin-relative cwd. Only errors are added: the
  // converted file's credential warnings repeat the source's for the same headers.
  if (!errors.length && layout !== PLUGIN_LAYOUTS.CODEX)
    for (const component of pkg.components[PLUGIN_HARNESSES.CODEX].filter(({kind}) => kind === K.MCP)) {
      const codex = JSON.parse(new TextDecoder().decode(codexMcpFile(component).file.content)) as unknown
      errors.push(...checkNativeMcp(component.files[0].path, codex, {pluginRelative: true}).errors)
    }
  return errors.length
    ? {errors, warnings: [...warnings, ...pkg.warnings]}
    : {pkg, errors, warnings: [...warnings, ...pkg.warnings]}
}

/** `validate` names a package without a manifest by the basename of its resolved path, so `validate .` works. */
export async function checkPluginDirectory(dir: string): Promise<PluginCheck> {
  if (!(await stat(dir).catch(() => null))?.isDirectory())
    return {errors: [`${dir}: not a plugin package directory`], warnings: []}
  try {
    const absolute = resolve(dir)
    return checkPluginFiles(
      await readPluginFiles(dir),
      {name: basename(absolute), label: absolute},
      await readRootDirs(dir),
    )
  } catch (error) {
    return {errors: [error instanceof Error ? error.message : String(error)], warnings: []}
  }
}
