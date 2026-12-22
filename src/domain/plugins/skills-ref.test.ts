import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {SKILL_DESCRIPTION_MAX, SKILL_NAME_MAX, validateSkill} from './skills-ref'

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
    expect(validateSkill(skill('name: a\ndescription: d\ncompatibility: [x]'))).toEqual([
      "Field 'compatibility' must be a string",
    ])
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
