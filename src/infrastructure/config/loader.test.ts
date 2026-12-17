import {existsSync, readFileSync} from 'node:fs'
import {chmod, mkdir, symlink, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {
  getProjectConfigPath,
  loadProjectConfig,
  projectConfigExists,
  readProjectConfig,
  removeForgeFiles,
} from './loader'

const getDir = useTmpDir('config_loader')

const VALID_PROJECT_YAML = `
version: "1"
harnesses:
  - id: cursor
    enabled: true
sources:
  - name: team
    type: git
    url: git@github.com:org/repo.git
    branch: main
`.trim()

describe('getProjectConfigPath', () => {
  it('returns path inside .crucible dir', () => {
    const p = getProjectConfigPath('/my/project')
    expect(p).toBe('/my/project/.crucible/forge.config.yaml')
  })
})

describe('projectConfigExists', () => {
  it('returns false when config file absent', () => {
    expect(projectConfigExists(getDir())).toBe(false)
  })

  it('returns true when config file exists', async () => {
    const configDir = join(getDir(), '.crucible')
    await mkdir(configDir, {recursive: true})
    await writeFile(join(configDir, 'forge.config.yaml'), VALID_PROJECT_YAML, 'utf-8')
    expect(projectConfigExists(getDir())).toBe(true)
  })
})

describe('loadProjectConfig', () => {
  it('returns null when config file absent', async () => {
    const result = await loadProjectConfig(getDir())
    expect(result).toBeNull()
  })

  it('parses and returns config when file exists', async () => {
    const dir = getDir()
    const configDir = join(dir, '.crucible')
    await mkdir(configDir, {recursive: true})
    await writeFile(join(configDir, 'forge.config.yaml'), VALID_PROJECT_YAML, 'utf-8')

    const result = await loadProjectConfig(dir)
    expect(result).not.toBeNull()
    expect(result!.version).toBe('1')
    expect(result!.harnesses[0].id).toBe('cursor')
    expect(result!.sources[0].type).toBe('git')
  })

  it('throws on invalid YAML schema', async () => {
    const dir = getDir()
    const configDir = join(dir, '.crucible')
    await mkdir(configDir, {recursive: true})
    await writeFile(
      join(configDir, 'forge.config.yaml'),
      'version: "1"\nharnesses:\n  - id: not-real\n    enabled: true',
      'utf-8',
    )
    expect(loadProjectConfig(dir)).rejects.toThrow()
  })
})

describe('readProjectConfig', () => {
  it('returns the parsed config with the keys its schema dropped', async () => {
    const dir = getDir()
    await mkdir(join(dir, '.crucible'), {recursive: true})
    await writeFile(join(dir, '.crucible', 'forge.config.yaml'), VALID_PROJECT_YAML + '\ntargets: []\n', 'utf-8')
    const result = await readProjectConfig(dir)
    expect(result!.config).toEqual((await loadProjectConfig(dir))!)
    expect(result!.config).not.toHaveProperty('targets')
    expect(result!.ignoredKeys).toEqual(['targets'])
  })
})

describe('loadProjectConfig with the assistants alias', () => {
  const V07_YAML = 'version: "1"\nassistants:\n  - id: cursor\n    enabled: true\nsources: []\n'

  async function load(yaml: string) {
    const dir = getDir()
    await mkdir(join(dir, '.crucible'), {recursive: true})
    await writeFile(join(dir, '.crucible', 'forge.config.yaml'), yaml, 'utf-8')
    return loadProjectConfig(dir)
  }

  it('reads a v0.7 config with only assistants: as harnesses', async () => {
    const config = await load(V07_YAML)
    expect(config!.harnesses).toEqual([{id: 'cursor', enabled: true}])
    expect(config).not.toHaveProperty('assistants')
  })

  it('loads the v0.7 config to the same result as its harnesses: spelling', async () => {
    expect(await load(V07_YAML)).toEqual(await load(V07_YAML.replace('assistants:', 'harnesses:')))
  })

  it('fails when both assistants: and harnesses: are present, naming both keys', async () => {
    const both = V07_YAML + 'harnesses:\n  - id: cline\n    enabled: true\n'
    const error = await load(both).catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('`harnesses:`')
    expect((error as Error).message).toContain('`assistants:`')
  })
})

describe('removeForgeFiles', () => {
  const paths = [
    '.crucible/forge.config.yaml',
    '.crucible/sync-state.json',
    '.crucible/forge/plugins',
    '.crucible/forge/forge.lock',
  ]
  const seed = async (root: string, files: string[]) => {
    for (const file of files) {
      await mkdir(dirname(join(root, file)), {recursive: true})
      await writeFile(join(root, file), 'x')
    }
  }

  it('removes the paths and every directory they leave empty, .crucible included', async () => {
    const root = getDir()
    await seed(root, [
      '.crucible/forge.config.yaml',
      '.crucible/sync-state.json',
      '.crucible/forge/plugins/p/1.0.0/a.md',
    ])
    expect(await removeForgeFiles(root, paths)).toEqual({left: [], unreadable: []})
    expect(existsSync(join(root, '.crucible'))).toBe(false)
  })

  it('keeps and names entries it was not asked to remove', async () => {
    const root = getDir()
    await seed(root, [
      '.crucible/forge.config.yaml',
      '.crucible/forge/forge.lock',
      '.crucible/forge/logs/forge-2026-12-17.jsonl',
      '.crucible/other-tool.json',
    ])
    expect(await removeForgeFiles(root, paths)).toEqual({
      left: ['.crucible/forge/logs', '.crucible/other-tool.json'],
      unreadable: [],
    })
    expect(existsSync(join(root, '.crucible/forge.config.yaml'))).toBe(false)
    expect(existsSync(join(root, '.crucible/forge/forge.lock'))).toBe(false)
    expect(readFileSync(join(root, '.crucible/forge/logs/forge-2026-12-17.jsonl'), 'utf8')).toBe('x')
    expect(readFileSync(join(root, '.crucible/other-tool.json'), 'utf8')).toBe('x')
  })

  it('does nothing when .crucible is missing', async () => {
    const root = getDir()
    expect(await removeForgeFiles(root, paths)).toEqual({left: [], unreadable: []})
  })

  it('refuses a symlink in the middle of a path before removing anything, leaving its target alone', async () => {
    const root = join(getDir(), 'project')
    const outside = join(getDir(), 'outside')
    await seed(root, ['.crucible/forge.config.yaml', '.crucible/sync-state.json'])
    await seed(outside, ['plugins/p/1.0.0/a.md', 'forge.lock', 'logs/keep.jsonl'])
    await symlink(outside, join(root, '.crucible', 'forge'), process.platform === 'win32' ? 'junction' : 'dir')

    await expect(removeForgeFiles(root, paths)).rejects.toThrow('symlink/reparse point below root')

    for (const file of ['plugins/p/1.0.0/a.md', 'forge.lock', 'logs/keep.jsonl'])
      expect(readFileSync(join(outside, file), 'utf8')).toBe('x')
    expect(existsSync(join(root, '.crucible/forge.config.yaml'))).toBe(true)
    expect(existsSync(join(root, '.crucible/sync-state.json'))).toBe(true)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'names a directory it cannot list instead of treating it as empty',
    async () => {
      const root = getDir()
      await seed(root, ['.crucible/forge.config.yaml', '.crucible/other-tool.json'])
      await chmod(join(root, '.crucible'), 0o300)
      try {
        expect(await removeForgeFiles(root, paths)).toEqual({left: [], unreadable: ['.crucible (EACCES)']})
        expect(existsSync(join(root, '.crucible/forge.config.yaml'))).toBe(false)
      } finally {
        await chmod(join(root, '.crucible'), 0o700)
      }
      expect(readFileSync(join(root, '.crucible/other-tool.json'), 'utf8')).toBe('x')
    },
  )
})
