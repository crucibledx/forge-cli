import {describe, expect, it} from 'bun:test'

import {CODEX_SKILL_PROBLEMS as P, codexSkillProblem} from './skills'

const LONG = 'n'.repeat(65)

describe('0009-AC-2 codexSkillProblem mirrors Codex 0.179.0 parser.rs', () => {
  it.each([
    ['a valid skill', '---\nname: deploy\ndescription: Ship it\n---\nBody\n', 'deploy', null],
    ['CRLF frontmatter', '---\r\nname: deploy\r\ndescription: Ship it\r\n---\r\nBody\r\n', 'deploy', null],
    ['no name, a short folder name', '---\ndescription: Ship it\n---\n', 'deploy', null],
    ['a description with a colon in prose', '---\ndescription: Build for AWS: ECS and EKS\n---\n', 'aws', null],
    ['a name of exactly 64 characters', `---\nname: ${'n'.repeat(64)}\ndescription: d\n---\n`, 'x', null],
    ['no frontmatter', '# Deploy\n', 'deploy', P.NO_FRONTMATTER],
    ['an unclosed frontmatter', '---\nname: deploy\ndescription: d\n', 'deploy', P.NO_FRONTMATTER],
    ['a byte order mark before the frontmatter', '\uFEFF---\nname: a\ndescription: d\n---\n', 'a', P.NO_FRONTMATTER],
    ['an empty frontmatter', '---\n---\nBody\n', 'deploy', P.NO_FRONTMATTER],
    ['a flow-like name Codex repairs', '---\nname: [broken\ndescription: d\n---\n', 'x', null],
    ['an @ or backtick description Codex repairs', '---\ndescription: @team `deploy`\n---\n', 'x', null],
    ['a colon in prose before a comment', '---\ndescription: Ship it: fast # why\n---\n', 'x', null],
    ['a block scalar description', '---\ndescription: |\n  Step one: build\n---\n', 'x', null],
    ['a numeric name', '---\nname: 123\ndescription: d\n---\n', 'x', null],
    ['metadata with a short description', '---\ndescription: d\nmetadata:\n  short-description: s\n---\n', 'x', null],
    ['frontmatter that is not YAML', '---\nname: deploy\ndescription: "unterminated\n---\n', 'deploy', P.INVALID_YAML],
    ['a duplicate key', '---\nname: a\nname: b\ndescription: d\n---\n', 'deploy', P.INVALID_YAML],
    ['a list-valued name', '---\nname: [deploy]\ndescription: Ship it\n---\n', 'deploy', P.INVALID_YAML],
    ['a map-valued description', '---\ndescription:\n  text: d\n---\n', 'deploy', P.INVALID_YAML],
    ['an aliased description', '---\nname: &label deploy\ndescription: *label\n---\n', 'x', null],
    [
      'aliased metadata',
      '---\ndefaults: &meta\n  short-description: s\ndescription: d\nmetadata: *meta\n---\n',
      'x',
      null,
    ],
    ['a name aliasing a missing anchor', '---\nname: *missing\ndescription: Ship it\n---\n', 'x', P.INVALID_YAML],
    ['a forward-referenced anchor', '---\ndescription: *later\nname: &later deploy\n---\n', 'x', P.INVALID_YAML],
    [
      'metadata aliasing a missing anchor',
      '---\ndescription: d\nmetadata:\n  short-description: *missing\n---\n',
      'x',
      P.INVALID_YAML,
    ],
    ['an ignored key aliasing a missing anchor', '---\ndescription: d\nother: *missing\n---\n', 'x', P.INVALID_YAML],
    ['an alias to a list as the name', '---\ntags: &t [a]\nname: *t\ndescription: d\n---\n', 'x', P.INVALID_YAML],
    ['empty metadata', '---\ndescription: d\nmetadata:\n---\n', 'x', null],
    ['a frontmatter of comments only', '---\n# nothing yet\n---\n', 'x', P.NO_DESCRIPTION],
    ['explicit null metadata', '---\ndescription: d\nmetadata: null\n---\n', 'x', P.INVALID_YAML],
    ['tilde metadata', '---\ndescription: d\nmetadata: ~\n---\n', 'x', P.INVALID_YAML],
    ['quoted empty metadata', "---\ndescription: d\nmetadata: ''\n---\n", 'x', P.INVALID_YAML],
    [
      'a long float name kept as written',
      `---\nname: 1.${'0'.repeat(64)}\ndescription: d\n---\n`,
      'x',
      P.NAME_TOO_LONG,
    ],
    ['scalar metadata', '---\ndescription: d\nmetadata: text\n---\n', 'deploy', P.INVALID_YAML],
    ['frontmatter that is a list', '---\n- name\n---\n', 'deploy', P.INVALID_YAML],
    ['a name over 64 characters', `---\nname: ${LONG}\ndescription: d\n---\n`, 'x', P.NAME_TOO_LONG],
    ['no name and a folder name over 64 characters', '---\ndescription: d\n---\n', LONG, P.NAME_TOO_LONG],
    ['no description', '---\nname: deploy\n---\n', 'deploy', P.NO_DESCRIPTION],
    ['a blank description', '---\nname: deploy\ndescription: "  "\n---\n', 'deploy', P.NO_DESCRIPTION],
  ])('%s', (_, content, directory, problem) => {
    expect(codexSkillProblem(content, directory)).toBe(problem)
  })
})
