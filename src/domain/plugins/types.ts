import type {ComponentKind} from '../harnesses/types'

export const PLUGIN_HARNESSES = {CLAUDE_CODE: 'claude-code', DROID: 'droid', CODEX: 'codex'} as const
export type PluginHarnessId = (typeof PLUGIN_HARNESSES)[keyof typeof PLUGIN_HARNESSES]
export const PLUGIN_HARNESS_IDS: readonly PluginHarnessId[] = Object.values(PLUGIN_HARNESSES)
/** The format a native file is written in: a harness's, or Codex's (spec 0007), which is also a target (spec 0008). */
export const CODEX_DIALECT = 'codex'
export type PluginDialect = PluginHarnessId | typeof CODEX_DIALECT

export const FORGE_NAMESPACE = 'dev.crucibledx.forge'
/** A harness's own extension folder wins over `dev.crucibledx.forge/`, which wins over portable components. */
export const VENDOR_NAMESPACES: Readonly<Record<PluginHarnessId, string>> = {
  [PLUGIN_HARNESSES.CLAUDE_CODE]: 'com.anthropic',
  [PLUGIN_HARNESSES.DROID]: 'ai.factory',
  [PLUGIN_HARNESSES.CODEX]: 'com.openai',
}

/** Manifest metadata the Codex manifest carries, in the order it writes them (spec 0008 §2). */
export const CODEX_METADATA_FIELDS = ['author', 'homepage', 'repository', 'license', 'keywords'] as const
/** The `extensions["com.openai"]` keys a `.codex-plugin/plugin.json` reads the same way (`agent_plugin_manifest.rs`). */
export const CODEX_EXTENSION_KEYS = ['interface', 'apps'] as const

/** A package file; `path` is relative to the package root and always uses `/`. */
export interface PluginFile {
  path: string
  content: Uint8Array
  /** POSIX executable bit, carried to the cache and emitted trees; never part of a hash. */
  executable?: boolean
}

export interface PluginManifest {
  name: string
  version: string
  description?: string
  forge: {minForgeVersion?: string; harnesses?: string[]}
  /** Native manifests only: fields copied verbatim into the Claude Code tree's manifest (spec 0006 §2). */
  passThrough?: Record<string, unknown>
  /** Native manifests only: behavior fields neither harness receives, with the report text when it is not 0006's. */
  droppedFields?: Array<{field: string; detail?: string}>
  /** Why `version` was synthesized from the content hash (spec 0006 §2); absent for a declared version. */
  synthesized?: VersionSynthesized
  /** The source manifest's {@link CODEX_METADATA_FIELDS}, as written; only the Codex tree's manifest carries them. */
  metadata?: Record<string, unknown>
  /** Agent Plugins only: `extensions["com.openai"]`, which the Codex tree's manifest reads (spec 0008 §2). */
  openai?: Record<string, unknown>
}

export const VERSION_SYNTHESIZED = {NO_VERSION: 'no-version', NO_MANIFEST: 'no-manifest'} as const
export type VersionSynthesized = (typeof VERSION_SYNTHESIZED)[keyof typeof VERSION_SYNTHESIZED]

/** Spec 0006 §1: the source layout a package is read in. Native layouts are read in place, never written. */
export const PLUGIN_LAYOUTS = {
  AGENT_PLUGINS: 'agent-plugins',
  DROID: 'droid',
  CLAUDE_CODE: 'claude-code',
  CODEX: 'codex',
} as const
export type PluginLayout = (typeof PLUGIN_LAYOUTS)[keyof typeof PLUGIN_LAYOUTS]
export type NativeLayout = Exclude<PluginLayout, typeof PLUGIN_LAYOUTS.AGENT_PLUGINS>

export interface PluginComponent {
  kind: ComponentKind
  name: string
  /** Layer the component came from: `''` for portable, otherwise the extension namespace. */
  origin: string
  /** Package path of the component's file or directory. */
  root: string
  files: PluginFile[]
  /** Rules only: the frontmatter declares `paths`. */
  pathScoped?: boolean
  /** The format a native file is written in; Agent Plugins components have none. */
  dialect?: PluginDialect
}

/** The parsed package. Emitters read only this record. */
export interface PluginPackage {
  manifest: PluginManifest
  layout: PluginLayout
  /** `null` for a Claude Code plugin without a manifest (spec 0006 §1). */
  manifestPath: string | null
  files: PluginFile[]
  components: Record<PluginHarnessId, PluginComponent[]>
  warnings: string[]
}

export const PLUGIN_SCOPES = {PROJECT: 'project', USER: 'user'} as const
export type PluginScope = (typeof PLUGIN_SCOPES)[keyof typeof PLUGIN_SCOPES]

export type PluginSourceConfig =
  {type: 'local'; path: string} | {type: 'git'; url: string; path?: string; ref?: string; branch?: string}

export interface PluginConfig {
  name: string
  source: PluginSourceConfig
  harnesses?: string[]
  scope?: PluginScope
}

export const PORTABILITY_STATUSES = {
  ADAPTED: 'adapted',
  APPROXIMATED: 'approximated',
  DROPPED: 'dropped',
  /** Delivered, with a behavior change the user must act on (spec 0006 §4: `commandRegex` removed). */
  WARNING: 'warning',
} as const
export type PortabilityStatus = (typeof PORTABILITY_STATUSES)[keyof typeof PORTABILITY_STATUSES]

export interface PortabilityEntry {
  /**
   * `manifest` for a manifest field, `name` set to the field (spec 0006 §2); `file` for a package asset, `name` set to
   * its path (spec 0007 §5).
   */
  kind: ComponentKind | 'manifest' | 'file'
  name: string
  status: PortabilityStatus
  detail: string
}

/** Everything forge delivers to one harness for one plugin, keyed scope-independently for `outputs` hashing. */
export interface DeliveredFiles {
  plugin: PluginFile[]
  claudeRules?: PluginFile[]
}
