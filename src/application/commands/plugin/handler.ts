import {homedir} from 'node:os'
import {resolve} from 'node:path'

import type {PortabilityEntry} from '@domain/plugins'
import {layoutLines, portabilityReport, portabilitySummary} from '@domain/plugins'
import * as renderer from '@infrastructure/cli/renderer'
import {checkPluginDirectory, installedCopyCheck} from '@infrastructure/plugins'

import {CommandError} from '../types'
import {PLUGIN_MESSAGES as M} from './messages'

export async function runPlugin(): Promise<void> {
  throw new CommandError(M.missingSubcommand, M.missingSubcommandHint)
}

export async function runPluginValidate(path: string | undefined, options: {json?: boolean}): Promise<void> {
  const shown = path ?? '.'
  const dir = resolve(process.cwd(), shown)
  const check = await checkPluginDirectory(dir)
  const installedCopy = await installedCopyCheck(shown, dir, homedir())
  if (installedCopy) check.warnings.unshift(installedCopy)
  const portability: Record<string, PortabilityEntry[]> = check.pkg ? portabilityReport(check.pkg) : {}
  const summary = check.pkg ? Object.values(portabilitySummary(check.pkg)) : []
  if (options.json) {
    const result = {
      valid: !check.errors.length,
      name: check.pkg?.manifest.name ?? null,
      version: check.pkg?.manifest.version ?? null,
      versionSynthesized: check.pkg?.manifest.synthesized !== undefined,
      layout: check.pkg?.layout ?? null,
      manifestPath: check.pkg?.manifestPath ?? null,
      errors: check.errors,
      warnings: check.warnings,
      portability,
      summary,
    }
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
    if (check.errors.length) process.exitCode = 1
    return
  }
  check.warnings.forEach(renderer.renderWarning)
  if (!check.pkg) {
    check.errors.forEach((error) => renderer.renderError(error))
    throw new CommandError(M.validate.invalid(shown), M.validate.invalidHint)
  }
  renderer.renderSuccess(M.validate.valid(check.pkg.manifest.name, check.pkg.manifest.version))
  layoutLines(check.pkg).forEach((line, index) => renderer.render(index ? `  ${line}` : line))
  for (const [harness, entries] of Object.entries(portability)) {
    renderer.render(M.validate.portability(harness))
    if (!entries.length) renderer.renderDim(`  ${M.validate.allNative}`)
    for (const entry of entries) renderer.render(`  ${entry.status} ${entry.kind} ${entry.name}: ${entry.detail}`)
  }
  summary.forEach((line) => renderer.render(line))
}
