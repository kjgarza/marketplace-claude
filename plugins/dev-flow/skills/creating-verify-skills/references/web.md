# Web apps and static sites

Drive with Playwright from the skill folder's own `package.json`, so app dependencies stay untouched. Never drive the user's own browser profile. Build a static site first, then serve it.

- **Own port**, one the app never uses. Refuse it if it already answers.
- **The server gets no inherited environment**, only `PATH`, a temporary `HOME` and the variables you name. A database URL or API key in the shell would otherwise reach the app under test. If it needs a variable to start, set a stand-in value.
- **Fresh browser context per row and width**, at 390 and 1280 pixels.
- **Set the browser language** (`LOCALE`) to the one the app's users have. Left unset, the headless browser is English, so date and number formats and any language detection differ from what a user sees.
- **Waiting assertions** (`locator.waitFor()`). An instant check after navigation reports a working screen as broken.
- **Short timeouts.** Playwright waits 30 s per action by default, so one broken screen shared by many rows overruns the full-run budget.
- **Keep the server's output** and print it when the server does not start. Without it, "could not run" says nothing about why.
- **Viewport screenshots**, not full-page: a full-page capture paints fixed bars across the middle. Add a second shot scrolled to the end when the page scrolls.
- **Fail on page errors, console errors, and any request to your own server that fails or answers 400 or more.** A missing image, script or API route throws no page error. A lazy image is only requested once scrolled to, so scroll a long page first. A row that expects an error, such as an unknown URL, names it in `expected`.
- **Build every variant.** For a site built once per theme or locale, build each into its own folder, serve the one the row names, and fail that variant's rows if its build fails.
- **Reach states through the UI**: click, type, navigate. Setting storage or calling a test endpoint skips what the user does.
- Recorded API responses are a stand-in: say so in the evidence.

```js
// .claude/skills/verify/verify.mjs
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { CouldNotRun, runRows } from './contract.mjs'

const skillDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(skillDir, '../../..')
const PORT = 5199 // not the dev server's port, so a server the user left running is never driven
const BASE = `http://127.0.0.1:${PORT}`
const LOCALE = 'en-US' // the app's language, for example 'de-DE'
const up = () => fetch(BASE, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)
let browser

async function setup() {
  if (await up()) throw new CouldNotRun(`port ${PORT} already answers`)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-home-'))
  process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }))
  const env = { PATH: [path.dirname(process.execPath), process.env.PATH].join(path.delimiter), HOME: home } // add what the app needs to start
  const server = spawn('./node_modules/.bin/vite', ['--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = '' // the end of what the server printed, shown if it does not start
  const keep = (chunk) => { output = (output + chunk).slice(-4000) }
  server.stdout.on('data', keep)
  server.stderr.on('data', keep)
  server.on('error', (e) => keep(e.message)) // the binary is missing or not executable
  process.on('exit', () => server.kill())
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130))
  const exited = () => server.exitCode !== null
  for (let i = 0; i < 60 && !exited() && !(await up()); i++) await new Promise((r) => setTimeout(r, 500)) // 30 s cold start
  if (exited() || !(await up())) {
    throw new CouldNotRun(`server ${exited() ? 'exited during startup' : 'not ready after 30 s'}:\n${output.trim()}`)
  }
  browser = await chromium.launch()
  return async () => { await browser.close(); server.kill() }
}

const view = (id, drive, { expected = [] } = {}) => async (outDir) => {
  const shots = []
  for (const [width, height] of [[390, 844], [1280, 900]]) {
    const context = await browser.newContext({ viewport: { width, height }, locale: LOCALE })
    context.setDefaultTimeout(8000) // actions and waits: a local screen renders well within this
    context.setDefaultNavigationTimeout(30000) // the first load compiles on demand
    const page = await context.newPage()
    const errors = []
    const note = (text) => { if (!expected.some((pattern) => pattern.test(text))) errors.push(text) }
    const own = (url) => url.startsWith(BASE)
    page.on('pageerror', (e) => note(`page error: ${e.message}`))
    page.on('console', (m) => { if (m.type() === 'error') note(`console error: ${m.text()} ${m.location().url}`) })
    page.on('response', (r) => { if (own(r.url()) && r.status() >= 400) note(`${r.status()} from ${r.url()}`) })
    page.on('requestfailed', (r) => { // ERR_ABORTED is a request the page dropped by navigating away
      if (own(r.url()) && r.failure()?.errorText !== 'net::ERR_ABORTED') note(`request failed: ${r.url()}`)
    })
    try {
      await drive(page)
      if (errors.length) throw new Error(`at ${width}px: ${errors[0]}`)
    } finally {
      shots.push(`${id}.${width}.png`) // taken on failure too
      await page.screenshot({ path: path.join(outDir, shots.at(-1)) })
      await context.close()
    }
  }
  return shots.join(', ')
}

const drivers = {
  'home.smoke': view('home.smoke', async (page) => {
    await page.goto(BASE)
    await page.getByRole('heading', { level: 1 }).waitFor()
  }),
}

process.exit(await runRows({ root, skillDir, drivers, args: process.argv.slice(2), setup }))
```

`--doctor` runs `setup` and its teardown. If a server can answer while the app is broken, load a page in `setup` and throw `CouldNotRun` when it is not the app.
