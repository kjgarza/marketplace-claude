# Bots, APIs and workers

The user's entry point is the incoming message or request. Build the real app in-process (or start it on its own port) and hand the input to the real handler.

- **Temporary database per row**, migrated by the app's own migrations. Never open the project's data directory.
- **Capture outgoing calls** at the last boundary the app offers: an API transformer, an injected client, a local fake server. Nothing may reach the real platform.
- **Config from the driver**: dummy tokens and test ids. Never read `.env`.
- **Stub the model**, and give the real model its own `paid:` row.
- **Check replies and rows written**, not only that no error was raised.
- **Cover the refusals**: unknown sender, bad input, unconfigured feature.
- **Fail on handler errors.** Many frameworks swallow them in an error middleware; collect them and throw.
- Evidence is a JSON file per row holding the input, the captured calls and the rows.

Add a safety row that hashes the real data directory before and after the run and fails on any change.

```js
// .claude/skills/verify/verify.mjs (createApp and its options stand for the app's own)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runRows } from './contract.mjs'
import { createApp } from '../../../src/app.js'

const skillDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(skillDir, '../../..')

const message = (id, input, check) => async (outDir) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'))
  const sent = []
  try {
    const app = await createApp({ db: path.join(dir, 'db.sqlite'), send: async (call) => sent.push(call) })
    await app.handle(input)
    check(sent, app)
    return `${id}.json (stand-in: captured outgoing calls, stub model)`
  } finally {
    fs.writeFileSync(path.join(outDir, `${id}.json`), JSON.stringify({ input, sent }, null, 2))
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const drivers = {
  'start.smoke': message('start.smoke', { text: '/start', from: 1 }, (sent) => {
    if (sent.length !== 1) throw new Error(`expected one reply, got ${sent.length}`)
  }),
}

process.exit(await runRows({ root, skillDir, drivers, args: process.argv.slice(2) }))
```

If the app cannot be built without real credentials or an app-code change, leave the row under "Not driven because" and say so.
