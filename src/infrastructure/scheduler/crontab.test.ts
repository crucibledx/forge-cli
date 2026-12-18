import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {buildCrontabEntry, crontabMarker, removeCrontabEntry} from './crontab'

describe('crontab', () => {
  describe('crontabMarker', () => {
    it('returns comment with title', () => {
      expect(crontabMarker('crucible-forge-sync-my-project')).toBe('# crucible-forge-sync-my-project')
    })
  })

  describe('buildCrontabEntry', () => {
    it('generates marker + quoted entry lines', () => {
      const entry = buildCrontabEntry(
        'crucible-forge-sync-my-project',
        '/my/project',
        '0 9 * * 1',
        '/usr/local/bin/forge sync --silent',
      )
      expect(entry).toBe(
        '# crucible-forge-sync-my-project\n0 9 * * 1 cd "/my/project" && /usr/local/bin/forge sync --silent',
      )
    })

    it('quotes paths with spaces in projectRoot', () => {
      const entry = buildCrontabEntry('test', '/Users/John Smith/project', '0 9 * * *', 'forge sync --silent')
      expect(entry).toContain('cd "/Users/John Smith/project"')
      expect(entry).toContain('forge sync --silent')
    })
  })

  describe('removeCrontabEntry', () => {
    it('removes marker and the line after it', () => {
      const content = '# other\nother-entry\n# crucible-forge-sync-test\n0 9 * * 1 cd /x && forge sync --silent\n'
      const result = removeCrontabEntry(content, '# crucible-forge-sync-test')
      expect(result).not.toContain('crucible-forge-sync-test')
      expect(result).not.toContain('forge sync --silent')
      expect(result).toContain('# other')
      expect(result).toContain('other-entry')
    })

    it('returns unchanged content when marker is absent', () => {
      const content = '# other\nother-entry\n'
      expect(removeCrontabEntry(content, '# crucible-forge-sync-test')).toBe(content)
    })
  })

  describe('readCrontab', () => {
    it('reads an empty crontab when there is no crontab command on PATH', () => {
      // A child process, since Bun resolves executables against the PATH the process started with.
      const module = JSON.stringify(join(import.meta.dir, 'crontab.ts'))
      const result = Bun.spawnSync(
        [
          process.execPath,
          '-e',
          `const {readCrontab} = await import(${module}); console.log(JSON.stringify(readCrontab()))`,
        ],
        {env: {PATH: join(import.meta.dir, 'no-such-bin')}, stdout: 'pipe', stderr: 'pipe'},
      )
      expect({exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString()}).toEqual({
        exitCode: 0,
        stdout: '""\n',
        stderr: '',
      })
    })
  })
})
