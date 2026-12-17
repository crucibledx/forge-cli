import {COMPONENT_KINDS as K} from '../../harnesses/types'
import {isBareHookMap} from '../hooks'
import type {DeliveredFiles, PluginFile, PluginPackage} from '../types'
import {PLUGIN_HARNESSES} from '../types'
import {emitCanonical, mapPluginVariables, sortPluginFiles, textFile} from './canonical'

const HOOKS_FILE = 'hooks/hooks.json'
const decoder = new TextDecoder()

/** The forge-owned rule file a Claude Code plugin rule becomes, in `.claude/rules/` or `~/.claude/rules/`. */
export const claudeRuleFileName = (plugin: string, rule: string) => `${plugin}--${rule}.md`

/**
 * The `claude` emitter: the canonical layout plus `.lsp.json`, with rules delivered as rule files outside the plugin
 * (`paths` frontmatter kept), settings dropped and a bare hooks event map wrapped in `{"hooks": …}`.
 */
export function emitClaude(pkg: PluginPackage): DeliveredFiles {
  const components = pkg.components[PLUGIN_HARNESSES.CLAUDE_CODE]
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

/** Claude Code fails to load a `hooks.json` without the `{"hooks": …}` wrapper; a wrapped file keeps its bytes. */
function wrappedHooks(file: PluginFile): PluginFile {
  const document: unknown = JSON.parse(decoder.decode(file.content))
  return isBareHookMap(document) ? textFile(HOOKS_FILE, JSON.stringify({hooks: document}, null, 2) + '\n') : file
}
