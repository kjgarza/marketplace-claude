import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CouldNotRun, changedFiles, parseArgs, parseStates, runRows, selectRows } from '../skills/creating-verify-skills/assets/contract.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const states = fs.readFileSync(path.join(here, 'fixtures/states.md'), 'utf8')
const expected = fs.readFileSync(path.join(here, 'fixtures/expected-full.md'), 'utf8')
const moduleUrl = new URL('../skills/creating-verify-skills/assets/contract.mjs', import.meta.url).href
const rows = parseStates(states)
const drivers = { 'home.smoke': async () => 'home a | b\nsecond line', 'cart.empty': async () => 'cart.png' }

const git = (root, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root })
const write = (root, file, body = 'one\ntwo\nthree\n') => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), body)
}
function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-'))
  const skillDir = path.join(root, '.claude/skills/verify')
  write(root, '.claude/skills/verify/states.md', states)
  write(root, '.claude/skills/verify/watch-paths', '# app\nsrc/\n')
  write(root, '.gitignore', '.verify/\n')
  write(root, 'src/cart/a.ts')
  git(root, 'init', '-q')
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'init')
  return { root, skillDir }
}
async function run(r, args = [], opts = {}) {
  const code = await runRows({ ...r, drivers, args, log: () => {}, ...opts })
  const dir = path.join(r.root, '.verify')
  const found = fs.existsSync(dir) ? fs.readdirSync(dir).map((d) => path.join(dir, d, 'report.md')).filter((f) => fs.existsSync(f)) : []
  return { code, report: found.length ? fs.readFileSync(found[0], 'utf8') : null }
}
const ids = (list) => list.map((r) => r.id)
const pick = (mode, changed, extra = {}) => selectRows(rows, { mode, changed, watch: ['src/'], only: null, paid: false, ...extra })

