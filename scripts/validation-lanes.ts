export interface ValidationCheck {
  id: string
  command: string[]
}
export interface ValidationLane {
  id: string
  fixture_scope: string
  ac_ids: string[]
  br_ids: string[]
  checks: ValidationCheck[]
}
const run = (id: string): ValidationCheck => ({id, command: ['bun', 'run', id]})
export const LANE_BUDGET_MS = 10 * 60 * 1000
export const validationLanes: readonly ValidationLane[] = [
  {
    id: 'quality',
    fixture_scope: 'repository, no runtime fixtures',
    ac_ids: ['AC-24'],
    br_ids: ['BR-10'],
    checks: ['format:check', 'lint', 'typecheck'].map((id) => run(id)),
  },
  {
    id: 'business',
    fixture_scope: 'disposable process/per-test roots',
    ac_ids: [
      'AC-1',
      'AC-2',
      'AC-4',
      'AC-6',
      'AC-9',
      'AC-10',
      'AC-11',
      'AC-12',
      'AC-20',
      'AC-24',
      'AC-25',
      'AC-27',
      'AC-28',
      'AC-32',
      '0003-AC-11',
      '0003-AC-12',
      '0003-AC-14',
      '0003-AC-15',
      '0003-AC-27',
      '0003-AC-28',
      '0003-AC-34',
    ],
    br_ids: ['BR-01', 'BR-02', 'BR-03', 'BR-04', 'BR-06', 'BR-07', 'BR-10', 'BR-11', 'BR-12'],
    checks: [run('test:unit'), run('test:properties'), run('check:contracts'), run('test:checkers')],
  },
  {
    id: 'e2e',
    fixture_scope: 'isolated CLI, local sources/fake schedulers only',
    ac_ids: [
      'AC-2',
      'AC-3',
      'AC-4',
      'AC-5',
      'AC-7',
      'AC-8',
      'AC-13',
      'AC-14',
      'AC-15',
      'AC-16',
      'AC-17',
      'AC-18',
      'AC-19',
      'AC-23',
      '0008-AC-14',
      '0008-AC-15',
      '0008-AC-16',
      '0008-AC-17',
      '0008-AC-20',
    ],
    br_ids: [
      'BR-01',
      'BR-02',
      'BR-03',
      'BR-04',
      'BR-05',
      'BR-06',
      'BR-07',
      'BR-08',
      'BR-09',
      'BR-10',
      'BR-13',
      'BR-14',
    ],
    checks: [run('test:e2e')],
  },
  {
    id: 'human-dx',
    fixture_scope: 'real POSIX PTYs, disposable persisted configuration',
    ac_ids: ['AC-22', 'AC-29'],
    br_ids: ['BR-09', 'BR-10'],
    checks: [run('test:human')],
  },
  {
    id: 'agent-cli',
    fixture_scope: 'closed stdin, separate pipes, local configuration',
    ac_ids: ['AC-21', 'AC-23', 'AC-29'],
    br_ids: ['BR-05', 'BR-08', 'BR-09', 'BR-10'],
    checks: [run('test:agent')],
  },
  {
    id: 'security',
    fixture_scope: 'offline attack sentinels; public advisory metadata is the only network exception',
    ac_ids: [
      'AC-9',
      'AC-10',
      'AC-11',
      'AC-12',
      'AC-13',
      'AC-15',
      'AC-23',
      'AC-25',
      'AC-30',
      'AC-33',
      '0006-AC-5',
      '0007-AC-5',
      '0007-AC-6',
      '0008-AC-5',
    ],
    br_ids: ['BR-01', 'BR-02', 'BR-06', 'BR-07', 'BR-08', 'BR-10'],
    checks: [run('test:security'), run('check:security-audit')],
  },
  {
    id: 'performance',
    fixture_scope: 'fixed offline 10/1000-target fixtures; advisory latency',
    ac_ids: ['AC-31'],
    br_ids: ['BR-08', 'BR-09', 'BR-10'],
    checks: [run('test:performance')],
  },
  {
    id: 'native-macos',
    fixture_scope: 'native macOS project/global roots and compiled executable',
    ac_ids: [
      'AC-2',
      'AC-4',
      'AC-6',
      'AC-7',
      'AC-9',
      'AC-10',
      'AC-12',
      'AC-13',
      'AC-19',
      'AC-26',
      '0003-AC-11',
      '0003-AC-12',
      '0003-AC-14',
      '0008-AC-10',
      '0008-AC-13',
      '0009-AC-4',
      '0009-AC-6',
    ],
    br_ids: ['BR-02', 'BR-06', 'BR-07', 'BR-09', 'BR-10', 'BR-11', 'BR-12'],
    checks: [run('build'), run('test:platform'), run('test:compiled')],
  },
  {
    id: 'native-windows',
    fixture_scope: 'native Windows project/global roots, access controls, Job Objects and compiled executable',
    ac_ids: [
      'AC-2',
      'AC-4',
      'AC-6',
      'AC-7',
      'AC-9',
      'AC-10',
      'AC-12',
      'AC-13',
      'AC-19',
      'AC-26',
      '0003-AC-11',
      '0003-AC-12',
      '0003-AC-14',
      '0008-AC-10',
      '0008-AC-13',
      '0009-AC-4',
      '0009-AC-6',
    ],
    br_ids: ['BR-02', 'BR-06', 'BR-07', 'BR-09', 'BR-10', 'BR-11', 'BR-12'],
    checks: [run('build'), run('test:platform'), run('test:compiled')],
  },
  {
    id: 'build',
    fixture_scope: 'independent native Linux build and compiled help/version',
    ac_ids: ['AC-26'],
    br_ids: ['BR-09', 'BR-10'],
    checks: [run('build'), run('test:compiled')],
  },
  {
    id: 'harness-smoke',
    fixture_scope:
      'compiled binary syncing a pinned forge-skills-starter tag over the network into fresh project folders; Claude Code (pinned) lists the synced skills and commands, Droid (pinned) gets doctor and tool-enumeration checks plus on-disk assertions; no API keys or model calls',
    ac_ids: [],
    br_ids: [],
    checks: [run('build'), run('test:harness-smoke')],
  },
  {
    id: 'plugin-load-check',
    fixture_scope:
      'compiled binary installing the local cover-all plugin fixture into a disposable HOME and project, one job per harness (Claude Code, Droid) and scope (user, project), plus one project-scope job per harness for the crucible-loop fixture (Droid layout) and one for the native-codex fixture (Codex layout, its installed MCP and hook files compared), plus one Droid user-scope job with plugin_activation: cli where the real droid CLI installs and uninstalls the plugin, plus one Codex user-scope job where the real codex CLI installs, updates and removes the codex-target fixture with a sandbox CODEX_HOME; every job runs on Linux, macOS and Windows; the pinned harness CLI lists the plugin or the job prints its fallback mode; npm registry downloads of the pinned CLIs and their per-OS packages are the only network use; no API keys or model calls',
    ac_ids: [],
    br_ids: [],
    checks: [run('build'), run('test:plugin-load-check')],
  },
]
/**
 * One plugin-load-check job per v0.8 plugin harness and scope with the cover-all fixture (spec 0004), one per
 * harness with the crucible-loop fixture (spec 0006 AC-14) and with the native-codex fixture (spec 0007 AC-12), and
 * one Droid user-scope job for CLI activation (spec 0003 AC-35) and one Codex user-scope job where the real codex CLI
 * installs the codex-target fixture (spec 0008 AC-22). Each runs once per runner in `pluginLoadCheckRunners`: as its
 * own CI matrix row, except on the `MACOS_SEQUENCE` runner (spec 0008 §8).
 */
