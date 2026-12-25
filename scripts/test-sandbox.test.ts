import {randomUUID} from 'node:crypto'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import {delimiter, dirname, join, resolve} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {expect, it} from 'bun:test'

import {runPipe} from '../e2e/framework/pipe'
import {repositoryRoot} from './repository-root'
import {
  allowlistedEnvironment,
  createTestSandbox,
  enclosingSchedulerTemplate,
  inheritedEnvironment,
  removeSandbox,
  testEnvironment,
  withPath,
} from './test-sandbox'

const dir = useTmpDir('compiler-environment')
const locked = (code: string) => Object.assign(new Error(`${code}: resource busy or locked, rm 'C:\\sandbox'`), {code})
it.each(['EBUSY', 'EPERM', 'ENOTEMPTY'])('removes a Windows sandbox once a %s lock clears', (code) => {
  let calls = 0
  const sleeps: number[] = []
  const remove = () => {
    if (++calls < 3) throw locked(code)
  }
  removeSandbox('C:\\sandbox', {platform: 'win32', remove, sleep: (ms) => sleeps.push(ms)})
  expect(calls).toBe(3)
  expect(sleeps).toEqual([100, 200])
})
it('rethrows a Windows lock that outlasts every retry', () => {
  let calls = 0
  const remove = () => {
    calls++
    throw locked('EBUSY')
  }
  expect(() => removeSandbox('C:\\sandbox', {platform: 'win32', remove, sleep: () => {}})).toThrow('EBUSY')
  expect(calls).toBe(10)
})
it.each([
  ['linux', 'EBUSY'],
  ['darwin', 'EBUSY'],
  ['win32', 'EACCES'],
] as const)('does not retry a %s removal that fails with %s', (platform, code) => {
  let calls = 0
  const sleeps: number[] = []
  const remove = () => {
    calls++
    throw locked(code)
  }
  expect(() => removeSandbox('/sandbox', {platform, remove, sleep: (ms) => sleeps.push(ms)})).toThrow(code)
  expect(calls).toBe(1)
  expect(sleeps).toEqual([])
})
it.each([false, true])('AC-19 rejects unrepresentable canonical Git ceiling paths, linked=%s', (linked) => {
  const physical = join(dir(), `run${delimiter}1`)
  mkdirSync(physical)
  const base = linked ? join(dir(), 'alias') : physical
  if (linked) symlinkSync(physical, base, process.platform === 'win32' ? 'junction' : 'dir')
  let sandbox: ReturnType<typeof createTestSandbox> | undefined
  try {
    expect(() => {
      sandbox = createTestSandbox('invalid-ceiling-', base)
    }).toThrow('Git ceiling path contains a list delimiter')
  } finally {
    sandbox?.dispose()
  }
  expect(readdirSync(physical)).toEqual([])
})
it.each(
  (['root', 'project', 'nested'] as const).flatMap((location) => [false, true].map((linked) => ({location, linked}))),
)('AC-19 shared Git discovery boundary rejects enclosing config for %j', ({location, linked}) => {
  const outer = join(dir(), 'enclosing')
  mkdirSync(outer)
  const git = (cwd: string, env: Record<string, string>, ...args: string[]) =>
    Bun.spawnSync(['git', ...args], {cwd, env, stdout: 'pipe', stderr: 'pipe', timeout: 5000})
  expect(git(outer, testEnvironment(dir()), 'init', '--quiet').exitCode).toBe(0)
  appendFileSync(join(outer, '.git/config'), '\n[forge]\n\tsandboxBoundary = enclosing-only\n')
  const base = linked ? join(dir(), 'enclosing-alias') : outer
  if (linked) symlinkSync(outer, base, process.platform === 'win32' ? 'junction' : 'dir')
  const sandbox = createTestSandbox('git-boundary-', base)
  try {
    const nested = join(sandbox.project, 'nested')
    mkdirSync(nested)
    const cwd = {root: sandbox.root, project: sandbox.project, nested}[location]
    const unbounded = {...sandbox.env}
    delete unbounded.GIT_CEILING_DIRECTORIES
    const control = git(cwd, unbounded, 'config', '--local', '--get', 'forge.sandboxBoundary')
    expect(control.exitCode).toBe(0)
    expect(control.stdout.toString().trim()).toBe('enclosing-only')
    for (const env of [sandbox.env, testEnvironment(cwd)]) {
      expect(env.GIT_CEILING_DIRECTORIES).toBe(dirname(realpathSync(sandbox.root)))
      expect(git(cwd, env, 'config', '--local', '--get', 'forge.sandboxBoundary').exitCode).toBe(128)
      expect(git(cwd, env, 'rev-parse', '--is-inside-work-tree').exitCode).toBe(128)
      const repository = join(sandbox.project, 'repository')
      mkdirSync(repository, {recursive: true})
      const marker = randomUUID()
      writeFileSync(join(repository, '.forge-test-fixture'), marker)
      expect(git(cwd, env, '-C', repository, 'init', '--quiet').exitCode).toBe(0)
      appendFileSync(join(repository, '.git/config'), '\n[forge]\n\tsandboxBoundary = fixture-only\n')
      const selected = git(cwd, env, '-C', repository, 'config', '--local', '--get', 'forge.sandboxBoundary')
      expect(selected.exitCode).toBe(0)
      expect(selected.stdout.toString().trim()).toBe('fixture-only')
      const worktree = git(cwd, env, '-C', repository, 'rev-parse', '--show-toplevel')
      expect(worktree.exitCode).toBe(0)
      // Git expands native short paths that Bun may retain. Prove physical
      // fixture identity through its unique bytes, not equivalent path spellings.
      expect(readFileSync(join(worktree.stdout.toString().trim(), '.forge-test-fixture'), 'utf8')).toBe(marker)
    }
  } finally {
    sandbox.dispose()
  }
})
/** `process.env` as Windows presents it: each variable is found under any casing of its name. */
const windowsEnv = (vars: Record<string, string>) =>
  new Proxy(vars, {
    get: (target, key) =>
      typeof key === 'string'
        ? Object.entries(target).find(([name]) => name.toUpperCase() === key.toUpperCase())?.[1]
        : undefined,
  }) as Record<string, string | undefined>
