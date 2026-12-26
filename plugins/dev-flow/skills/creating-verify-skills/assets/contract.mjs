// Verify contract: states.md in, rows chosen, report.md out.
// Copy this file into .claude/skills/verify/ unchanged. The driver beside it supplies only the
// drive functions. contract.py is the same contract in Python; change both together.
//
//   process.exit(await runRows({ root, skillDir, drivers, args: process.argv.slice(2), setup }))
//
// drivers: { '<row id>': async (outDir) => 'evidence' }   throw to fail the row
// setup:   optional async () => teardown; runs once, only if at least one row will run.
//          Throw CouldNotRun (a busy port, say) to exit 2 without creating a run folder.
// Exit codes: 0 all driven rows passed, 1 a row failed, 2 could not run.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const COLUMNS = ['Id', 'Surface', 'State', 'Touches', 'How to reach it', 'Proves it works', 'Not driven because']

export class CouldNotRun extends Error {}

export function parseArgs(argv) {
  const out = { mode: 'full', slug: null, only: null, paid: false, doctor: false }
  const value = (i) => {
    if (argv[i] === undefined || argv[i].startsWith('--')) throw new CouldNotRun(`${argv[i - 1]} needs a value`)
    return argv[i]
  }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--quick') out.mode = 'quick'
    else if (argv[i] === '--paid') out.paid = true
    else if (argv[i] === '--doctor') out.doctor = true
    else if (argv[i] === '--slug') out.slug = value(++i)
    else if (argv[i] === '--only') out.only = value(++i)
    else throw new CouldNotRun(`unknown flag ${argv[i]}`)
  }
  // One folder per mode by default, so a quick or --only run keeps the day's full report.
  out.slug ??= out.only ? 'partial' : out.mode === 'quick' ? 'quick' : 'run'
  if (!/^[A-Za-z0-9._-]+$/.test(out.slug)) throw new CouldNotRun('--slug may hold letters, digits, ".", "_" and "-" only')
  return out
}

const cells = (line) =>
  line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.replaceAll('\\|', '|').trim())
const bare = (s) => s.replace(/^`(.*)`$/, '$1')

export function parseStates(markdown) {
  const lines = markdown.split(/\r?\n/)
  const head = lines.findIndex((l) => l.trim().startsWith('|') && cells(l).join('|') === COLUMNS.join('|'))
  if (head < 0) throw new CouldNotRun(`states.md needs one table with the columns: ${COLUMNS.join(', ')}`)
  const rows = []
  for (let i = head + 2; i < lines.length && lines[i].trim().startsWith('|'); i++) {
    const c = cells(lines[i])
    if (c.length !== COLUMNS.length) throw new CouldNotRun(`states.md line ${i + 1} has ${c.length} cells, expected ${COLUMNS.length}`)
    const [id, surface, state, touches, reach, proves, notDriven] = c
    const row = { id: bare(id), surface, state, touches: touches.split(',').map((t) => bare(t.trim())).filter(Boolean), reach, proves, notDriven }
    if (!row.id || rows.some((r) => r.id === row.id)) throw new CouldNotRun(`states.md line ${i + 1}: missing or repeated Id`)
    rows.push(row)
  }
  // A second table or a row after a blank line would be dropped without a word.
  if (lines.slice(head + 2 + rows.length).some((l) => l.trim().startsWith('|')))
    throw new CouldNotRun('states.md must hold one unbroken table')
  return rows
}

/** Staged, unstaged, deleted and untracked paths from the repo root, both sides of a rename. */
export function changedFiles(root) {
  let out
  try {
    out = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  } catch (e) {
    throw new CouldNotRun(`git status failed: ${String(e.message).split('\n')[0]}`)
  }
  const fields = out.split('\0')
  const files = new Set()
  for (let i = 0; i < fields.length; i++) {
    if (!fields[i]) continue
    files.add(fields[i].slice(3))
    // A rename or copy record is followed by its original path as a field of its own.
    if (/[RC]/.test(fields[i].slice(0, 2))) files.add(fields[++i])
  }
  return [...files]
}

