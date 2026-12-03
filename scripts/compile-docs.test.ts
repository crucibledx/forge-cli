import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {expect, it} from 'bun:test'

/** AC-25 headings check: each spec 0005 issue adds its own section to docs/compile.md. */
const SECTIONS = [
  // Compile core, lock and sync
  '## Config',
  '## What sync writes',
  '## Sync discipline',
  '## Statuses and diagnostics',
  // Normalize and dedupe passes
  '## Normalize and dedupe',
  '### Normalize',
  '### Dedupe',
  // `forge compile` command
  '## `forge compile`',
  '### Foreign listing',
  '### `--json`',
  '### `--check` in CI',
  '### `--explain <id>`',
  '### Sync and health',
]

it('AC-25 docs/compile.md has every shipped issue section', async () => {
  const headings = (await readFile(join(import.meta.dir, '..', 'docs', 'compile.md'), 'utf8'))
    .split('\n')
    .filter((line) => line.startsWith('#'))
  for (const section of SECTIONS) expect(headings).toContain(section)
})
