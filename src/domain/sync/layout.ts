import {getAllHarnesses} from '../harnesses/registry'
import type {HarnessDefinition} from '../harnesses/types'
import type {SourceFile} from './types'

export const SOURCE_LAYOUTS = {
  CANONICAL: 'canonical',
  PRE_STRUCTURED: 'pre-structured',
  HYBRID: 'hybrid',
} as const

export type SourceLayout = (typeof SOURCE_LAYOUTS)[keyof typeof SOURCE_LAYOUTS]

export const SOURCE_LAYOUT_OPTIONS = {
  AUTO: 'auto',
  CANONICAL: SOURCE_LAYOUTS.CANONICAL,
  PRE_STRUCTURED: SOURCE_LAYOUTS.PRE_STRUCTURED,
} as const

export type SourceLayoutOption = (typeof SOURCE_LAYOUT_OPTIONS)[keyof typeof SOURCE_LAYOUT_OPTIONS]

export const SOURCE_LAYOUT_VALUES = Object.values(SOURCE_LAYOUT_OPTIONS) as [
  SourceLayoutOption,
  ...SourceLayoutOption[],
]

/**
 * Folders several tools read: `.agents/` holds Codex skills and also, for example, a Codex plugin marketplace. A
 * destination there claims only its own folder, and other files there belong to no harness.
 */
const SHARED_ROOTS = new Set(['.agents'])

/** The folder a destination makes a harness's: its first segment, or the whole destination in a shared root. */
export function harnessFolder(destination: string): string {
  const segments = destination.split('/').filter(Boolean)
  return SHARED_ROOTS.has(segments[0]) ? segments.join('/') : (segments[0] ?? '')
}

/** The folder of `dirs` that holds `path`, matched as a path prefix. */
export function harnessDirOf(path: string, dirs: Iterable<string>): string | undefined {
  for (const dir of dirs) if (path.startsWith(`${dir}/`)) return dir
  return undefined
}

/** A file in a shared root, which signals no layout and is never reported as unmatched. */
export const inSharedRoot = (path: string) => SHARED_ROOTS.has(path.split('/')[0])

/**
 * Known harness folders that signal a pre-structured source, e.g. `.claude` or `.agents/skills`.
 * Maps folder → harness id.
 */
export function getHarnessDirMap(harnesses: readonly HarnessDefinition[] = getAllHarnesses()): Record<string, string> {
  const map: Record<string, string> = {}
  for (const harness of harnesses) {
    for (const mapping of harness.targetMappings) {
      const folder = harnessFolder(mapping.destination.project)
      if (folder && !map[folder]) {
        map[folder] = harness.id
      }
    }
  }
  return map
}

/**
 * Detect whether source files follow a canonical, pre-structured, or hybrid layout.
 * Hybrid: source contains both harness-specific dirs and canonical files.
 */
export function detectSourceLayout(files: SourceFile[]): SourceLayout {
  const harnessDirs = Object.keys(getHarnessDirMap())
  let hasPreStructured = false
  let hasCanonical = false

  for (const file of files) {
    if (harnessDirOf(file.relativePath, harnessDirs)) {
      hasPreStructured = true
    } else if (!inSharedRoot(file.relativePath)) {
      hasCanonical = true
    }
    if (hasPreStructured && hasCanonical) return SOURCE_LAYOUTS.HYBRID
  }

  return hasPreStructured ? SOURCE_LAYOUTS.PRE_STRUCTURED : SOURCE_LAYOUTS.CANONICAL
}

/**
 * Partition source files into pre-structured (in a harness folder) and canonical (everything else).
 */
export function partitionByLayout(files: SourceFile[]): {preStructured: SourceFile[]; canonical: SourceFile[]} {
  const harnessDirs = Object.keys(getHarnessDirMap())
  const preStructured: SourceFile[] = []
  const canonical: SourceFile[] = []

  for (const file of files) {
    if (harnessDirOf(file.relativePath, harnessDirs)) {
      preStructured.push(file)
    } else {
      canonical.push(file)
    }
  }

  return {preStructured, canonical}
}
