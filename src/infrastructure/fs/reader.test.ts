import {mkdir, rename, stat, symlink, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {collectFiles} from './reader'

const getDir = useTmpDir('reader')

describe('collectFiles', () => {
  it('AC-2 rejects a missing source instead of acquiring empty success', async () => {
    await expect(collectFiles(join(getDir(), 'does-not-exist'))).rejects.toMatchObject({code: 'ENOENT'})
  })

  it('AC-2 rejects source disappearance after successful directory validation', async () => {
    const source = join(getDir(), 'source')
    await mkdir(source)
    await writeFile(join(source, 'a.md'), 'source fixture')
    expect((await stat(source)).isDirectory()).toBe(true)
    await rename(source, join(getDir(), 'source-renamed'))
    await expect(collectFiles(source)).rejects.toMatchObject({code: 'ENOENT'})
  })

  it('returns empty array for empty directory', async () => {
    const result = await collectFiles(getDir())
    expect(result).toEqual([])
  })

  it('collects a single file with correct content and relative path', async () => {
    const dir = getDir()
    await writeFile(join(dir, 'hello.md'), '# Hello', 'utf-8')
    const result = await collectFiles(dir)
    expect(result).toHaveLength(1)
    expect(result[0].relativePath).toBe('hello.md')
    expect(result[0].content).toBe('# Hello')
  })

  it('collects files recursively', async () => {
    const dir = getDir()
    await mkdir(join(dir, 'skills'), {recursive: true})
    await writeFile(join(dir, 'skills', 'ts.md'), '# TS', 'utf-8')
    await writeFile(join(dir, 'root.md'), '# Root', 'utf-8')

    const result = await collectFiles(dir)
    const paths = result.map((f) => f.relativePath)
    expect(paths).toContain('root.md')
    expect(paths).toContain('skills/ts.md')
  })

  it('skips dotfiles and dot-directories', async () => {
    const dir = getDir()
    await writeFile(join(dir, '.hidden'), 'secret', 'utf-8')
    await mkdir(join(dir, '.git'), {recursive: true})
    await writeFile(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main', 'utf-8')
    await writeFile(join(dir, 'visible.md'), 'visible', 'utf-8')

    const result = await collectFiles(dir)
    const paths = result.map((f) => f.relativePath)
    expect(paths).not.toContain('.hidden')
    expect(paths).not.toContain('.git/HEAD')
    expect(paths).toContain('visible.md')
  })

  it('handles nested subdirectories', async () => {
    const dir = getDir()
    await mkdir(join(dir, 'a', 'b', 'c'), {recursive: true})
    await writeFile(join(dir, 'a', 'b', 'c', 'deep.txt'), 'deep', 'utf-8')

    const result = await collectFiles(dir)
    expect(result[0].relativePath).toBe('a/b/c/deep.txt')
    expect(result[0].content).toBe('deep')
  })

  it('skips symlinked files', async () => {
    const dir = getDir()
    await writeFile(join(dir, 'real.md'), 'real content', 'utf-8')
    await symlink(join(dir, 'real.md'), join(dir, 'link.md'))

    const result = await collectFiles(dir)
    const paths = result.map((f) => f.relativePath)
    expect(paths).toContain('real.md')
    expect(paths).not.toContain('link.md')
  })

  it('skips symlinked directories', async () => {
    const dir = getDir()
    await mkdir(join(dir, 'real-dir'), {recursive: true})
    await writeFile(join(dir, 'real-dir', 'file.md'), 'content', 'utf-8')
    await symlink(join(dir, 'real-dir'), join(dir, 'linked-dir'))

    const result = await collectFiles(dir)
    const paths = result.map((f) => f.relativePath)
    expect(paths).toContain('real-dir/file.md')
    expect(paths).not.toContain('linked-dir/file.md')
  })
  it('0009-AC-7 reads harness dot-folders, and a shared root such as .agents/ only along its harness folders', async () => {
    const dir = getDir()
    for (const [path, content] of [
      ['.claude/rules/a.md', 'claude'],
      ['.agents/skills/s/SKILL.md', 'skill'],
      ['.agents/plugins/marketplace.json', '{}'],
      ['.agents/README.md', 'readme'],
      ['.codex/config.toml', 'model = "o3"'],
    ]) {
      await mkdir(join(dir, path, '..'), {recursive: true})
      await writeFile(join(dir, path), content, 'utf-8')
    }
    const paths = (await collectFiles(dir)).map((f) => f.relativePath).sort()
    expect(paths).toEqual(['.agents/skills/s/SKILL.md', '.claude/rules/a.md'])
  })
})
