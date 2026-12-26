# Command-line tools

Spawn the real executable, the way a user types it. Importing the command function skips argument parsing and exit codes.

- **Temporary config and data directory per row.** Never touch the user's own.
- **Build the environment from nothing.** Spreading `process.env` hands the tool every database URL, token and config path in the shell. Add only what it needs to run.
- **Check three things**: output, exit code, and the files or rows written.
- **Check inputs are unchanged**: hash them before and after.
- **At least one row per command**, plus unknown command, missing config and empty result.
- **Stubbed providers or recorded responses** are stand-ins: name them in the evidence.
- A second run that must not duplicate data is its own row.
- Evidence is a transcript per row.

```js
// .claude/skills/verify/verify.mjs
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runRows } from './contract.mjs'

const skillDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(skillDir, '../../..')

// The node running this driver comes first, so a version manager's shim is not asked to work without its HOME.
const PATH = [path.dirname(process.execPath), process.env.PATH].join(path.delimiter)

const command = (id, argv, { exit = 0, output, standIn, vars = {} } = {}) => async (outDir) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'))
  try {
    const env = { PATH, HOME: dir, XDG_CONFIG_HOME: dir, XDG_DATA_HOME: dir, XDG_CACHE_HOME: dir, XDG_STATE_HOME: dir, ...vars }
    const run = spawnSync(argv[0], argv.slice(1), { cwd: root, env, encoding: 'utf8', timeout: 30_000 }) // 30 s: half the quick budget
    const file = `${id}.txt`
    fs.writeFileSync(path.join(outDir, file), `$ ${argv.join(' ')}\n${run.stdout}${run.stderr}\nexit ${run.status}\n`)
    if (run.status !== exit) throw new Error(`exit ${run.status}, expected ${exit} (see ${file})`)
    if (output && !output.test(run.stdout + run.stderr)) throw new Error(`output does not match ${output} (see ${file})`)
    return standIn ? `${file} (stand-in: ${standIn})` : file
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const drivers = {
  'help.smoke': command('help.smoke', ['node', 'bin/tool.js', '--help'], { output: /Usage/ }),
}

process.exit(await runRows({ root, skillDir, drivers, args: process.argv.slice(2) }))
```

A tool that stores data outside `HOME` needs its own flag or variable pointed at the temporary directory. If it has none, leave those rows under "Not driven because".
