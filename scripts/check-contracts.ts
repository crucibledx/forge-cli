import {existsSync, readFileSync} from 'node:fs'
import {resolve} from 'node:path'

import {parse} from 'yaml'

import {testSuites} from './registry/suites'
import {repositoryRoot} from './repository-root'
import {SAFETY_LAYERS, safetyLedger} from './safety-ledger'
import {
  acceptanceIds,
  businessRuleIds,
  ciRunners,
  INTEL_SMOKE_JOB,
  LANE_BUDGET_MS,
  laneJobEnv,
  MACOS_SEQUENCE,
  pluginLoadCheckJobs,
  pluginLoadCheckRunners,
  validationLanes,
} from './validation-lanes'

export function contractInputs() {
  const read = (path: string) => readFileSync(resolve(repositoryRoot, path), 'utf8')
  return {
    pin: read('.bun-version').trim(),
    lock: read('bun.lock'),
    package: JSON.parse(read('package.json')),
    ci: parse(read('.github/workflows/ci.yml')),
    release: parse(read('.github/workflows/release.yml')),
    ledger: safetyLedger,
    lanes: validationLanes,
    suites: testSuites as Record<string, readonly string[]>,
    testText: read,
    docs: ['docs/safety-contract.md'].map((path) => ({
      path,
      text: read(path),
    })),
    exists: (path: string) => existsSync(resolve(repositoryRoot, path)),
    testFiles: [...new Bun.Glob('{src,e2e,scripts}/**/*.test.ts').scanSync({cwd: repositoryRoot})]
      .map((path) => path.replaceAll('\\', '/'))
      .sort(),
  }
}