export const pluginLoadCheckJobs = [
  {harness: 'claude-code', scope: 'user'},
  {harness: 'claude-code', scope: 'project'},
  {harness: 'droid', scope: 'user'},
  {harness: 'droid', scope: 'project'},
  {harness: 'claude-code', scope: 'project', fixture: 'crucible-loop'},
  {harness: 'droid', scope: 'project', fixture: 'crucible-loop'},
  {harness: 'claude-code', scope: 'project', fixture: 'native-codex'},
  {harness: 'droid', scope: 'project', fixture: 'native-codex'},
  {harness: 'droid', scope: 'user', fixture: 'cli-activation'},
  {harness: 'codex', scope: 'user', fixture: 'codex-target'},
] as const
export type PluginLoadCheckJob = (typeof pluginLoadCheckJobs)[number]
/** The hosted runners every plugin-load-check job runs on: the native lanes' images plus Linux. */
export const pluginLoadCheckRunners = ['ubuntu-latest', 'macos-26', 'windows-latest'] as const
/**
 * The only macOS matrix row: native-macos's checks, then every load-check job in sequence (`LOAD_CHECK_FIXTURE=all`),
 * under one timeout sized for both. GitHub cannot reliably provide more than one macOS arm64 runner per PR (spec 0008
 * §8).
 */
