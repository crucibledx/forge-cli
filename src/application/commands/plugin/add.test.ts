import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import type {ProjectConfig} from '@domain/config/types'

import {CommandError} from '../types'
import {pluginEntry, withPlugin} from './add'

const root = join('/', 'work', 'project')

describe('pluginEntry', () => {
  it('writes a local path inside the sync root relative to it, and keeps ~ and outside paths as given', () => {
    const local = (path: string, cwd = root) => pluginEntry('hello', {source: `local:${path}`}, root, cwd).source
    expect(local('./plugins/hello')).toEqual({type: 'local', path: 'plugins/hello'})
    expect(local('hello', join(root, 'plugins'))).toEqual({type: 'local', path: 'plugins/hello'})
    expect(local('.')).toEqual({type: 'local', path: '.'})
    expect(local(join(root, 'plugins', 'hello'))).toEqual({type: 'local', path: 'plugins/hello'})
    expect(local(root, join(root, 'plugins'))).toEqual({type: 'local', path: '.'})
    expect(local('~/plugins/hello')).toEqual({type: 'local', path: '~/plugins/hello'})
    expect(local(join('/', 'elsewhere', 'hello'))).toEqual({type: 'local', path: join('/', 'elsewhere', 'hello')})
    expect(local('../shared/hello')).toEqual({type: 'local', path: join('/', 'work', 'shared', 'hello')})
  })

  it('builds a git source with --path and --ref, keeping the colon in an scp-style url', () => {
    const entry = pluginEntry(
      'loop',
      {source: 'git:git@github.com:acme/plugins.git', path: 'plugins/loop', ref: 'v1.0.0', scope: 'user'},
      root,
    )
    expect(entry).toEqual({
      name: 'loop',
      source: {type: 'git', url: 'git@github.com:acme/plugins.git', path: 'plugins/loop', ref: 'v1.0.0'},
      scope: 'user',
    })
  })

  it('refuses a missing or unknown source, git-only flags on a local source, and an invalid entry', () => {
    const refuse = (name: string, options: Parameters<typeof pluginEntry>[1], message: string | RegExp) =>
      expect(() => pluginEntry(name, options, root)).toThrow(message)
    refuse('hello', {}, 'forge plugin add needs --source')
    refuse('hello', {source: 'local:'}, 'Unknown plugin source "local:"')
    refuse('hello', {source: 'svn:x'}, 'Unknown plugin source "svn:x"')
    refuse('hello', {source: 'local:x', path: 'y'}, '--path and --ref apply to git sources only')
    refuse('Hello World', {source: 'local:x'}, /Plugin "Hello World" is not a valid config entry: name: /)
    refuse('hello', {source: 'git:u', ref: 'abc1234'}, /source\.ref: PLUGIN_SOURCE_SHORT_SHA/)
    refuse('hello', {source: 'local:x', scope: 'global'}, /scope: /)
  })
})

describe('withPlugin', () => {
  const config = {version: '1', harnesses: [], sources: []} as unknown as ProjectConfig
  const hello = {name: 'hello', source: {type: 'local' as const, path: 'plugins/hello'}}

  it('appends the entry and refuses a name already in the config with PluginExists', () => {
    const added = withPlugin(config, hello)
    expect(added.plugins).toEqual([hello])
    expect(() => withPlugin(added, {...hello, source: {type: 'local', path: 'other'}})).toThrow(
      new CommandError('Plugin "hello" is already in .crucible/forge.config.yaml (PluginExists)'),
    )
  })
})