test('parses rows and splits Touches', () => {
  assert.deepEqual(ids(rows), ['home.smoke', 'cart.empty', 'pay.live', 'old.row'])
  assert.deepEqual(rows[1].touches, ['src/cart/', 'src/shared/'])
  assert.deepEqual(rows[0].touches, ['*'])
})
test('escaped pipe stays inside a cell', () => assert.equal(rows[0].proves, 'heading a | b visible'))
test('a table with a missing column cannot run', () => {
  assert.throws(() => parseStates('| Id | State |\n|---|---|\n'), CouldNotRun)
  assert.throws(() => parseStates(states + '| x | y |\n'), CouldNotRun)
})
test('parses flags and rejects unknown ones', () => {
  assert.deepEqual(parseArgs([]), { mode: 'full', slug: 'run', only: null, paid: false, doctor: false })
  assert.equal(parseArgs(['--quick', '--slug', 'x']).mode, 'quick')
  assert.throws(() => parseArgs(['--quik']), CouldNotRun)
  assert.throws(() => parseArgs(['--slug', '../x']), CouldNotRun)
  assert.throws(() => parseArgs(['--only']), CouldNotRun)
})
test('quick runs matching rows plus smoke', () => assert.deepEqual(ids(pick('quick', ['src/cart/a b.ts']).run), ['home.smoke', 'cart.empty']))
test('quick sees deleted and renamed files', () => {
  const { root } = repo()
  write(root, 'src/cart/gone.ts', 'x\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'more')
  fs.mkdirSync(path.join(root, 'lib'))
  git(root, 'mv', 'src/cart/a.ts', 'lib/a.ts')
  fs.rmSync(path.join(root, 'src/cart/gone.ts'))
  write(root, 'src/new file.ts')
  assert.deepEqual(changedFiles(root).sort(), ['lib/a.ts', 'src/cart/a.ts', 'src/cart/gone.ts', 'src/new file.ts'])
})
test('quick on a clean tree runs smoke only', async () => {
  const { code, report } = await run(repo(), ['--quick'])
  assert.equal(code, 0)
  assert.match(report, /^mode: quick\n/)
  assert.match(report, /\| - \| quick selection \| no changed files \|/)
  assert.match(report, /\| cart\.empty \| empty \| not touched by this change \|/)
  assert.doesNotMatch(report, /cart\.png/)
})
test('changed watched file with no row is reported', async () => {
  const r = repo()
  write(r.root, 'src/new.ts')
  const { code, report } = await run(r, ['--quick'])
  assert.equal(code, 0)
  assert.match(report, /\| - \| changed file \| no row covers `src\/new\.ts` \|/)
})
test('full run matches the shared report: no driver exits 1, paid is skipped', async () => {
  const { code, report } = await run(repo())
  assert.equal(code, 1)
  assert.equal(report, expected)
})
test('a skipped paid row does not fail a full run', async () => {
  const { code } = await run(repo(), [], { drivers: { ...drivers, 'old.row': async () => 'old.png' } })
  assert.equal(code, 0)
})
test('--paid runs the paid row', async () => {
  const { report } = await run(repo(), ['--paid'], { drivers: { ...drivers, 'pay.live': async () => 'receipt' } })
  assert.match(report, /\| pay\.live \| real charge \| receipt \|/)
})
test('an untouched row with no driver is listed but does not fail quick', async () => {
  const { code, report } = await run(repo(), ['--quick'])
  assert.equal(code, 0)
  assert.match(report, /\| old\.row \| legacy \| no driver \|/)
})
test('--only writes mode: partial', async () => {
  const { code, report } = await run(repo(), ['--only', 'cart'])
  assert.equal(code, 0)
  assert.match(report, /^mode: partial\n/)
  assert.match(report, /\| home\.smoke \| first load \| filtered out by --only cart \|/)
})
test('--only that matches nothing cannot run', async () => {
  assert.deepEqual(await run(repo(), ['--only', 'nothing']), { code: 2, report: null })
})
test('failing row exits 1 and is listed as FAILED: <message>', async () => {
  const { code, report } = await run(repo(), ['--only', 'cart'], { drivers: { 'cart.empty': async () => { throw new Error('no empty message\nstack') } } })
  assert.equal(code, 1)
  assert.match(report, /\| cart\.empty \| empty \| FAILED: no empty message \|/)
})
test('a driver with no evidence fails the row', async () => {
  const { code, report } = await run(repo(), ['--only', 'cart'], { drivers: { 'cart.empty': async () => '' } })
  assert.equal(code, 1)
  assert.match(report, /FAILED: driver returned no evidence/)
})
test('a driver for an unknown row cannot run', async () => {
  assert.equal((await run(repo(), [], { drivers: { ...drivers, typo: async () => 'x' } })).code, 2)
})
test('setup failure exits 2 and creates no run folder', async () => {
  const r = repo()
  const { code } = await run(r, [], { setup: async () => { throw new CouldNotRun('port in use') } })
  assert.equal(code, 2)
  assert.equal(fs.existsSync(path.join(r.root, '.verify')), false)
})
test('a setup that crashes is could not run, not a failed row', async () => {
  assert.equal((await run(repo(), [], { setup: async () => { throw new Error('server exited') } })).code, 2)
})
test('--doctor starts, stops and writes nothing', async () => {
  const r = repo()
  const calls = []
  const { code } = await run(r, ['--doctor'], { setup: async () => { calls.push('up'); return () => calls.push('down') } })
  assert.deepEqual([code, calls, fs.existsSync(path.join(r.root, '.verify'))], [0, ['up', 'down'], false])
})
test('a quick run keeps the full report of the same day', async () => {
  const r = repo()
  await run(r)
  await runRows({ ...r, drivers, args: ['--quick'], log: () => {} })
  const out = path.join(r.root, '.verify')
  const modes = fs.readdirSync(out).map((d) => fs.readFileSync(path.join(out, d, 'report.md'), 'utf8').split('\n')[0])
  assert.deepEqual(modes.sort(), ['mode: full', 'mode: quick'])
})
test('a second table or a detached row cannot run', () => {
  assert.throws(() => parseStates(states + '\n' + states), CouldNotRun)
  assert.throws(() => parseStates(states + '\n| a | b | c | d | e | f | g |\n'), CouldNotRun)
})
test('setup runs once and its teardown runs', async () => {
  const calls = []
  await run(repo(), [], { setup: async () => { calls.push('up'); return () => calls.push('down') } })
  assert.deepEqual(calls, ['up', 'down'])
})
test('report is written only after the last row', async () => {
  const r = repo()
  const first = await run(r)
  assert.ok(first.report)
  const script = `import { runRows } from ${JSON.stringify(moduleUrl)}
await runRows({ root: ${JSON.stringify(r.root)}, skillDir: ${JSON.stringify(r.skillDir)}, args: [], drivers: { 'home.smoke': async () => 'ok', 'cart.empty': async () => process.exit(7) } })`
  assert.equal(spawnSync(process.execPath, ['--input-type=module', '-e', script]).status, 7)
  const out = path.join(r.root, '.verify')
  for (const d of fs.readdirSync(out)) assert.equal(fs.existsSync(path.join(out, d, 'report.md')), false, 'stale or partial report left behind')
})
test('first line is the mode', async () => assert.equal((await run(repo())).report.split('\n')[0], 'mode: full'))
