import {COMPONENT_KINDS as K} from '../../harnesses/types'
import {droidHooksForClaude, isDialectConfig, rewriteDroidVariables} from '../dialect'
import {isBareHookMap} from '../hooks'
import type {DeliveredFiles, PluginComponent, PluginFile, PluginPackage} from '../types'
import {PLUGIN_HARNESSES} from '../types'
import {emitCanonical, mapPluginVariables, sortPluginFiles, textFile} from './canonical'

const HOOKS_FILE = 'hooks/hooks.json'
const decoder = new TextDecoder()
const encoder = new TextEncoder()

/** The forge-owned rule file a Claude Code plugin rule becomes, in `.claude/rules/` or `~/.claude/rules/`. */
export const claudeRuleFileName = (plugin: string, rule: string) => `${plugin}--${rule}.md`

/**
 * The `claude` emitter: the canonical layout plus `.lsp.json`, with rules delivered as rule files outside the plugin
 * (`paths` frontmatter kept), settings dropped and a bare hooks event map wrapped in `{"hooks": …}`.
 */
export function emitClaude(source: PluginPackage): DeliveredFiles {
  const components = source.components[PLUGIN_HARNESSES.CLAUDE_CODE].map(fromDroid)
  const pkg = {...source, components: {...source.components, [PLUGIN_HARNESSES.CLAUDE_CODE]: components}}
  const lsp = components
    .filter((component) => component.kind === K.LSP)
    .map((component) =>
      component.dialect
        ? {...component.files[0], path: '.lsp.json'}
        : textFile('.lsp.json', mapPluginVariables(decoder.decode(component.files[0].content))),
    )
  const claudeRules = components
    .filter((component) => component.kind === K.RULE)
    .map((rule): PluginFile => ({
      path: claudeRuleFileName(pkg.manifest.name, rule.name),
      content: rule.files[0].content,
    }))
  const canonical = emitCanonical(pkg, PLUGIN_HARNESSES.CLAUDE_CODE).map((file) =>
    file.path === HOOKS_FILE ? wrappedHooks(file) : file,
  )
  return {
    plugin: sortPluginFiles([...canonical, ...lsp]),
    claudeRules: sortPluginFiles(claudeRules),
  }
}

/**
 * Spec 0006 §4: a Droid-dialect component's JSON config with Droid's variables renamed, and its hooks without the
 * `commandRegex` Claude Code cannot honor. Droid sets both variable names, so only Claude's copy changes. Tool names
 * are compile's (§5).
 */
function fromDroid(component: PluginComponent): PluginComponent {
  if (component.dialect !== PLUGIN_HARNESSES.DROID) return component
  const files = component.files.map((file) => {
    if (!isDialectConfig(component, file)) return file
    const text = rewriteDroidVariables(decoder.decode(file.content))
    if (component.kind !== K.HOOK) return {...file, content: encoder.encode(text)}
    const document: unknown = JSON.parse(text)
    const {changed} = droidHooksForClaude(document)
    return {...file, content: encoder.encode(changed ? JSON.stringify(document, null, 2) + '\n' : text)}
  })
  return {...component, files}
}

/** Claude Code fails to load a `hooks.json` without the `{"hooks": …}` wrapper; a wrapped file keeps its bytes. */
function wrappedHooks(file: PluginFile): PluginFile {
  const document: unknown = JSON.parse(decoder.decode(file.content))
  return isBareHookMap(document) ? textFile(HOOKS_FILE, JSON.stringify({hooks: document}, null, 2) + '\n') : file
}
