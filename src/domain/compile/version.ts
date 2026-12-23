import {hashDelivered} from '../plugins/hash'
import {compare} from '../plugins/package'
import type {DeliveredFiles, PluginManifest} from '../plugins/types'

/** Covers every byte compile and emit produce for a compiled harness; bump when either changes (§5). */
export const COMPILER_VERSION = 11

/** SemVer 2.0.0 with the optional prerelease and build groups captured (same shape as SEMVER in the plugin schema). */
const SEMVER_PARSE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/

export const VERSION_SUFFIX_STYLES = {BUILD: 'build', PRERELEASE: 'prerelease'} as const
export type VersionSuffixStyle = (typeof VERSION_SUFFIX_STYLES)[keyof typeof VERSION_SUFFIX_STYLES]

/**
 * The emitted version of a compiled plugin (spec 0005 §5): the source version rebuilt from parsed SemVer fields
 * with the compile suffix appended. Build style keeps precedence: `1.2.3` → `1.2.3+c.deadbee5`,
 * `1.2.3+vendor.1` → `1.2.3+vendor.1.c.deadbee5`. Prerelease style appends to the prerelease instead and keeps
 * source build metadata: `1.2.3` → `1.2.3-c-deadbee5`, `1.2.3-rc.1+vendor.1` → `1.2.3-rc.1.c-deadbee5+vendor.1`.
 * The prerelease tag is one hyphen-joined identifier: a separate all-digit hex identifier with a leading zero
 * (`c.01234567`) is not SemVer, while build identifiers may have leading zeros.
 */
export function emittedVersion(source: string, suffix: string, style: VersionSuffixStyle): string {
  const parsed = SEMVER_PARSE.exec(source)
  if (!parsed) throw new Error(`Cannot build an emitted version from non-SemVer source version: ${source}`)
  const [, major, minor, patch, prerelease, build] = parsed
  const preTag = `c-${suffix}`
  const buildTag = `c.${suffix}`
  const pre =
    style === VERSION_SUFFIX_STYLES.PRERELEASE ? (prerelease ? `${prerelease}.${preTag}` : preTag) : prerelease
  const meta = style === VERSION_SUFFIX_STYLES.BUILD ? (build ? `${build}.${buildTag}` : buildTag) : build
  return `${major}.${minor}.${patch}${pre ? `-${pre}` : ''}${meta ? `+${meta}` : ''}`
}

/**
 * A harness's source version (spec 0006 §2): a declared version as is; a synthesized `0.0.0+content-<h>` keeps its
 * build metadata in build style and moves the tag into the prerelease in prerelease style (`0.0.0-content-<h>`).
 */
export function harnessSourceVersion(manifest: PluginManifest, style: VersionSuffixStyle | undefined): string {
  return manifest.synthesized && style === VERSION_SUFFIX_STYLES.PRERELEASE
    ? manifest.version.replace('+', '-')
    : manifest.version
}

/** First 8 hex of a hash, the emitted-version suffix (spec 0005 §5). */
export const versionSuffix = (hash: string): string => hash.slice(0, 8)

/** Deterministic ordering for compile records. */
export const compareIds = compare
const decoder = new TextDecoder()
const encoder = new TextEncoder()
const CANONICAL_MANIFEST = '.claude-plugin/plugin.json'

/**
 * Stamps the emitted version into a delivered tree (spec 0005 §5): the canonical manifest is the only file that
 * carries the version. `outputs[<harness>]` is then hashed over these final bytes.
 */
export function applyEmittedVersion(
  files: readonly {path: string; content: Uint8Array; executable?: boolean}[],
  version: string,
) {
  return files.map((file) => {
    if (file.path !== CANONICAL_MANIFEST) return file
    const manifest = JSON.parse(decoder.decode(file.content)) as Record<string, unknown>
    manifest.version = version
    return {...file, content: encoder.encode(JSON.stringify(manifest, null, 2) + '\n')}
  })
}

/**
 * The final tree of a package whose bytes compile changed (spec 0005 §5): the emitted version takes its suffix from
 * the unstamped tree's hash, computed with the source version in place, and is then stamped into the tree.
 */
export function stampEmitted(
  delivered: DeliveredFiles,
  sourceVersion: string,
  style: VersionSuffixStyle,
): {version: string; delivered: DeliveredFiles} {
  const version = emittedVersion(sourceVersion, versionSuffix(hashDelivered(delivered)), style)
  return {version, delivered: {...delivered, plugin: applyEmittedVersion(delivered.plugin, version)}}
}
