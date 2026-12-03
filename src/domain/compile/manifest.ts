import type {PluginHarnessId, PluginScope} from '../plugins/types'
import {canonicalDocument} from './canonical'
import type {CompileInputs} from './inputs'
import type {ListingId} from './listing'
import type {CompileDiagnostic, CompileManifest, ListingBudget, ManifestComponent} from './types'

/** The compile manifest document (spec 0005 §5): canonical JSON, no timestamps, no per-machine value. */
export function compileManifestDocument(input: {
  harness: PluginHarnessId
  scope: PluginScope
  enabled: boolean
  compiler: number
  inputs: CompileInputs
  components: ManifestComponent[]
  diagnostics: CompileDiagnostic[]
  budget: Record<ListingId, ListingBudget>
  variant: string
}): CompileManifest {
  return {
    schema: 1,
    harness: input.harness,
    scope: input.scope,
    enabled: input.enabled,
    compiler: input.compiler,
    inputs: input.inputs.hash,
    inputParts: input.inputs.parts,
    components: input.components,
    diagnostics: input.diagnostics,
    budget: input.budget,
    profile: null,
    variant: input.variant,
  }
}

export const serializeCompileManifest = (manifest: CompileManifest): string => canonicalDocument(manifest)
