#!/usr/bin/env node
/**
 * ratelimit-engine live dashboard
 *
 * Polls /__stats on a real running backend (examples/users-api) every 10ms
 * and renders a live terminal UI — Traffic bars, Sparkline, Top IPs, Live Feed.
 *
 * Usage:
 *   npx ratelimit-engine dashboard
 *   npx ratelimit-engine dashboard --url http://localhost:3000
 */

import * as readline from 'readline'
import { DashboardRenderer } from '../src/dashboard/DashboardRenderer.js'

// ── ANSI helpers ──────────────────────────────────────────────────────────────
const C = {
  reset:  '\x1b[0m',  bold:  '\x1b[1m',  dim:    '\x1b[2m',
  green:  '\x1b[32m', red:   '\x1b[31m', yellow: '\x1b[33m', cyan: '\x1b[36m',
}
const bold   = (s) => `${C.bold}${s}${C.reset}`
const dim    = (s) => `${C.dim}${s}${C.reset}`
const green  = (s) => `${C.green}${s}${C.reset}`
const red    = (s) => `${C.red}${s}${C.reset}`
const yellow = (s) => `${C.yellow}${s}${C.reset}`
const cyan   = (s) => `${C.cyan}${s}${C.reset}`
const SHOW   = '\x1b[?25h'

// ── CLI args ──────────────────────────────────────────────────────────────────
const urlArg  = process.argv.indexOf('--url')
let   baseUrl = urlArg !== -1 ? process.argv[urlArg + 1] : null

// ── Readline helper ───────────────────────────────────────────────────────────
const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
const ask = (q) => new Promise((resolve) => rl.question(q, (a) => resolve(a.trim())))

// ── Connectivity check ────────────────────────────────────────────────────────
async function checkBackend(url) {
  try {
    const res  = await fetch(`${url}/health`, { signal: AbortSignal.timeout(3000) })
    if (!res.ok) return { ok: false }
    const json = await res.json().catch(() => ({}))
    return { ok: true, rateLimit: json.rateLimit ?? null }
  } catch {
    return { ok: false }
  }
}

async function checkStats(url) {
  try {
    const res = await fetch(`${url}/__stats`, { signal: AbortSignal.timeout(3000) })
    return res.ok
  } catch {
    return false
  }
}

// ── Wizard helpers ────────────────────────────────────────────────────────────
async function askChoice(label, choices) {
  console.log(`\n  ${bold(label)}\n`)
  choices.forEach((c, i) => {
    console.log(`  ${bold(cyan(String(i + 1)))}. ${bold(c.label.padEnd(20))} ${dim(c.desc)}`)
  })
  const raw = await ask(`\n  Pick [1-${choices.length}]: `)
  const idx = parseInt(raw, 10) - 1
  return (isNaN(idx) || idx < 0 || idx >= choices.length) ? choices[0] : choices[idx]
}

async function askNumber(label, def) {
  const raw = await ask(`  ${label} ${dim(`[${def}]`)}: `)
  const n   = parseInt(raw, 10)
  return isNaN(n) || n <= 0 ? def : n
}

async function runWizard() {
  console.clear()
  console.log(`
  ${bold(cyan('⚡ ratelimit-engine'))}  ${dim('— Setup Wizard')}
  ${dim('─────────────────────────────────────────────────────────────')}
  ${dim('Generates a ready-to-use ratelimit.config.js for your project.')}
`)

  // Step 1 — Algorithm
  const algo = await askChoice('Step 1 — Choose an algorithm:', [
    { label: 'Token Bucket',   desc: 'Burst-friendly — refills tokens over time' },
    { label: 'Fixed Window',   desc: 'Simple counter per time window' },
    { label: 'Sliding Window', desc: 'Smooth rolling window, no boundary spikes' },
    { label: 'Leaky Bucket',   desc: 'Strict output rate, drops excess' },
    { label: 'Composite',      desc: 'Combine two algorithms (ALL / ANY)' },
  ])

  // Step 2 — Store
  const store = await askChoice('Step 2 — Choose a store:', [
    { label: 'Memory', desc: 'In-process store — single instance' },
    { label: 'Redis',  desc: 'Distributed store — multi-instance / clustered' },
  ])
  if (store.label === 'Redis') {
    console.log(`\n  ${yellow('Note:')} Make sure ${bold('ioredis')} is installed: ${dim('npm install ioredis')}`)
  }

  // Step 3 — Framework
  const framework = await askChoice('Step 3 — Choose your framework:', [
    { label: 'Express', desc: 'app.use(limiter.express())' },
    { label: 'Fastify', desc: 'fastify.addHook("onRequest", limiter.fastify())' },
    { label: 'Manual',  desc: 'limiter.check(ctx) — any framework' },
  ])

  // Step 4 — Key strategy
  const keyBy = await askChoice('Step 4 — How should requests be keyed?', [
    { label: 'By IP',       desc: 'One counter per client IP' },
    { label: 'By User',     desc: 'One counter per authenticated user' },
    { label: 'By Route',    desc: 'One counter per URL path' },
    { label: 'IP + Route',  desc: 'Separate counter per IP+route combination' },
  ])

  // Step 5 — Custom options
  console.log(`\n  ${bold('Step 5 — Custom options')} ${dim('(press Enter to skip each)')}`)
  const failOpenRaw = await ask(`\n  failOpen — allow requests when store is down? ${dim('[yes]')}: `)
  const failOpen    = failOpenRaw.toLowerCase() === 'no' ? 'false' : 'true'
  const onBlocked   = await ask(`  onBlocked message ${dim('[Rate limit exceeded, retry in {n}s]')}: `)

  // Summary
  console.log(`\n  ${dim('─────────────────────────────────────────────────────────────')}`)
  console.log(`  ${green(bold('✅ Done!'))} Here is your configuration:\n`)
  console.log(`  ${dim('Algorithm :')} ${bold(cyan(algo.label))}`)
  console.log(`  ${dim('Store     :')} ${bold(store.label)}`)
  console.log(`  ${dim('Framework :')} ${bold(framework.label)}`)
  console.log(`  ${dim('Key by    :')} ${bold(keyBy.label)}`)
  console.log(`  ${dim('failOpen  :')} ${bold(failOpen)}`)
  if (onBlocked) console.log(`  ${dim('onBlocked :')} ${bold(onBlocked)}`)
  console.log(`\n  ${dim('─────────────────────────────────────────────────────────────')}`)
  console.log(`
  ${bold('Note:')} The live backend (${cyan('server-with-limit.js')}) uses:
  ${dim('  FixedWindow  limit=10  window=30s  store=Memory  keyBy=IP')}

  ${dim('The wizard above shows how YOU would configure the engine')}
  ${dim('in your own project after')} ${cyan('npm i ratelimit-engine')}${dim('.')}
`)
  await ask(`  Press ${bold('Enter')} to start the live dashboard...`)
}