export function selectRows(rows, { mode, changed, watch, only, paid }) {
  const run = []
  const skipped = []
  const touched = (row, file) => row.touches.some((t) => t !== '*' && file.startsWith(t))
  for (const row of rows) {
    const skip = (reason) => skipped.push({ id: row.id, state: row.state, reason })
    if (row.notDriven && !(paid && row.notDriven.startsWith('paid:'))) skip(row.notDriven)
    else if (only && !row.id.includes(only)) skip(`filtered out by --only ${only}`)
    else if (mode === 'quick' && !row.touches.includes('*') && !changed.some((f) => touched(row, f))) skip('not touched by this change')
    else run.push(row)
  }
  if (mode === 'quick' && !changed.length) skipped.push({ id: '-', state: 'quick selection', reason: 'no changed files' })
  for (const file of changed) {
    if (watch.some((w) => file.startsWith(w)) && !rows.some((r) => touched(r, file)))
      skipped.push({ id: '-', state: 'changed file', reason: `no row covers \`${file}\`` })
  }
  return { run, skipped }
}

const cell = (s) => String(s).trim().replace(/\s*\r?\n\s*/g, ' ').replaceAll('|', '\\|')
const table = (third, list) => [
  `| Id | State | ${third} |`,
  '|---|---|---|',
  ...(list.length ? list.map((r) => `| ${cell(r.id)} | ${cell(r.state)} | ${cell(r.value)} |`) : ['| None | | |']),
]

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    throw new CouldNotRun(`cannot read ${file}`)
  }
}

// A server that does not start is "could not run", not a failed row.
async function start(setup) {
  try {
    return await setup?.()
  } catch (e) {
    throw e instanceof CouldNotRun ? e : new CouldNotRun(`setup failed: ${String(e?.message ?? e).split('\n')[0]}`)
  }
}

export async function runRows({ root, skillDir, drivers, args, setup, log = console.log }) {
  let teardown
  try {
    const opts = parseArgs(args)
    const rows = parseStates(read(path.join(skillDir, 'states.md')))
    if (!rows.some((r) => r.touches.includes('*'))) throw new CouldNotRun('states.md has no smoke row (Touches `*`)')
    const unknown = Object.keys(drivers).filter((id) => !rows.some((r) => r.id === id))
    if (unknown.length) throw new CouldNotRun(`drivers without a row in states.md: ${unknown.join(', ')}`)
    if (opts.doctor) {
      teardown = await start(setup)
      log('doctor: ok')
      return 0
    }
    const watch = read(path.join(skillDir, 'watch-paths')).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    const { run, skipped } = selectRows(rows, { ...opts, changed: changedFiles(root), watch })
    if (!run.length) throw new CouldNotRun('no row selected to run')

    if (run.some((r) => drivers[r.id])) teardown = await start(setup)

    const mode = opts.only ? 'partial' : opts.mode
    const now = new Date()
    const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
    const outDir = path.join(root, '.verify', `${date}-${opts.slug}`)
    const reportFile = path.join(outDir, 'report.md')
    fs.mkdirSync(outDir, { recursive: true })
    fs.rmSync(reportFile, { force: true }) // an interrupted run must not leave an earlier report

    const verified = []
    const notVerified = []
    let failed = false
    for (const row of rows) {
      const driver = drivers[row.id]
      const skip = skipped.find((s) => s.id === row.id)
      const fail = (value) => { notVerified.push({ id: row.id, state: row.state, value }); failed = true }
      if (!driver && !row.notDriven) {
        // Listed in every mode; only a row this run should have driven fails it.
        if (skip) notVerified.push({ id: row.id, state: row.state, value: 'no driver' })
        else fail('no driver')
      } else if (skip) notVerified.push({ id: row.id, state: row.state, value: skip.reason })
      else if (!driver) fail('no driver')
      else {
        try {
          const evidence = await driver(outDir)
          if (!String(evidence ?? '').trim()) throw new Error('driver returned no evidence')
          verified.push({ id: row.id, state: row.state, value: evidence })
          log(`ok   ${row.id}`)
        } catch (e) {
          if (e instanceof CouldNotRun) throw e
          const message = String(e?.message ?? e).split('\n')[0]
          fail(`FAILED: ${message}`)
          log(`FAIL ${row.id}  ${message}`)
        }
      }
    }
    for (const s of skipped.filter((x) => x.id === '-')) notVerified.push({ id: s.id, state: s.state, value: s.reason })

    const report = [`mode: ${mode}`, '', '### Verified', ...table('Evidence', verified), '', '### Not verified', ...table('Reason', notVerified), ''].join('\n')
    fs.writeFileSync(`${reportFile}.tmp`, report)
    fs.renameSync(`${reportFile}.tmp`, reportFile)
    log(`\n${report}\nReport: ${path.relative(root, reportFile)}`)
    return failed ? 1 : 0
  } catch (e) {
    if (!(e instanceof CouldNotRun)) throw e
    log(`could not run: ${e.message}`)
    return 2
  } finally {
    await teardown?.()
  }
}
