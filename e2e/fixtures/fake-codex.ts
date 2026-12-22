/**
 * A stand-in for the Codex CLI 0.179.0 plugin commands, as probed in spec 0008 (Sources), for the Codex activation e2e
 * tests. It keeps Codex's state under `$CODEX_HOME`: `config.toml` (`marketplaces.<name>` and `plugins."<id>"` tables)
 * and the plugin cache `plugins/cache/<marketplace>/<name>/<version>/`. Every call appends its args to
 * `FAKE_CODEX_LOG`, and every path it changed under `$CODEX_HOME` to `FAKE_CODEX_WRITES`, one JSON line each.
 *
 * Modes: `FAKE_CODEX_VERSION` (default 0.179.0); `FAKE_CODEX_FAIL=<verb>` exits 1 with an error on stderr; a verb is
 * `version`, `marketplace-add`, `marketplace-remove`, `add` or `remove`.
 */
import {createHash} from 'node:crypto'
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {join} from 'node:path'

const args = process.argv.slice(2)
const env = process.env
if (env.FAKE_CODEX_LOG) appendFileSync(env.FAKE_CODEX_LOG, JSON.stringify(args) + '\n')

const fail = (message: string): never => {
  process.stderr.write(`Error: ${message}\nsecond line\n`)
  process.exit(1)
}
const [, first, second, third] = args
const verb = args[0] === '--version' ? 'version' : first === 'marketplace' ? `marketplace-${second}` : first
if (env.FAKE_CODEX_FAIL === verb) fail(`${verb} refused`)
if (verb === 'version') {
  console.log(`codex-cli ${env.FAKE_CODEX_VERSION ?? '0.179.0'}`)
  process.exit(0)
}

const home = env.CODEX_HOME!
if (!existsSync(home)) fail('failed to resolve CODEX_HOME')
const configPath = join(home, 'config.toml')

/** Every path under the home with its content hash, so the fake can log exactly what it changed. */
function listing(): Map<string, string> {
  const result = new Map<string, string>()
  const visit = (rel: string) => {
    for (const name of readdirSync(join(home, rel)).sort()) {
      const key = rel ? `${rel}/${name}` : name
      const info = lstatSync(join(home, key))
      if (info.isDirectory()) {
        result.set(key, 'dir')
        visit(key)
      } else
        result.set(
          key,
          createHash('sha256')
            .update(readFileSync(join(home, key)))
            .digest('hex'),
        )
    }
  }
  visit('')
  return result
}

type Table = Record<string, unknown>
const config = (existsSync(configPath) ? Bun.TOML.parse(readFileSync(configPath, 'utf8')) : {}) as Table
const marketplaces = (config.marketplaces ?? {}) as Record<string, Table>
const plugins = (config.plugins ?? {}) as Record<string, Table>

const value = (item: unknown) => (typeof item === 'string' ? JSON.stringify(item) : String(item))
function serialize(): string {
  const lines = ['# Codex user settings (kept by the fake codex)', 'model = "gpt-5"', '']
  for (const [name, table] of Object.entries(marketplaces)) {
    lines.push(`[marketplaces.${name}]`, ...Object.entries(table).map(([k, v]) => `${k} = ${value(v)}`), '')
  }
  for (const [id, table] of Object.entries(plugins)) {
    lines.push(`[plugins."${id}"]`, ...Object.entries(table).map(([k, v]) => `${k} = ${value(v)}`), '')
  }
  return lines.join('\n')
}

const before = listing()
const cacheDir = (marketplace: string, name: string) => join(home, 'plugins', 'cache', marketplace, name)

if (verb === 'marketplace-add') {
  const catalog = JSON.parse(readFileSync(join(third, '.agents/plugins/marketplace.json'), 'utf8'))
  const existing = marketplaces[catalog.name]
  if (existing && existing.source !== third)
    fail(`marketplace "${catalog.name}" is already added from a different source`)
  if (!existing) marketplaces[catalog.name] = {source_type: 'local', source: third}
} else if (verb === 'marketplace-remove') {
  if (!marketplaces[third]) fail(`marketplace "${third}" is not configured`)
  delete marketplaces[third]
} else if (verb === 'add') {
  const [name, marketplace] = second.split('@')
  const entry = marketplaces[marketplace]
  if (!entry) fail(`marketplace "${marketplace}" is not configured`)
  const catalog = JSON.parse(readFileSync(join(entry!.source as string, '.agents/plugins/marketplace.json'), 'utf8'))
  const listed = catalog.plugins.find((plugin: Table) => plugin.name === name)
  if (!listed) fail(`plugin "${name}" not found in marketplace "${marketplace}"`)
  const tree = join(entry!.source as string, listed.source.path)
  const manifest = JSON.parse(readFileSync(join(tree, '.codex-plugin/plugin.json'), 'utf8'))
  rmSync(cacheDir(marketplace, name), {recursive: true, force: true})
  mkdirSync(cacheDir(marketplace, name), {recursive: true})
  cpSync(tree, join(cacheDir(marketplace, name), manifest.version ?? 'local'), {recursive: true})
  plugins[second] = {enabled: true}
} else if (verb === 'remove') {
  const [name, marketplace] = second.split('@')
  if (!plugins[second] && !existsSync(cacheDir(marketplace, name))) fail(`plugin "${second}" is not installed`)
  delete plugins[second]
  rmSync(cacheDir(marketplace, name), {recursive: true, force: true})
} else fail(`unknown command: ${args.join(' ')}`)

config.marketplaces = marketplaces
config.plugins = plugins
writeFileSync(configPath, serialize())
const after = listing()
if (env.FAKE_CODEX_WRITES)
  for (const path of new Set([...before.keys(), ...after.keys()]))
    if (before.get(path) !== after.get(path)) appendFileSync(env.FAKE_CODEX_WRITES, JSON.stringify(path) + '\n')
