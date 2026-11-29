/**
 * server-no-limit.js — same users API with NO rate limiting.
 * Run: npm run start:unsafe
 */

import http            from 'http'
import { URL }         from 'url'
import { readFileSync } from 'fs'
import { networkInterfaces } from 'os'

const PORT  = 3000
const USERS = JSON.parse(readFileSync(new URL('./users.json', import.meta.url)))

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

function recordEvent(ip, path, method) {
  stats.current.allowed++
  const entry = stats.ipMap.get(ip) ?? { allowed: 0, blocked: 0 }
  entry.allowed++
  stats.ipMap.set(ip, entry)
  stats.feed.unshift({ allowed: true, ip, path, method, ts: Date.now() })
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
  const topIPs  = [...stats.ipMap.entries()]
    .map(([ip, v]) => ({ ip, ...v }))
    .sort((a, b) => (b.allowed + b.blocked) - (a.allowed + a.blocked))
    .slice(0, 8)
  return {
    uptime:    Date.now() - stats.startedAt,
    total:     allowed,
    allowed,
    blocked:   0,
    sparkline: buckets.map(b => b.allowed + b.blocked),
    topIPs,
    feed:      stats.feed.map(e => ({
      allowed:  true,
      ts:       e.ts,
      context:  { ip: e.ip, path: e.path, method: e.method },
    })),
    rateLimit: false,
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body, null, 2))
}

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
  const ip = req.socket.remoteAddress ?? '127.0.0.1'
  recordEvent(ip, url.pathname, req.method)
  console.log(`[${reqCount}] ${req.method} ${url.pathname}`)

  if (url.pathname === '/users/search') {
    const q       = (url.searchParams.get('q') ?? '').toLowerCase()
    const results = q ? USERS.filter(u =>
      `${u.firstName} ${u.lastName}`.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q)) : []
    return send(res, 200, { query: q, total: results.length, users: results })
  }

  if (url.pathname.startsWith('/users/')) {
    const id   = url.pathname.split('/')[2]
    const user = USERS.find(u => u.id === id)
    if (!user) return send(res, 404, { error: `User '${id}' not found` })
    return send(res, 200, user)
  }

  if (url.pathname === '/users') {
    const page  = Math.max(1, parseInt(url.searchParams.get('page')  ?? '1', 10))
    const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') ?? '20', 10)))
    const start = (page - 1) * limit
    return send(res, 200, { total: USERS.length, page, limit, users: USERS.slice(start, start + limit) })
  }

  if (url.pathname === '/health') {
    return send(res, 200, { status: 'ok', rateLimit: false, totalRequests: reqCount })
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
  console.log('║   ⚠️  NO RATE LIMITING — UNSAFE MODE      ║')
  console.log('╚══════════════════════════════════════════╝')
  console.log(`\n  Local:   http://localhost:${PORT}`)
  console.log(`  Network: http://${ip}:${PORT}`)
  console.log('\n  GET /users          — unprotected')
  console.log('  GET /users/:id      — unprotected')
  console.log('  GET /users/search   — unprotected\n')
})
