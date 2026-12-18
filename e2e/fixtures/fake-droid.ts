/**
 * A stand-in for the Droid CLI 1.27.0 plugin commands, as probed in spec 0003 §11, for the CLI activation e2e tests.
 * It keeps Droid's registry under `$HOME/.factory/plugins/` and edits `$HOME/.factory/settings.json` the way Droid
 * does (one key per command, the object reformatted). Every call appends `{args, stdin}` to `FAKE_DROID_LOG`.
 *
 * Modes: `FAKE_DROID_VERSION` (default 1.27.0); `FAKE_DROID_FAIL=<verb>` exits 1; `FAKE_DROID_SLEEP=<verb>` hangs.
 * A verb is `version` (for `--version`), `add`, `remove`, `list`, `install`, `update` or `uninstall`.
 * `marketplace list` registers each settings-declared marketplace it has no record of and lists it; like Droid, it
 * keeps a marketplace's first path and lists nothing for a key that points elsewhere.
 */
import {appendFileSync, existsSync, fstatSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {basename, join} from 'node:path'

const args = process.argv.slice(2)
const env = process.env
const stdin = (() => {
  try {
    return fstatSync(0).isCharacterDevice() || fstatSync(0).size === 0 ? 'closed' : 'open'
  } catch {
    return 'closed'
  }
})()
if (env.FAKE_DROID_LOG) appendFileSync(env.FAKE_DROID_LOG, JSON.stringify({args, stdin}) + '\n')

const home = env.HOME!
const registry = join(home, '.factory', 'plugins')
const settingsPath = join(home, '.factory', 'settings.json')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>
const readJson = (path: string): Json => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {})
const writeJson = (path: string, value: unknown) => {
  mkdirSync(join(path, '..'), {recursive: true})
  writeFileSync(path, JSON.stringify(value, null, 4) + '\n')
}
const editSettings = (edit: (settings: Json) => void) => {
  const settings = readJson(settingsPath)
  edit(settings)
  writeJson(settingsPath, settings)
}
const fail = (message: string): never => {
  process.stderr.write(`Error: ${message}\nsecond line\n`)
  process.exit(1)
}
const marketplaceFile = (name: string) => join(registry, 'known_marketplaces', `${name}-0000.json`)
const installFile = (id: string) => join(registry, 'installed_plugins', `${id.replace('@', '--')}.json`)

if (args[0] === '--version') {
  if (env.FAKE_DROID_SLEEP === 'version') await Bun.sleep(60_000)
  if (env.FAKE_DROID_FAIL === 'version') fail('version refused')
  console.log(`droid ${env.FAKE_DROID_VERSION ?? '1.27.0'}`)
  process.exit(0)
}
const [, first, second, third] = args
const verb = first === 'marketplace' ? second : first
if (env.FAKE_DROID_SLEEP === verb) await Bun.sleep(60_000)
if (env.FAKE_DROID_FAIL === verb) fail(`${verb} refused`)

if (first === 'marketplace' && second === 'add') {
  const name = basename(third)
  const recorded = readJson(marketplaceFile(name)).entry?.source?.path
  if (recorded !== undefined && recorded !== third)
    fail(`marketplace "${name}" is already registered from a different source`)
  writeJson(marketplaceFile(name), {name, entry: {source: {source: 'local', path: third}, autoUpdate: false}})
  editSettings((settings) => {
    settings.extraKnownMarketplaces = {
      ...settings.extraKnownMarketplaces,
      [name]: {source: {source: 'local', path: third}},
    }
  })
} else if (first === 'marketplace' && second === 'remove') {
  if (!readJson(settingsPath).extraKnownMarketplaces?.[third]) fail('Unable to resolve plugin settings')
  rmSync(marketplaceFile(third), {force: true})
  editSettings((settings) => delete settings.extraKnownMarketplaces[third])
} else if (first === 'marketplace' && second === 'list') {
  for (const [name, value] of Object.entries(readJson(settingsPath).extraKnownMarketplaces ?? {})) {
    const path = (value as Json).source?.path
    const recorded = readJson(marketplaceFile(name)).entry?.source?.path
    if (recorded === undefined)
      writeJson(marketplaceFile(name), {name, entry: {source: {source: 'local', path}, autoUpdate: false}})
    else if (recorded !== path) continue
    console.log(`${name} ${path}`)
  }
} else if (first === 'install' || first === 'update') {
  const marketplace = second.split('@')[1]
  if (!existsSync(marketplaceFile(marketplace))) fail('Add the marketplace first')
  if (first === 'update' && !existsSync(installFile(second))) fail(`${second} is not installed`)
  writeJson(installFile(second), {pluginId: second, entry: {scope: 'user', version: 'mxrx6vx1'}})
  editSettings((settings) => {
    settings.enabledPlugins = {...settings.enabledPlugins, [second]: true}
  })
} else if (first === 'uninstall') {
  rmSync(installFile(second), {force: true})
  editSettings((settings) => delete settings.enabledPlugins?.[second])
} else fail(`unknown command: ${args.join(' ')}`)
