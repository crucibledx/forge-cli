import {join, sep} from 'node:path'

import {afterEach, describe, expect, it} from 'bun:test'

import {setGlobalMode} from '@domain/scope'

import {HEALTH_MESSAGES} from '../health/messages'
import {STATUS_MESSAGES} from '../status/messages'
import {SYNC_MESSAGES} from '../sync/messages'
import {UNINSTALL_MESSAGES} from '../uninstall/messages'
import {configDisplayPath, forgeCommand, homeDisplayPath} from './scope'

afterEach(() => setGlobalMode(false))

describe('forgeCommand', () => {
  it('adds --global after the command only in global mode', () => {
    expect(forgeCommand('sync')).toBe('forge sync')
    expect(forgeCommand('sync', '--force')).toBe('forge sync --force')
    setGlobalMode(true)
    expect(forgeCommand('sync')).toBe('forge sync --global')
    expect(forgeCommand('sync', '--force')).toBe('forge sync --global --force')
    expect(forgeCommand('scheduler install')).toBe('forge scheduler install --global')
  })

  it('names the config of the current scope', () => {
    expect(configDisplayPath()).toBe('.crucible/forge.config.yaml')
    setGlobalMode(true)
    expect(configDisplayPath()).toBe('~/.crucible/forge.config.yaml')
  })
})

describe('global-mode messages (#164)', () => {
  it('point at global commands while global mode is on', () => {
    setGlobalMode(true)
    expect(SYNC_MESSAGES.plugins.duplicateBlockedHint).toContain('run `forge sync --global --force`')
    expect(SYNC_MESSAGES.errors.noSourceHint).toBe('Run `forge init --global` to configure a source')
    expect(STATUS_MESSAGES.context.hintNoSchedule).toContain('`forge sync --global`')
    expect(STATUS_MESSAGES.output.hint).toBe('Run `forge sync --global` to apply remote changes.')
    expect(HEALTH_MESSAGES.noReport).toBe('No sync reports found. Run `forge sync --global` first.')
    expect(UNINSTALL_MESSAGES.confirm).toContain('under ~/.crucible')
  })

  it('keep the project commands otherwise', () => {
    expect(SYNC_MESSAGES.plugins.duplicateBlockedHint).toContain('run `forge sync --force`')
    expect(STATUS_MESSAGES.output.hint).toBe('Run `forge sync` to apply remote changes.')
    expect(UNINSTALL_MESSAGES.confirm).not.toContain('~/.crucible')
  })
})
describe('homeDisplayPath', () => {
  it('writes paths under the home directory with ~ and leaves others as given', () => {
    const home = join(sep, 'home', 'me')
    expect(homeDisplayPath(home, home)).toBe('~')
    expect(homeDisplayPath(join(home, '.codex'), home)).toBe('~/.codex')
    expect(homeDisplayPath(join(home, '..foo'), home)).toBe('~/..foo')
    expect(homeDisplayPath(join(sep, 'home', 'other', '.codex'), home)).toBe(join(sep, 'home', 'other', '.codex'))
  })
})