export const MACOS_SEQUENCE = {lane: 'native-macos', os: 'macos-26', fixture: 'all', timeoutMinutes: 15} as const
/** The runners lanes may use. Intel macOS is not one: only the advisory smoke job runs there (spec 0008 §8). */
export const ciRunners = pluginLoadCheckRunners
/** The one job on hosted Intel macOS, outside the lanes matrix and the gate. */
export const INTEL_SMOKE_JOB = 'macos-intel-smoke'
/** The only environment a lane job declares: the load-check selectors. No credentials, no auth tokens. */
export const laneJobEnv = {
  LOAD_CHECK_HARNESS: '${{ matrix.harness }}',
  LOAD_CHECK_SCOPE: '${{ matrix.scope }}',
  LOAD_CHECK_FIXTURE: '${{ matrix.fixture }}',
}
export const acceptanceIds = [
  'AC-1',
  'AC-2',
  'AC-3',
  'AC-4',
  'AC-5',
  'AC-6',
  'AC-7',
  'AC-8',
  'AC-9',
  'AC-10',
  'AC-11',
  'AC-12',
  'AC-13',
  'AC-14',
  'AC-15',
  'AC-16',
  'AC-17',
  'AC-18',
  'AC-19',
  'AC-20',
  'AC-21',
  'AC-22',
  'AC-23',
  'AC-24',
  'AC-25',
  'AC-26',
  'AC-27',
  'AC-28',
  'AC-29',
  'AC-30',
  'AC-31',
  'AC-32',
  'AC-33',
  // Spec 0003 rows owned by the keyed-merge safety rule (BR-11); spec-prefixed so they never alias 0001's IDs.
  '0003-AC-11',
  '0003-AC-12',
  '0003-AC-14',
  '0003-AC-15',
  // Specs 0006–0008's native MCP validation and Codex MCP conversion, owned by the confinement rule (BR-07).
  '0006-AC-5',
  '0007-AC-5',
  '0007-AC-6',
  '0008-AC-5',
  // Spec 0003's Droid CLI activation rows owned by BR-12.
  '0003-AC-27',
  '0003-AC-28',
  '0003-AC-34',
  // Spec 0008's Codex state read and finding `codex` (Windows paths included), for the codex runs BR-12 covers.
  '0008-AC-10',
  '0008-AC-13',
  // Spec 0008's Codex CLI runs (BR-13) and the never-write rule for $CODEX_HOME (BR-14).
  '0008-AC-14',
  '0008-AC-15',
  '0008-AC-16',
  '0008-AC-17',
  '0008-AC-20',
  // Spec 0009's $CODEX_HOME resolution (BR-14) and Codex paths behind links (BR-07), Windows junctions included.
  '0009-AC-4',
  '0009-AC-6',
]
export const businessRuleIds = Array.from({length: 14}, (_, i) => `BR-${String(i + 1).padStart(2, '0')}`)