// ── Setup screen ──────────────────────────────────────────────────────────────
async function setup() {
  console.clear()
  console.log(`
  ${bold(cyan('⚡ ratelimit-engine'))}  ${dim('— Live Dashboard')}
  ${dim('─────────────────────────────────────────────────────────────')}

  Connects to ${cyan('server-with-limit.js')} and renders live traffic in real time.

  ${bold('Start the safe server first:')}
  ${dim('  cd examples/users-api')}
  ${cyan('  npm run start:safe')}

  ${bold('Then fire requests at it:')}
  ${dim('  npm run attack           ← 50 concurrent GET /users')}
  ${dim('  curl localhost:3000/users')}

  ${dim('─────────────────────────────────────────────────────────────')}
`)

  if (!baseUrl) {
    const raw = await ask(`  Backend URL ${dim('[http://localhost:3000]')}: `)
    baseUrl   = raw || 'http://localhost:3000'
  }

  process.stdout.write(`\n  ${dim('Checking connection...')}`)

  const { ok, rateLimit } = await checkBackend(baseUrl)
  if (!ok) {
    console.log(`\n\n  ${red('✗ Could not reach')} ${bold(baseUrl)}`)
    console.log(`  ${dim('Start the server:')} ${cyan('npm run start:safe')}\n`)
    process.exit(1)
  }

  const hasStats = await checkStats(baseUrl)
  if (!hasStats) {
    console.log(`\n\n  ${yellow('⚠ Connected but /__stats not found.')}`)
    console.log(`  ${dim('Make sure you are running')} ${cyan('server-with-limit.js')} ${dim('(not server-no-limit.js).')}`)
    console.log(`  ${dim('Run:')} ${cyan('npm run start:safe')}\n`)
    process.exit(1)
  }

  const mode = rateLimit === true  ? green('✅ rate limiting ON')
             : rateLimit === false ? yellow('⚠️  rate limiting OFF')
             : dim('connected')
  console.log(`\n\n  ${green('✓')} ${bold(baseUrl)}  ${dim('|')}  ${mode}\n`)

  // Run the setup wizard before the live dashboard
  await runWizard()
  rl.close()
}

// ── Poll + render loop ────────────────────────────────────────────────────────
async function startDashboard() {
  const renderer = new DashboardRenderer()
  let   paused   = false
  let   lastSnap = null
  let   fetchErr = 0

  async function poll() {
    try {
      const res  = await fetch(`${baseUrl}/__stats`, { signal: AbortSignal.timeout(500) })
      const snap = await res.json()
      lastSnap   = snap
      fetchErr   = 0
    } catch {
      fetchErr++
    }
  }

  // Keyboard input
  if (process.stdin.isTTY) process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (key) => {
    if (key === 'q' || key === '\u0003') cleanup()
    else if (key === 'p') { paused = !paused; renderer.paused = paused }
  })

  // Poll every 100ms (network overhead makes 10ms polling too noisy)
  const pollInterval   = setInterval(poll, 100)

  // Render every 100ms from last snapshot
  const renderInterval = setInterval(() => {
    if (paused || !lastSnap) return

    const snap = {
      uptime:    lastSnap.uptime    ?? 0,
      total:     lastSnap.total     ?? 0,
      allowed:   lastSnap.allowed   ?? 0,
      blocked:   lastSnap.blocked   ?? 0,
      sparkline: lastSnap.sparkline ?? [],
      topIPs:    lastSnap.topIPs    ?? [],
      feed:      lastSnap.feed      ?? [],
    }

    renderer.render(snap)

    const modeTag = lastSnap.rateLimit === true
      ? green('Rate limiting ON')
      : yellow('⚠ Rate limiting OFF  (run start:safe to enable)')

    if (fetchErr > 5) {
      process.stdout.write(`\n  ${red('⚠ Connection lost — retrying...')}  ${dim('(q to quit)')}\n`)
    } else {
      process.stdout.write(`\n  Mode: ${modeTag}  ${dim('|')}  ${dim('[q] quit  [p] pause/resume  [r] reset')}\n`)
    }
  }, 100)

  function cleanup() {
    clearInterval(pollInterval)
    clearInterval(renderInterval)
    renderer.cleanup()
    process.stdout.write(SHOW + '\n')
    process.exit(0)
  }

  process.on('SIGINT',  cleanup)
  process.on('SIGTERM', cleanup)

  // Initial poll
  await poll()
}

// ── Entry ─────────────────────────────────────────────────────────────────────
await setup()
await startDashboard()
