/**
 * server-with-limit.js — same users API WITH ratelimit-engine@1.1.2.
 * Run: npm run start:safe
 */

import http            from 'http'
import { URL }         from 'url'
import { readFileSync } from 'fs'
import { networkInterfaces } from 'os'

import {
  createLimiter,
  MemoryStore,
  FixedWindow,
  SlidingWindow,
  TokenBucket,
  byIP,
} from 'ratelimit-engine'

const PORT  = 3000
const USERS = JSON.parse(readFileSync(new URL('./users.json', import.meta.url)))

// ── Limiters ─────────────────────────────────────────────────────────────────

const listLimiter = createLimiter({
  algorithm: new FixedWindow({ limit: 10, windowMs: 30_000 }),
  store:     new MemoryStore(),
  keyBy:     byIP,
  failOpen:  false,
})

const detailLimiter = createLimiter({
  algorithm: new TokenBucket({ capacity: 20, refillRate: 2 }),
  store:     new MemoryStore(),
  keyBy:     byIP,
  failOpen:  false,
})

const searchLimiter = createLimiter({
  algorithm: new SlidingWindow({ limit: 5, windowMs: 10_000 }),
  store:     new MemoryStore(),
  keyBy:     byIP,
  failOpen:  false,
})

// ── Stats collector (for /__stats dashboard endpoint) ─────────────────────────

const FEED_SIZE = 12
const HISTORY   = 800

const stats = {
  startedAt: Date.now(),
  buckets:   [],
  current:   { ts: Date.now(), allowed: 0, blocked: 0 },
  ipMap:     new Map(),
  feed:      [],
}

function recordEvent(ip, path, method, allowed) {
  if (allowed) stats.current.allowed++
  else         stats.current.blocked++

  const entry = stats.ipMap.get(ip) ?? { allowed: 0, blocked: 0 }
  if (allowed) entry.allowed++
  else         entry.blocked++
  stats.ipMap.set(ip, entry)

  stats.feed.unshift({ allowed, ip, path, method, ts: Date.now() })
  if (stats.feed.length > FEED_SIZE) stats.feed.pop()
}

setInterval(() => {
  stats.buckets.push(stats.current)
  if (stats.buckets.length > HISTORY) stats.buckets.shift()
  stats.current = { ts: Date.now(), allowed: 0, blocked: 0 }
}, 10)

function getSnapshot() {
  const buckets = [...stats.buckets, stats.current]
  const last    = buckets.slice(-800)
  const allowed = last.reduce((s, b) => s + b.allowed, 0)
  const blocked = last.reduce((s, b) => s + b.blocked, 0)
  const topIPs  = [...stats.ipMap.entries()]
    .map(([ip, v]) => ({ ip, ...v }))
    .sort((a, b) => (b.allowed + b.blocked) - (a.allowed + a.blocked))
    .slice(0, 8)
  return {
    uptime:    Date.now() - stats.startedAt,
    total:     allowed + blocked,
    allowed,
    blocked,
    sparkline: buckets.map(b => b.allowed + b.blocked),
    topIPs,
    feed:      stats.feed.map(e => ({
      allowed:  e.allowed,
      ts:       e.ts,
      context:  { ip: e.ip, path: e.path, method: e.method },
    })),
    rateLimit: true,
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body, null, 2))
}

async function applyLimit(limiter, req, res, path, method) {
  const ip     = req.socket.remoteAddress ?? '127.0.0.1'
  const result = await limiter.check({ ip })
  res.setHeader('X-RateLimit-Limit',     result.limit)
  res.setHeader('X-RateLimit-Remaining', result.remaining)
  res.setHeader('X-RateLimit-Reset',     result.resetAt.toISOString())
  if (!result.allowed) {
    if (result.retryAfter) res.setHeader('Retry-After', result.retryAfter)
    recordEvent(ip, path, method, false)
    send(res, 429, {
      error:      'Too Many Requests',
      retryAfter: result.retryAfter,
      resetAt:    result.resetAt,
      limit:      result.limit,
      remaining:  0,
    })
    return false
  }
  recordEvent(ip, path, method, true)
  return true
}

// ── Server ────────────────────────────────────────────────────────────────────

let reqCount = 0

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost`)
  if (req.method !== 'GET') return send(res, 405, { error: 'Method Not Allowed' })

  // Dashboard stats endpoint
  if (url.pathname === '/__stats') {
    res.writeHead(200, {
      'Content-Type':                'application/json',
      'Access-Control-Allow-Origin': '*',
    })
    return res.end(JSON.stringify(getSnapshot()))
  }

  reqCount++

  if (url.pathname === '/users/search') {
    if (!await applyLimit(searchLimiter, req, res, '/users/search', 'GET')) {
      console.log(`[${reqCount}] BLOCKED  GET /users/search`)
      return
    }
    console.log(`[${reqCount}] ALLOWED  GET /users/search`)
    const q       = (url.searchParams.get('q') ?? '').toLowerCase()
    const results = q ? USERS.filter(u =>
      `${u.firstName} ${u.lastName}`.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q)) : []
    return send(res, 200, { query: q, total: results.length, users: results })
  }

  if (url.pathname.startsWith('/users/')) {
    if (!await applyLimit(detailLimiter, req, res, url.pathname, 'GET')) {
      console.log(`[${reqCount}] BLOCKED  GET ${url.pathname}`)
      return
    }
    console.log(`[${reqCount}] ALLOWED  GET ${url.pathname}`)
    const id   = url.pathname.split('/')[2]
    const user = USERS.find(u => u.id === id)
    if (!user) return send(res, 404, { error: `User '${id}' not found` })
    return send(res, 200, user)
  }

  if (url.pathname === '/users') {
    if (!await applyLimit(listLimiter, req, res, '/users', 'GET')) {
      console.log(`[${reqCount}] BLOCKED  GET /users`)
      return
    }
    console.log(`[${reqCount}] ALLOWED  GET /users`)
    const page  = Math.max(1, parseInt(url.searchParams.get('page')  ?? '1', 10))
    const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') ?? '20', 10)))
    const start = (page - 1) * limit
    return send(res, 200, { total: USERS.length, page, limit, users: USERS.slice(start, start + limit) })
  }

  if (url.pathname === '/health') {
    return send(res, 200, { status: 'ok', rateLimit: true, totalRequests: reqCount })
  }

  send(res, 404, { error: 'Not Found' })
})

server.listen(PORT, () => {
  const nets = networkInterfaces()
  const ip   = Object.values(nets).flat()
    .find(n => n.family === 'IPv4' && !n.internal && n.address.startsWith('10.'))?.address
    ?? Object.values(nets).flat().find(n => n.family === 'IPv4' && !n.internal)?.address
    ?? 'unknown'

  console.log('\n╔══════════════════════════════════════════╗')
  console.log('║   ✅  ratelimit-engine@1.1.2 — SAFE MODE  ║')
  console.log('╚══════════════════════════════════════════╝')
  console.log(`\n  Local:   http://localhost:${PORT}`)
  console.log(`  Network: http://${ip}:${PORT}`)
  console.log('\n  GET /users        — FixedWindow   10 req / 30s')
  console.log('  GET /users/:id    — TokenBucket   20 cap / 2rps')
  console.log('  GET /users/search — SlidingWindow 5 req  / 10s\n')
})
