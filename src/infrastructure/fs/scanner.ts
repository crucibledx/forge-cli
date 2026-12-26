import {existsSync, readdirSync, statSync} from 'node:fs'
import {homedir} from 'node:os'
import {join, resolve} from 'node:path'

import type {DetectionResult, HarnessDefinition} from '@domain/harnesses'

function resolvePath(projectRoot: string, homeDir: string, path: string): string {
  return path.startsWith('~/') ? join(homeDir, path.slice(2)) : join(projectRoot, path)
}

function isGlobal(path: string): boolean {
  return path.startsWith('~/')
}

/** An unreadable marker (a looping link, a folder without access) is no evidence, like an unreadable directory. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path, {throwIfNoEntry: false})?.isDirectory() ?? false
  } catch {
    return false
  }
}

function hasAnyFile(dirPath: string): boolean {
  try {
    for (const entry of readdirSync(dirPath)) {
      if (entry.startsWith('.')) continue
      const fullEntry = join(dirPath, entry)
      try {
        if (statSync(fullEntry).isFile()) return true
        if (hasAnyFile(fullEntry)) return true
      } catch {
        // skip unreadable entry
      }
    }
  } catch {
    // unreadable directory
  }
  return false
}

export function scanForHarnesses(
  projectRoot: string,
  harnesses: readonly HarnessDefinition[],
  homeDir = homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env,
): DetectionResult[] {
  return harnesses.map((harness) => detectHarness(projectRoot, homeDir, harness, env))
}

function detectHarness(
  projectRoot: string,
  homeDir: string,
  harness: HarnessDefinition,
  env: Readonly<Record<string, string | undefined>>,
): DetectionResult {
  const projectEvidence: string[] = []
  const globalEvidence: string[] = []

  // A variable naming the harness's user config directory is user-level evidence, like a `~/` directory.
  for (const name of harness.detection.env ?? []) {
    const dir = env[name]
    if (dir && existsSync(resolve(projectRoot, dir))) globalEvidence.push(`$${name} found`)
  }

  for (const dir of harness.detection.directories) {
    const fullPath = resolvePath(projectRoot, homeDir, dir)
    if (!existsSync(fullPath)) continue

    if (!hasAnyFile(fullPath)) continue
    const label = `${dir}/ found`

    if (isGlobal(dir)) globalEvidence.push(label)
    else projectEvidence.push(label)
  }

  for (const dir of harness.detection.markerDirectories ?? []) {
    const fullPath = resolvePath(projectRoot, homeDir, dir)
    if (!isDirectory(fullPath)) continue
    if (isGlobal(dir)) globalEvidence.push(`${dir}/ found`)
    else projectEvidence.push(`${dir}/ found`)
  }

  for (const file of harness.detection.files) {
    const fullPath = resolvePath(projectRoot, homeDir, file)
    if (!existsSync(fullPath)) continue

    const label = `${file} found`
    if (isGlobal(file)) globalEvidence.push(label)
    else projectEvidence.push(label)
  }

  const allEvidence = [...projectEvidence, ...globalEvidence]
  const scope = projectEvidence.length > 0 ? 'project' : globalEvidence.length > 0 ? 'global' : undefined

  return {
    id: harness.id,
    name: harness.name,
    detected: allEvidence.length > 0,
    scope,
    evidence: allEvidence.length > 0 ? allEvidence.join(', ') : undefined,
  }
}