/** A case that runs only on Windows: the Linux lanes skip it, so only the native Windows lane can run it. */
const WINDOWS_ONLY = /\.skipIf\((?:posix|process\.platform !== 'win32')\)/
export function validateContracts(input: ReturnType<typeof contractInputs>): string[] {
  const errors: string[] = []
  const require = (condition: unknown, message: string) => {
    if (!condition) errors.push(message)
  }
  require(/^\d+\.\d+\.\d+$/.test(input.pin), 'Bun pin must be an exact stable patch')
  require(input.package.engines?.bun === `>=${input.pin}`, 'Runtime minimum differs from tested Bun pin')
  require(input.lock.includes('"lockfileVersion"') &&
    input.lock.includes('"fast-check"'), 'Committed frozen lock/property dependency missing')
  require(input.package.devDependencies?.['fast-check'] === '4.4.0', 'Property generator must remain pinned')
  require(input.ledger.length === businessRuleIds.length &&
    new Set(input.ledger.map((rule) => rule.id)).size === businessRuleIds.length &&
    businessRuleIds.every((id) =>
      input.ledger.some((rule) => rule.id === id),
    ), `Ledger must cover ${businessRuleIds.join(', ')} exactly once`)
  const covered = new Set<string>()
  for (const rule of input.ledger) {
    require(Object.values(SAFETY_LAYERS).includes(rule.layer) &&
      rule.example.trim() &&
      rule.counterexample.trim(), `${rule.id}: missing layer/example/counterexample`)
    require(rule.tests.length && rule.tests.every(input.exists), `${rule.id}: test mapping does not exist`)
    require(rule.ac_ids.length &&
      rule.ac_ids.every((id) => acceptanceIds.includes(id)), `${rule.id}: invalid AC mapping`)
    rule.ac_ids.forEach((id) => covered.add(id))
  }
  require(acceptanceIds.every((id) => covered.has(id)), 'Ledger does not cover every acceptance ID')
  // Frozen policy is independent of the mutable execution registry being checked.
  const requiredChecks: Record<string, readonly string[]> = {
    quality: ['format:check', 'lint', 'typecheck'],
    business: ['test:unit', 'test:properties', 'check:contracts', 'test:checkers'],
    e2e: ['test:e2e'],
    'human-dx': ['test:human'],
    'agent-cli': ['test:agent'],
    security: ['test:security', 'check:security-audit'],
    performance: ['test:performance'],
    'native-macos': ['build', 'test:platform', 'test:compiled'],
    'native-windows': ['build', 'test:platform', 'test:compiled'],
    build: ['build', 'test:compiled'],
    'harness-smoke': ['build', 'test:harness-smoke'],
    'plugin-load-check': ['build', 'test:plugin-load-check'],
  }
  const required = Object.keys(requiredChecks)
  require(input.lanes.length === required.length &&
    new Set(input.lanes.map((lane) => lane.id)).size === required.length &&
    required.every((id) => input.lanes.some((lane) => lane.id === id)), 'Required module set changed')
  for (const [name, paths] of Object.entries(input.suites))
    require(paths.length && paths.every(input.exists), `${name}: suite path missing`)
  // Labels prevent registry drift, not a substitute for reviewing the assertions.
  for (const lane of input.lanes.filter((lane) => lane.id === 'security' || lane.id.startsWith('native-'))) {
    const suite = lane.id === 'security' ? 'security' : 'platform'
    const labels = new Set<string>()
    for (const path of input.suites[suite] ?? []) {
      if (!input.exists(path)) continue
      // A spec prefix (`0003-AC-12`) names another spec's row; bare `AC-n` stays spec 0001.
      const ids = [
        ...input.testText(path).matchAll(/\b(?:(\d{4})-)?AC-(\d+(?:[–-]\d+)?(?:,\d+(?:[–-]\d+)?)*)/g),
      ].flatMap((match) =>
        match[2].split(',').flatMap((part) => {
          const [start, end = start] = part.split(/[–-]/).map(Number)
          const prefix = match[1] ? `${match[1]}-` : ''
          return Array.from({length: Math.max(0, end - start + 1)}, (_, i) => `${prefix}AC-${start + i}`)
        }),
      )
      ids.forEach((id) => labels.add(id))
      require(ids.some((id) => lane.ac_ids.includes(id)), `${lane.id}: ${path} asserts no declared lane acceptance ID`)
    }
    require(lane.ac_ids.every((id) => labels.has(id)), `${lane.id}: declared lane acceptance IDs lack test labels`)
  }
  const platform = input.suites.platform ?? []
  for (const path of input.testFiles)
    if (WINDOWS_ONLY.test(input.testText(path)))
      require(platform.some(
        (entry) => path === entry || (entry.endsWith('/') && path.startsWith(entry)),
      ), `${path}: Windows-only cases outside the platform suite never run in CI`)
  for (const lane of input.lanes) {
    const expected = requiredChecks[lane.id] ?? []
    require(lane.checks.length === expected.length &&
      lane.checks.every(
        (check, index) =>
          check.id === expected[index] &&
          JSON.stringify(check.command) === JSON.stringify(['bun', 'run', expected[index]]),
      ), `${lane.id}: required ordered check contract changed`)
    require(lane.fixture_scope.trim(), `${lane.id}: invalid scope`)
    require(lane.checks.length &&
      lane.checks.every(
        (check) =>
          check.command.length === 3 &&
          check.command[0] === 'bun' &&
          check.command[1] === 'run' &&
          input.package.scripts[check.command[2]],
      ), `${lane.id}: missing command entrypoint`)
    require(lane.ac_ids.every((id) => acceptanceIds.includes(id)) &&
      lane.br_ids.every((id) => businessRuleIds.includes(id)), `${lane.id}: unknown AC/BR`)
  }
  const ci = input.ci
  require(ci.on?.pull_request &&
    !ci.on.pull_request.paths &&
    !ci.on.pull_request['paths-ignore'], 'Every PR must run every module without path skips')
  require(ci.jobs?.lanes?.strategy?.['fail-fast'] === false &&
    !ci.jobs.lanes.needs, 'Modules must be independent with fail-fast disabled')
  type MatrixRow = {
    lane: string
    os?: string
    harness?: string
    scope?: string
    fixture?: string
    timeout?: number
    checks?: string[]
  }
  const matrix: MatrixRow[] = ci.jobs?.lanes?.strategy?.matrix?.include ?? []
  const rowsOf = (id: string) => matrix.filter((row) => row.lane === id)
  // The load check is one lane with one matrix row per job (harness, scope, fixture) and runner; every other lane is one
  // row. On macOS the native-macos row also runs every load-check job, so a PR needs one macOS runner.
  const rowRunners = pluginLoadCheckRunners.filter((os) => os !== MACOS_SEQUENCE.os)
  const rowCount = (id: string) => (id === 'plugin-load-check' ? pluginLoadCheckJobs.length * rowRunners.length : 1)
  const macosRows = matrix.filter((row) => row.os === MACOS_SEQUENCE.os)
  const sequenceChecks = [...new Set([...requiredChecks[MACOS_SEQUENCE.lane], ...requiredChecks['plugin-load-check']])]
  require(macosRows.length === 1 &&
    macosRows.every(
      (row) =>
        row.lane === MACOS_SEQUENCE.lane &&
        row.fixture === MACOS_SEQUENCE.fixture &&
        row.harness === undefined &&
        row.scope === undefined &&
        row.timeout === MACOS_SEQUENCE.timeoutMinutes &&
        JSON.stringify(row.checks) === JSON.stringify(sequenceChecks),
    ) &&
    matrix.every(
      (row) => row.os === MACOS_SEQUENCE.os || row.timeout === undefined,
    ), 'One macOS job must run native-macos and then every load-check job, under its own timeout')
  require(matrix.length === required.reduce((sum, id) => sum + rowCount(id), 0) &&
    required.every((id) => rowsOf(id).length === rowCount(id)) &&
    pluginLoadCheckJobs.every((job) =>
      rowRunners.every(
        (os) =>
          rowsOf('plugin-load-check').filter(
            (row) =>
              row.harness === job.harness &&
              row.scope === job.scope &&
              row.fixture === ('fixture' in job ? job.fixture : undefined) &&
              row.os === os,
          ).length === 1,
      ),
    ), 'Workflow matrix differs from registry')
  require(matrix.find((row: {lane: string}) => row.lane === 'native-windows')?.os === 'windows-latest' &&
    matrix.find((row: {lane: string}) => row.lane === 'native-macos')?.os ===
      'macos-26', 'Native jobs must use the selected native hosted runners (no cross-compilation)')
  // Hosted Intel macOS runners are being wound down: one advisory smoke job may use one, and no required job may.
  type Job = {'runs-on'?: string; 'timeout-minutes'?: number; steps?: Record<string, unknown>[]}
  const jobs = (ci.jobs ?? {}) as Record<string, Job>
  const smoke = jobs[INTEL_SMOKE_JOB]
  const smokeRuns = (smoke?.steps ?? []).map((step) => step.run)
  require(smoke?.['runs-on'] === 'macos-15-intel' &&
    (smoke['timeout-minutes'] ?? 0) > 0 &&
    (smoke['timeout-minutes'] ?? 0) <= 10 &&
    ['bun install --frozen-lockfile', 'bun run build', 'bun run test:compiled'].every((run) =>
      smokeRuns.includes(run),
    ) &&
    (smoke.steps ?? [])
      .filter((step) => String(step.uses).startsWith('actions/checkout@'))
      .every((step) => (step.with as Record<string, unknown>)?.ref === '${{ github.sha }}') &&
    ![ci.jobs?.gate?.needs ?? []].flat().includes(INTEL_SMOKE_JOB) &&
    matrix.every((row) => (ciRunners as readonly string[]).includes(String(row.os))) &&
    Object.entries(jobs).every(
      ([id, job]) => id === 'lanes' || id === INTEL_SMOKE_JOB || job['runs-on'] === 'ubuntu-latest',
    ), 'Intel macOS must be one advisory, timeboxed smoke job that the gate does not need')
  require(LANE_BUDGET_MS > 0 &&
    LANE_BUDGET_MS <= 600000 &&
    // Only the macOS row, which runs two lanes' checks, sets its own timeout; capped so it stays a feedback budget.
    ci.jobs?.lanes?.['timeout-minutes'] === `\${{ matrix.timeout || ${LANE_BUDGET_MS / 60000} }}` &&
    MACOS_SEQUENCE.timeoutMinutes <= 15 &&
    ci.jobs?.gate?.['timeout-minutes'] <= 5, 'Feedback execution budgets missing')
  const registryChecks = (id: string) =>
    input.lanes.find((lane) => lane.id === id)?.checks.map((check) => check.command[2]) ?? []
  const rowChecks = (row: MatrixRow) =>
    row.os === MACOS_SEQUENCE.os
      ? [...new Set([...registryChecks(row.lane), ...registryChecks('plugin-load-check')])]
      : registryChecks(row.lane)
  require(input.lanes.every((lane) => rowsOf(lane.id).length > 0) &&
    matrix.every(
      (row) => JSON.stringify(row.checks) === JSON.stringify(rowChecks(row)),
    ), 'Workflow matrix checks differ from registry')
  const lanes = ci.jobs?.lanes as {env?: Record<string, string>; steps?: Record<string, unknown>[]} | undefined
  const steps = lanes?.steps ?? []
  // Lanes run without credentials: no secret or token reference anywhere, and no env beyond the load-check selectors.
  require(!/\bsecrets\b|github\.token/.test(JSON.stringify(ci)), 'CI must not reference secrets or tokens')
  require(ci.env === undefined &&
    JSON.stringify(lanes?.env) === JSON.stringify(laneJobEnv) &&
    steps.every((step) => step.env === undefined), 'Lane job env must equal the declared allowlist')
  const longest = Math.max(0, ...input.lanes.map((lane) => lane.checks.length))
  require(Array.from({length: longest}, (_, index) => `matrix.checks[${index}]`).every((check) =>
    steps.some(
      (step) =>
        String(step.if).startsWith('always()') &&
        String(step.if).includes(check) &&
        step.run === `bun run \${{ ${check} }}`,
    ),
  ), 'Every registered check must run as its own step, even after an earlier failure')
  const gate = ci.jobs?.gate
  const result = (gate?.steps ?? []).find((step: Record<string, unknown>) =>
    JSON.stringify(step).includes('needs.lanes.result'),
  )
  require(gate?.name === 'Deterministic gate' &&
    gate.if === 'always()' &&
    [gate.needs ?? []].flat().includes('lanes') &&
    result &&
    result.if === undefined &&
    // Exact script only: a suffix like `|| true` would neutralize the comparison.
    String(result.run).trim() ===
      'echo "lanes: $LANES"\ntest "$LANES" = success', 'Always-run gate must require every lane to succeed')
  // A tolerated failure would let needs.lanes.result report success.
  require([lanes, gate, ...steps, ...(gate?.steps ?? [])].every(
    (item) => item?.['continue-on-error'] === undefined,
  ), 'Lane and gate failures must not be tolerated')
  require(JSON.stringify(ci.permissions) === JSON.stringify({contents: 'read'}), 'CI token must stay read-only')
  require(steps.some((step) => step.run === 'bun install --frozen-lockfile'), 'CI frozen install missing')
  require(steps
    .filter((step) => String(step.uses).startsWith('actions/checkout@'))
    .every(
      (step) => (step.with as Record<string, unknown>)?.ref === '${{ github.sha }}',
    ), 'CI must check out the exact tested SHA')
  const setups = steps.filter((step) => String(step.uses).startsWith('oven-sh/setup-bun@'))
  require(setups.length === 1 &&
    setups.every(
      (step) => (step.with as Record<string, unknown>)?.['bun-version-file'] === '.bun-version',
    ), 'CI Bun pin differs')
  // The requirement cannot be conditional on the very setup step an edit can remove.
  for (const id of ['quality', 'test', 'build', 'publish-npm']) {
    const job = input.release.jobs?.[id] as {steps?: Record<string, unknown>[]} | undefined
    require(job, `Required release job missing: ${id}`)
    const steps = job?.steps ?? []
    const setups = steps.filter((step) => String(step.uses).startsWith('oven-sh/setup-bun@'))
    require(steps.some((step) => step.run === 'bun install --frozen-lockfile'), 'Release frozen install missing')
    require(setups.length === 1 &&
      setups.every(
        (step) => (step.with as Record<string, unknown>)?.['bun-version-file'] === '.bun-version',
      ), 'Release Bun pin differs')
  }
  const releaseJobs = (input.release.jobs ?? {}) as Record<
    string,
    {needs?: string | string[]; if?: string; steps?: Record<string, unknown>[]}
  >
  const releaseNeeds = (id: string) => [releaseJobs[id]?.needs ?? []].flat()
  require(releaseJobs['ci-gate']?.steps?.some((step) =>
    String(step.run).includes('"Deterministic gate"'),
  ), 'Release CI gate missing')
  require(releaseJobs.build?.steps?.some((step) =>
    String(step.run).includes('dist/forge-linux-x64 --version'),
  ), 'Release binary smoke test missing')
  require(['ci-gate', 'build'].every((id) =>
    releaseNeeds('publish-npm').includes(id),
  ), 'npm must publish after the CI gate and the binary smoke test')
  require(releaseNeeds('github-release').includes('publish-npm'), 'GitHub release must wait for npm')
  require(['homebrew', 'scoop'].every((id) =>
    releaseNeeds(id).includes('github-release'),
  ), 'Homebrew and Scoop must wait for the GitHub release')
  require(input.release.on?.workflow_dispatch?.inputs?.dry_run?.type === 'boolean', 'Release dry_run input missing')
  const stableOnly = "${{ !contains(github.event.inputs.tag || github.ref_name, '-') }}"
  require(['homebrew', 'scoop'].every(
    (id) => releaseJobs[id]?.if === stableOnly,
  ), 'Prereleases must not update Homebrew or Scoop')
  const npmSteps = releaseJobs['publish-npm']?.steps ?? []
  require(npmSteps.some((step) => String(step.run).includes('echo "dist_tag=next"')) &&
    npmSteps
      .filter((step) => String(step.run).includes('npm publish'))
      .every((step) =>
        String(step.run).includes('${DIST_TAG:+--tag "${DIST_TAG}"}'),
      ), 'npm prereleases must publish under the next dist-tag')
  // Exact expressions only: a prefix check would accept `!inputs.dry_run && x || true`.
  const dryRunGuards = [
    '${{ !inputs.dry_run }}',
    "${{ !inputs.dry_run && steps.npm-version.outputs.published != 'true' }}",
  ]
  for (const job of Object.values(releaseJobs))
    for (const step of job.steps ?? [])
      if (
        ['softprops/action-gh-release@', 'actions/create-github-app-token@'].some((action) =>
          String(step.uses).startsWith(action),
        ) ||
        /git push|npm publish(?![^\n]*--dry-run)/.test(String(step.run))
      )
        require(dryRunGuards.includes(String(step.if)), 'Release publish step must be skipped in a dry run')
  const safety = input.docs.find((doc) => doc.path === 'docs/safety-contract.md')?.text ?? ''
  require(businessRuleIds.every((id) => safety.includes(id)), 'Documented safety ledger incomplete')
  require([
    'Serialize sync',
    'legacy-unknown',
    'Do not downgrade',
    'separate approved contracts',
    'MCP',
    'owner',
    'untrusted',
  ].every((term) => safety.includes(term)), 'Migration/future-interface/owner boundaries missing')
  return errors
}
if (import.meta.main) {
  try {
    const errors = validateContracts(contractInputs())
    for (const error of errors) console.error(error)
    process.exitCode = errors.length ? 1 : 0
  } catch {
    console.error('Contract inputs unavailable or malformed')
    process.exitCode = 1
  }
}