const pathKeys = (env: Record<string, string>) => Object.keys(env).filter((key) => key.toUpperCase() === 'PATH')
const bunDir = dirname(process.execPath)
it.each([
  ['Path only', windowsEnv({Path: 'C:\\Windows', SystemRoot: 'C:\\Windows'})],
  ['PATH only', windowsEnv({PATH: 'C:\\Windows', SystemRoot: 'C:\\Windows'})],
  ['differently cased', windowsEnv({pAtH: 'C:\\Windows', SystemRoot: 'C:\\Windows'})],
])('AC-19 a Windows sandbox has one PATH key, its bin first: parent with %s', (_, source) => {
  const env = inheritedEnvironment('C:\\sandbox\\bin', source, 'win32')
  expect(pathKeys(env)).toEqual(['PATH'])
  expect(env.PATH).toBe(`C:\\sandbox\\bin;${bunDir};C:\\Windows`)
})
it('AC-19 a Windows sandbox keeps the parent PATH, not a stale Path next to it', () => {
  const source = {PATH: 'C:\\fresh', Path: 'C:\\stale', SystemRoot: 'C:\\Windows'}
  expect(inheritedEnvironment('C:\\sandbox\\bin', source, 'win32')).toEqual({
    SystemRoot: 'C:\\Windows',
    PATH: `C:\\sandbox\\bin;${bunDir};C:\\fresh`,
  })
})
it('AC-19 a POSIX sandbox env is unchanged: bin first on PATH, other allowlisted keys as inherited', () => {
  const source = {PATH: '/usr/bin', Path: 'kept', TERM: 'xterm', FORGE_SECRET: 'not inherited'}
  expect(inheritedEnvironment('/sandbox/bin', source, 'linux')).toEqual({
    PATH: `/sandbox/bin:${bunDir}:/usr/bin`,
    Path: 'kept',
    TERM: 'xterm',
  })
  expect(inheritedEnvironment('/sandbox/bin', {Path: '/opt/bin'}, 'darwin')).toEqual({
    PATH: `/sandbox/bin:${bunDir}:/opt/bin`,
    Path: '/opt/bin',
  })
})
it('AC-19 the real sandbox env has the sandbox bin first on PATH, under one PATH key on Windows', () => {
  const sandbox = createTestSandbox('path-key-', dir())
  try {
    if (process.platform === 'win32') expect(pathKeys(sandbox.env)).toEqual(['PATH'])
    // On POSIX `Path` is an ordinary variable: an inherited one stays as it was.
    else expect(Object.hasOwn(sandbox.env, 'Path') ? sandbox.env.Path : undefined).toBe(process.env.Path)
    expect(sandbox.env.PATH.startsWith(join(sandbox.root, 'bin') + delimiter)).toBe(true)
  } finally {
    sandbox.dispose()
  }
})
it('AC-19 withPath puts a directory first on PATH under one key, so a Windows child cannot read the stale Path', () => {
  const env = {PATH: 'C:\\sandbox\\bin;C:\\Windows', Path: 'C:\\Windows', HOME: 'C:\\home'}
  expect(withPath(env, 'C:\\cli\\.bin', 'win32')).toEqual({
    PATH: 'C:\\cli\\.bin;C:\\sandbox\\bin;C:\\Windows',
    HOME: 'C:\\home',
  })
  expect(withPath({Path: 'C:\\Windows'}, 'C:\\cli\\.bin', 'win32')).toEqual({PATH: 'C:\\cli\\.bin;C:\\Windows'})
  expect(withPath({PATH: '/usr/bin', Path: 'kept'}, '/cli/.bin', 'linux')).toEqual({
    PATH: '/cli/.bin:/usr/bin',
    Path: 'kept',
  })
})
it('AC-19 excludes inherited secrets from the earliest compiler environment', () => {
  const previous = process.env.FORGE_COMPILER_SECRET
  const options = process.env.BUN_OPTIONS
  process.env.FORGE_COMPILER_SECRET = 'compiler-sentinel'
  process.env.BUN_OPTIONS = '--preload=OPERATOR_PRELOAD_MUST_NOT_RUN'
  try {
    expect(allowlistedEnvironment()).not.toHaveProperty('FORGE_COMPILER_SECRET')
    expect(allowlistedEnvironment()).not.toHaveProperty('BUN_OPTIONS')
  } finally {
    if (previous === undefined) delete process.env.FORGE_COMPILER_SECRET
    else process.env.FORGE_COMPILER_SECRET = previous
    if (options === undefined) delete process.env.BUN_OPTIONS
    else process.env.BUN_OPTIONS = options
  }
})
it('AC-19 nested sandboxes reuse the nearest enclosing compiled scheduler, never an unmarked directory', () => {
  const outer = createTestSandbox('outer-', dir())
  const sandboxes = [outer]
  try {
    const template = join(outer.root, 'scheduler', 'schtasks.exe')
    mkdirSync(dirname(template))
    writeFileSync(template, 'outer template')
    const inner = createTestSandbox('inner-', join(outer.root, 'tmp'))
    sandboxes.push(inner)
    expect(enclosingSchedulerTemplate(inner.root)).toBe(template)
    expect(enclosingSchedulerTemplate(join(inner.project, 'nested'))).toBe(template)
    const nearest = join(inner.root, 'scheduler', 'schtasks.exe')
    mkdirSync(dirname(nearest))
    writeFileSync(nearest, 'inner template')
    expect(enclosingSchedulerTemplate(inner.project)).toBe(nearest)
    const unmarked = join(dir(), 'unmarked'),
      stray = join(unmarked, 'scheduler', 'schtasks.exe')
    mkdirSync(dirname(stray), {recursive: true})
    writeFileSync(stray, 'not a sandbox build')
    const strayChild = createTestSandbox('stray-', unmarked)
    sandboxes.push(strayChild)
    // Skips the stray file and resolves exactly as the enclosing launcher tree does (its build on Windows, none elsewhere).
    const enclosing = enclosingSchedulerTemplate(dir())
    expect(enclosing).not.toBe(stray)
    expect(enclosingSchedulerTemplate(strayChild.root)).toBe(enclosing)
    expect(enclosingSchedulerTemplate(unmarked)).toBe(enclosing)
  } finally {
    for (const sandbox of sandboxes.reverse()) sandbox.dispose()
  }
})
it('AC-19 native Windows compiles once per sandbox tree and copies independent per-fixture backends', async () => {
  if (process.platform !== 'win32') return
  // Outside every test sandbox, so no enclosing template exists and the first sandbox must compile.
  const parent = join(repositoryRoot, 'results/scheduler-template')
  mkdirSync(parent, {recursive: true})
  const base = mkdtempSync(join(parent, 'run-'))
  try {
    const sandboxModule = JSON.stringify(resolve(import.meta.dir, 'test-sandbox.ts'))
    const countBuilds = `const original = Bun.spawnSync, launches = []
Bun.spawnSync = (...args) => {if (args[0][1] === 'build') launches.push(args[1]); return original(...args)}`
    const nestedProbe = join(base, 'nested-probe.ts')
    writeFileSync(
      nestedProbe,
      `import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {createTestSandbox} from ${sandboxModule}
${countBuilds}
const nested = createTestSandbox('nested-')
try {
 void nested.env
 console.log(JSON.stringify({builds: launches.length, copied: existsSync(join(nested.root, 'bin/schtasks.exe'))}))
} finally {nested.dispose()}
`,
    )
    const source = `
import {appendFileSync, existsSync, statSync} from 'node:fs'
import {join} from 'node:path'
import {createTestSandbox, testEnvironment} from ${sandboxModule}
${countBuilds}
const first = createTestSandbox('first-', ${JSON.stringify(base)})
const second = createTestSandbox('second-', ${JSON.stringify(base)})
try {
 const lazy = !existsSync(join(first.root, 'bin/schtasks.exe')) && !existsSync(join(second.root, 'bin/schtasks.exe'))
 const firstEnv = first.env
 const secondEnv = testEnvironment(second.project)
 const executable = join(second.root, 'bin/schtasks.exe'), size = statSync(executable).size
 appendFileSync(join(first.root, 'bin/schtasks.exe'), 'fixture-only')
 const independent = statSync(executable).size === size
 const compile = launches[0]
 const isolated = compile.cwd === first.project && compile.env.HOME === firstEnv.HOME &&
   compile.env.USERPROFILE === firstEnv.HOME && compile.env.TMPDIR === firstEnv.TMPDIR &&
   !['FORGE_COMPILER_SECRET','SSH_AUTH_SOCK'].some(key => key in compile.env) &&
   compile.env.BUN_OPTIONS === '--no-env-file'
 // A separate process whose temp root is inside first (a nested launcher or validator) reuses first's build.
 const probe = original([process.execPath, ${JSON.stringify(nestedProbe)}], {cwd: first.project, env: firstEnv, stdout: 'pipe', stderr: 'pipe', timeout: 20000})
 const nested = probe.exitCode === 0 ? JSON.parse(probe.stdout.toString()) : probe.stderr.toString()
 first.dispose()
 const run = args => original([executable, ...args], {cwd: second.project, env: secondEnv, stdout: 'pipe', stderr: 'pipe', timeout: 5000})
 const created = run(['/create','/tn','fixture-job']).exitCode
 const queried = run(['/query','/tn','fixture-job']).exitCode
 console.log(JSON.stringify({builds: launches.length, lazy, isolated, independent, nested, created, queried}))
} finally {first.dispose(); second.dispose()}
`
    const result = await runPipe(dir(), [process.execPath, '-e', source], {
      timeoutMs: 30000,
      env: {FORGE_COMPILER_SECRET: 'compiler-sentinel'},
    })
    expect(result.timedOut).toBe(false)
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      builds: 1,
      lazy: true,
      isolated: true,
      independent: true,
      nested: {builds: 0, copied: true},
      created: 0,
      queried: 0,
    })
  } finally {
    rmSync(base, {recursive: true, force: true})
    if (!readdirSync(parent).length) rmSync(parent, {recursive: true})
  }
}, 40000)
