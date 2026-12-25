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
    ['frontmatter that is not YAML', '---\nname: [deploy\ndescription: d\n---\n', 'deploy', P.INVALID_YAML],
    ['frontmatter that is a list', '---\n- name\n---\n', 'deploy', P.INVALID_YAML],
    ['a name over 64 characters', `---\nname: ${LONG}\ndescription: d\n---\n`, 'x', P.NAME_TOO_LONG],
    ['no name and a folder name over 64 characters', '---\ndescription: d\n---\n', LONG, P.NAME_TOO_LONG],
    ['no description', '---\nname: deploy\n---\n', 'deploy', P.NO_DESCRIPTION],
    ['a blank description', '---\nname: deploy\ndescription: "  "\n---\n', 'deploy', P.NO_DESCRIPTION],
  ])('%s', (_, content, directory, problem) => {
    expect(codexSkillProblem(content, directory)).toBe(problem)
  })
})
