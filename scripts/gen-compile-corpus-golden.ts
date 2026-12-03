/**
 * Regenerates the `compile-corpus` goldens (e2e/fixtures/plugins/compile-corpus.<harness>.json) that the AC-9 test in
 * src/domain/compile/corpus.test.ts compares against. Review the diff: it is what compile does to the corpus.
 */
import {writeFile} from 'node:fs/promises'

import {compileCorpusDocument, compileCorpusGolden} from '../e2e/fixtures/compile-corpus'
import {COMPILE_SUPPORT} from '../src/domain/compile/harness-data'
import type {PluginHarnessId} from '../src/domain/plugins/types'

for (const harness of Object.keys(COMPILE_SUPPORT) as PluginHarnessId[]) {
  const path = compileCorpusGolden(harness)
  await writeFile(path, JSON.stringify(await compileCorpusDocument(harness), null, 2) + '\n')
  console.log(`wrote ${path}`)
}
