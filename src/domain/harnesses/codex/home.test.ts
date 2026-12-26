import '../index'

import {describe, expect, it} from 'bun:test'

import {getAllHarnesses, getHarness} from '../registry'
import {CODEX_HOME_PROBLEMS as P, codexHomeProblem, harnessHomeFolders} from './home'

const others = getAllHarnesses().filter(({id}) => id !== 'codex')

describe('0009-AC-4 codexHomeProblem', () => {
  it.each([
    ['.codex', null],
    ['tools/codex', null],
    ['Documents/codex', null],
    ['', {kind: P.HOME}],
    ['..', {kind: P.OUTSIDE}],
    ['../elsewhere/codex', {kind: P.OUTSIDE}],
    ['D:/codex', {kind: P.OUTSIDE}],
    ['.factory', {kind: P.INSIDE, harness: 'Droid'}],
    ['.factory/codex', {kind: P.INSIDE, harness: 'Droid'}],
    ['.claude/codex', {kind: P.INSIDE, harness: 'Claude Code'}],
    ['.codeium/codex', {kind: P.INSIDE, harness: 'Windsurf'}],
    ['.Factory/codex', {kind: P.INSIDE, harness: 'Droid'}],
    ['Documents/Cline/codex', null],
    ['Documents/Cline/Rules/codex', {kind: P.INSIDE, harness: 'Cline'}],
    ['.cline/codex', {kind: P.INSIDE, harness: 'Cline'}],
  ])('%p is %p', (relative, problem) => {
    expect(codexHomeProblem(relative, others)).toEqual(problem)
  })

  it('claims a dot folder as a whole and any other destination only itself', () => {
    expect(harnessHomeFolders(getHarness('droid'))).toEqual(['.factory'])
    expect(harnessHomeFolders(getHarness('windsurf'))).toEqual(['.codeium'])
    expect(harnessHomeFolders(getHarness('cline'))).toEqual([
      '.cline',
      'Documents/Cline/Rules',
      'Documents/Cline/Workflows',
    ])
  })
})
