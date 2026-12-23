import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {parseSkillFrontmatter, SKILL_DESCRIPTION_MAX, SKILL_NAME_MAX, validateSkill} from './skills-ref'

const skill = (frontmatter: string, body = 'Body\n') => `---\n${frontmatter}\n---\n\n${body}`

describe('skills-ref validation', () => {
  it('accepts a valid skill with every allowed field', () => {
    const content = skill(
      'name: pdf-tools\ndescription: Work with PDFs.\nlicense: MIT\ncompatibility: Needs python3\n' +
        'allowed-tools: Bash Read\nmetadata:\n  version: 1',
    )
    expect(validateSkill(content, 'pdf-tools')).toEqual([])
    expect(validateSkill(skill('name: über-skill\ndescription: Unicode letters are letters.'), 'über-skill')).toEqual(
      [],
    )
  })

  it('reports the reference messages for each broken rule', () => {
    expect(validateSkill('name: x')).toEqual(['SKILL.md must start with YAML frontmatter (---)'])
    expect(validateSkill('---\nname: x\n')).toEqual(['SKILL.md frontmatter not properly closed with ---'])
    expect(validateSkill(skill('- a list'))).toEqual(['SKILL.md frontmatter must be a YAML mapping'])
    expect(validateSkill(skill('name: [unclosed'))[0]).toStartWith('Invalid YAML in frontmatter:')
    expect(validateSkill(skill('version: 1'))).toEqual([
      "Unexpected fields in frontmatter: version. Only ['allowed-tools', 'compatibility', 'description', 'license', 'metadata', 'name'] are allowed.",
      'Missing required field in frontmatter: name',
      'Missing required field in frontmatter: description',
    ])
    expect(validateSkill(skill('name: "  "\ndescription: ""'))).toEqual([
      "Field 'name' must be a non-empty string",
      "Field 'description' must be a non-empty string",
    ])
    expect(validateSkill(skill('name: -Bad--name_\ndescription: d'), 'other')).toEqual([
      "Skill name '-Bad--name_' must be lowercase",
      'Skill name cannot start or end with a hyphen',
      'Skill name cannot contain consecutive hyphens',
      "Skill name '-Bad--name_' contains invalid characters. Only letters, digits, and hyphens are allowed.",
      "Directory name 'other' must match skill name '-Bad--name_'",
    ])
    const long = 'a'.repeat(SKILL_NAME_MAX + 1)
    expect(validateSkill(skill(`name: ${long}\ndescription: d`))).toEqual([
      `Skill name '${long}' exceeds 64 character limit (65 chars)`,
    ])
    expect(validateSkill(skill(`name: a\ndescription: ${'é'.repeat(SKILL_DESCRIPTION_MAX + 1)}`))).toEqual([
      'Description exceeds 1024 character limit (1025 chars)',
    ])
    expect(validateSkill(skill(`name: a\ndescription: d\ncompatibility: ${'c'.repeat(501)}`))).toEqual([
      'Compatibility exceeds 500 character limit (501 chars)',
    ])
    expect(validateSkill(skill('name: a\ndescription: d\ncompatibility:\n  - x'))).toEqual([
      "Field 'compatibility' must be a string",
    ])
  })

  // Expected values are what parser.py at 547831f returns with strictyaml 1.7.3: the error's `problem`, or the data.
  const FLOW = "Found ugly disallowed JSONesque flow mapping (surround with ' and ' to make text appear literally)"
  const ANCHOR = "Found confusing disallowed anchor token (surround with ' and ' to make text appear literally)"
  const TAG = 'Found disallowed tag tokens (do not specify types in markup)'
  const INDENT = 'Found mapping with indentation inconsistent with previous mapping'
  it.each([
    ['a flow mapping', 'name: a\ndescription: d\nmetadata: {version: 1}', FLOW],
    ['a flow sequence', 'name: a\ndescription: d\ncompatibility: [x]', FLOW],
    ['an empty flow mapping', 'name: a\ndescription: d\nmetadata: {}', FLOW],
    ['a nested flow sequence', 'name: a\ndescription: d\nmetadata:\n  tags: [a, b]', FLOW],
    ['a flow mapping key', 'name: a\ndescription: d\n{x: 1}: y', FLOW],
    ['an anchor', 'name: &n a\ndescription: d', ANCHOR],
    ['an anchor and its alias', 'name: &n a\ndescription: *n', ANCHOR],
    ['an anchored mapping', 'name: a\ndescription: d\nmetadata: &m\n  version: 1', ANCHOR],
    ['an undefined alias', 'name: a\ndescription: *n', "found undefined alias 'n'"],
    ['a merge key', 'name: a\ndescription: d\nmetadata:\n  <<: *m', "found undefined alias 'm'"],
    ['a core tag', 'name: !!str a\ndescription: d', TAG],
    ['a local tag', 'name: a\ndescription: !foo d', TAG],
    ['a duplicate key', 'name: a\nname: b\ndescription: d', "Duplicate key 'name' found"],
    ['sibling mappings at different indents', 'name: a\ndescription: d\nmetadata:\n  v: 1\nlicense:\n    x: y', INDENT],
  ])('rejects %s as strictyaml does', (_, frontmatter, problem) => {
    expect(parseSkillFrontmatter(skill(frontmatter))).toEqual({error: `Invalid YAML in frontmatter: ${problem}`})
  })

  it.each([
    ['sibling mappings at one indent', 'metadata:\n  v: 1\nlicense:\n  x: y', {metadata: {v: '1'}, license: {x: 'y'}}],
    ['an empty value', 'compatibility:', {compatibility: ''}],
    [
      'core-schema scalars',
      'license: null\ncompatibility: true\nmetadata:\n  v: 1.0',
      {license: 'null', compatibility: 'true', metadata: {v: '1.0'}},
    ],
    ['flow characters in a quoted scalar', "license: '{not: flow}'", {license: '{not: flow}'}],
    ['flow, anchor and tag characters in a plain scalar', 'license: a&b *c {d} [e] !f', {license: 'a&b *c {d} [e] !f'}],
    ['a block scalar', 'license: |\n  &a\n  {json: 1}\n  !tag', {license: '&a\n{json: 1}\n!tag\n'}],
    ['a block sequence', 'compatibility:\n  - x', {compatibility: ['x']}],
    ['sequence items at different indents', 'metadata:\n  - x: 1\n  -   y: 2', {metadata: [{x: '1'}, {y: '2'}]}],
  ])('accepts %s as strictyaml does', (_, frontmatter, data) => {
    expect(parseSkillFrontmatter(skill(`name: a\ndescription: d\n${frontmatter}`))).toEqual({
      metadata: {name: 'a', description: 'd', ...data},
    })
  })

  it('reports other YAML errors, and a scalar or empty frontmatter, as the reference does', () => {
    expect(parseSkillFrontmatter(skill('name: a\ndescription: d\n...\nother: x'))).toEqual({
      error: expect.stringMatching(/^Invalid YAML in frontmatter: /),
    })
    for (const frontmatter of ['', 'just text'])
      expect(parseSkillFrontmatter(skill(frontmatter))).toEqual({error: 'SKILL.md frontmatter must be a YAML mapping'})
  })

  it('0003-AC-21: the repo-root SKILL.md validates and describes the plugin workflow', async () => {
    const content = await readFile(join(import.meta.dir, '../../../SKILL.md'), 'utf8')
    // The repository is the skill's directory, whatever the checkout is called.
    expect(validateSkill(content, 'forge-cli')).toEqual([])
    for (const step of [
      'forge plugin validate',
      'forge plugin add',
      '--source local:',
      '--source git:',
      '--yes',
      '--json',
    ])
      expect(content).toContain(step)
  })
})
