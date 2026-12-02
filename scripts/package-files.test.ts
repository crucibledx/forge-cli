import {readFileSync} from 'node:fs'
import {dirname, join, relative, resolve} from 'node:path'

import {expect, it} from 'bun:test'

import pkg from '../package.json'
import tsconfig from '../tsconfig.json'
import {repositoryRoot} from './repository-root'

/** npm always packs these root files, whatever `files` says. */
const ALWAYS_PACKED = /^(package\.json|README(\..*)?|LICENSE(\..*)?|CHANGELOG(\..*)?)$/i
const STATIC = /^\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/gm
const DYNAMIC = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g

const isPacked = (path: string) =>
  ALWAYS_PACKED.test(path) || pkg.files.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry))

/** Repository-relative target of a local import (relative or tsconfig alias); null for packages and builtins. */
function localTarget(file: string, specifier: string): string | null {
  if (specifier.startsWith('.'))
    return relative(repositoryRoot, resolve(dirname(join(repositoryRoot, file)), specifier))
  for (const [alias, [target]] of Object.entries(tsconfig.compilerOptions.paths)) {
    const prefix = alias.replace(/\*$/, '')
    if (specifier.startsWith(prefix))
      return relative(repositoryRoot, join(repositoryRoot, target.replace(/\*$/, ''), specifier.slice(prefix.length)))
  }
  return null
}

/** Runtime imports, by importing file, whose target the published package would not contain. */
export function unpackedImports(files: ReadonlyArray<{path: string; text: string}>): string[] {
  const problems: string[] = []
  for (const {path, text} of files) {
    const specifiers = [
      ...[...text.matchAll(STATIC)].filter((match) => !match[1]).map((match) => match[2]),
      ...[...text.matchAll(DYNAMIC)].map((match) => match[1]),
    ]
    for (const specifier of specifiers) {
      const target = localTarget(path, specifier)?.replaceAll('\\', '/')
      if (target !== undefined && !isPacked(target)) problems.push(`${path}: ${specifier} -> ${target}`)
    }
  }
  return problems
}

/** What the published bin runs: the bin entry and every non-test module under src/. */
function runtimeFiles() {
  const scan = (pattern: string) => [...new Bun.Glob(pattern).scanSync({cwd: repositoryRoot})]
  return [...scan('bin/**/*.mjs'), ...scan('src/**/*.ts')]
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => !path.endsWith('.test.ts') && !path.startsWith('src/test-helpers/'))
    .sort()
    .map((path) => ({path, text: readFileSync(join(repositoryRoot, path), 'utf8')}))
}

it('every runtime import resolves inside the files the npm package ships', () => {
  const files = runtimeFiles()
  const paths = files.map((file) => file.path)
  expect(paths).toContain('bin/forge.mjs')
  expect(paths).toContain('src/infrastructure/plugins/compile-manifest.ts')
  expect(unpackedImports(files)).toEqual([])
})

it('flags a runtime import of a file outside the packed set, but not type-only imports or packages', () => {
  const file = 'src/infrastructure/plugins/x.ts'
  expect(
    unpackedImports([
      {
        path: file,
        text: [
          "import schema from '../../../docs/schemas/x.json'",
          "import type {Fixture} from '@e2e/fixtures/x'",
          "import {z} from 'zod'",
          "import pkg from '../../../package.json'",
          "const lazy = await import('@e2e/framework/y')",
        ].join('\n'),
      },
    ]),
  ).toEqual([
    `${file}: ../../../docs/schemas/x.json -> docs/schemas/x.json`,
    `${file}: @e2e/framework/y -> e2e/framework/y`,
  ])
})
