/**
 * users-api — example showing ratelimit-engine on a real data endpoint.
 *
 * Open any endpoint in a browser — renders as a readable HTML page.
 * API clients (curl, Postman) receive JSON when Accept: application/json.
 *
 * Endpoints:
 *   GET /users              — paginated list of all users
 *   GET /users/:id          — single user by id
 *   GET /users/search?q=    — search by name, email, department, country
 *
 * Rate limits:
 *   GET /users        — FixedWindow   10 req / 30s  per IP
 *   GET /users/:id    — TokenBucket   20 cap / 2/s  per IP
 *   GET /users/search — SlidingWindow 5 req  / 10s  per IP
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

// ── Limiters ────────────────────────────────────────────────────────────────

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

// ── HTML helpers ─────────────────────────────────────────────────────────────

const CSS = `
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f5f7fa;color:#1a1a2e;padding:32px}
  h1{font-size:1.6rem;margin-bottom:4px;color:#1a1a2e}
  .sub{color:#666;font-size:.9rem;margin-bottom:24px}
  .badge{display:inline-block;padding:2px 10px;border-radius:12px;font-size:.75rem;font-weight:600;text-transform:uppercase}
  .admin{background:#fde8e8;color:#c0392b}
  .moderator{background:#fef9e7;color:#d68910}
  .user{background:#e8f8f5;color:#1e8449}
  .active{background:#eafaf1;color:#1e8449}
  .inactive{background:#fdf2f8;color:#884ea0}
  table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.07)}
  th{background:#1a1a2e;color:#fff;padding:12px 16px;text-align:left;font-size:.8rem;text-transform:uppercase;letter-spacing:.05em}
  td{padding:11px 16px;border-bottom:1px solid #f0f0f0;font-size:.9rem}
  tr:last-child td{border-bottom:none}
  tr:hover td{background:#f9f9ff}
  a{color:#4a6cf7;text-decoration:none}
  a:hover{text-decoration:underline}
  .card{background:#fff;border-radius:10px;box-shadow:0 2px 8px rgba(0,0,0,.07);padding:28px;max-width:520px}
  .card h2{font-size:1.4rem;margin-bottom:16px}
  .field{display:flex;padding:9px 0;border-bottom:1px solid #f0f0f0;font-size:.92rem}
  .field:last-child{border-bottom:none}
  .label{color:#888;width:130px;flex-shrink:0}
  .value{color:#1a1a2e;font-weight:500}
  .pager{margin-top:20px;display:flex;gap:8px;align-items:center;font-size:.9rem}
  .pager a{padding:6px 14px;background:#fff;border:1px solid #ddd;border-radius:6px}
  .pager a:hover{background:#4a6cf7;color:#fff;border-color:#4a6cf7}
  .pager .cur{padding:6px 14px;background:#4a6cf7;color:#fff;border-radius:6px}
  .rl{background:#fff;border-radius:8px;padding:12px 18px;margin-bottom:20px;font-size:.82rem;color:#555;border-left:3px solid #4a6cf7;box-shadow:0 1px 4px rgba(0,0,0,.05)}
  .rl strong{color:#1a1a2e}
  .err{background:#fff0f0;border-left:3px solid #e74c3c;border-radius:8px;padding:20px 24px;max-width:460px}
  .err h2{color:#e74c3c;margin-bottom:8px}
  form{margin-bottom:20px;display:flex;gap:8px}
  input{padding:8px 14px;border:1px solid #ddd;border-radius:6px;font-size:.9rem;width:280px}
  button{padding:8px 18px;background:#4a6cf7;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:.9rem}
  button:hover{background:#3a5ce7}
`

function page(title, body) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} — users-api</title>
<style>${CSS}</style></head>
<body>${body}</body></html>`
}

function roleBadge(role) {
  return `<span class="badge ${role}">${role}</span>`
}

function activeBadge(active) {
  return active
    ? `<span class="badge active">active</span>`
    : `<span class="badge inactive">inactive</span>`
}

function rlInfo(label, limit, remaining, reset) {
  return `<div class="rl">
    <strong>Rate limit:</strong> ${label} &nbsp;|&nbsp;
    <strong>Limit:</strong> ${limit} &nbsp;|&nbsp;
    <strong>Remaining:</strong> ${remaining} &nbsp;|&nbsp;
    <strong>Resets:</strong> ${new Date(reset).toLocaleTimeString()}
  </div>`
}

// ── Response helpers ──────────────────────────────────────────────────────────

function wantsJSON(req) {
  const accept = req.headers['accept'] ?? ''
  return !accept.includes('text/html')
}

function sendJSON(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body, null, 2))
}

function sendHTML(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(html)
}

function respond(req, res, status, jsonBody, htmlBody) {
  wantsJSON(req) ? sendJSON(res, status, jsonBody) : sendHTML(res, status, htmlBody)
}

// ── Rate limit helper ─────────────────────────────────────────────────────────

async function applyLimit(limiter, req, res) {
  const ip     = req.socket.remoteAddress ?? '127.0.0.1'
  const result = await limiter.check({ ip })

  res.setHeader('X-RateLimit-Limit',     result.limit)
  res.setHeader('X-RateLimit-Remaining', result.remaining)
  res.setHeader('X-RateLimit-Reset',     result.resetAt.toISOString())

  if (!result.allowed) {
    if (result.retryAfter) res.setHeader('Retry-After', result.retryAfter)
    const jsonBody = { error: 'Too Many Requests', retryAfter: result.retryAfter, resetAt: result.resetAt }
    const htmlBody = page('429 Too Many Requests', `
      <div class="err">
        <h2>429 — Too Many Requests</h2>
        <p>Rate limit exceeded. Please retry after <strong>${result.retryAfter}s</strong>.</p>
        <p style="margin-top:8px;font-size:.85rem;color:#888">Resets at ${result.resetAt.toLocaleTimeString()}</p>
      </div>`)
    respond(req, res, 429, jsonBody, htmlBody)
    return false
  }
  return true
}

// ── Server ────────────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost`)

  if (req.method !== 'GET') {
    return respond(req, res, 405, { error: 'Method Not Allowed' },
      page('405', '<div class="err"><h2>405 — Method Not Allowed</h2></div>'))
  }

  // GET /users/search?q=
  if (url.pathname === '/users/search') {
    if (!await applyLimit(searchLimiter, req, res)) return
    const rl      = { limit: res.getHeader('X-RateLimit-Limit'), remaining: res.getHeader('X-RateLimit-Remaining'), reset: res.getHeader('X-RateLimit-Reset') }
    const q       = (url.searchParams.get('q') ?? '').toLowerCase()
    const results = q
      ? USERS.filter(u =>
          `${u.firstName} ${u.lastName}`.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.department.toLowerCase().includes(q) ||
          u.country.toLowerCase().includes(q))
      : []

    const rows = results.map(u => `
      <tr>
        <td><a href="/users/${u.id}">${u.id}</a></td>
        <td>${u.firstName} ${u.lastName}</td>
        <td>${u.email}</td>
        <td>${u.department}</td>
        <td>${u.country}</td>
        <td>${roleBadge(u.role)}</td>
        <td>${activeBadge(u.isActive)}</td>
      </tr>`).join('')

    const htmlBody = page('Search', `
      <h1>User Search</h1>
      <p class="sub"><a href="/users">← All users</a></p>
      ${rlInfo('SlidingWindow 5 req/10s', rl.limit, rl.remaining, rl.reset)}
      <form method="get" action="/users/search">
        <input name="q" value="${q}" placeholder="Search name, email, department, country…">
        <button type="submit">Search</button>
      </form>
      ${q ? `<p class="sub" style="margin-bottom:16px">Found <strong>${results.length}</strong> result(s) for "<strong>${q}</strong>"</p>` : ''}
      ${results.length ? `
      <table>
        <thead><tr><th>ID</th><th>Name</th><th>Email</th><th>Department</th><th>Country</th><th>Role</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>` : q ? '<p style="color:#888">No results found.</p>' : ''}`)

    return respond(req, res, 200, { query: q, total: results.length, users: results }, htmlBody)
  }

  // GET /users/:id
  if (url.pathname.startsWith('/users/')) {
    if (!await applyLimit(detailLimiter, req, res)) return
    const rl   = { limit: res.getHeader('X-RateLimit-Limit'), remaining: res.getHeader('X-RateLimit-Remaining'), reset: res.getHeader('X-RateLimit-Reset') }
    const id   = url.pathname.split('/')[2]
    const user = USERS.find(u => u.id === id)

    if (!user) {
      return respond(req, res, 404, { error: `User '${id}' not found` },
        page('404', `<div class="err"><h2>404 — User Not Found</h2><p>No user with id <strong>${id}</strong>.</p><p style="margin-top:12px"><a href="/users">← Back to users</a></p></div>`))
    }

    const fields = [
      ['ID',         user.id],
      ['First Name', user.firstName],
      ['Last Name',  user.lastName],
      ['Email',      `<a href="mailto:${user.email}">${user.email}</a>`],
      ['Phone',      user.phone],
      ['Role',       roleBadge(user.role)],
      ['Department', user.department],
      ['Country',    user.country],
      ['Age',        user.age],
      ['Status',     activeBadge(user.isActive)],
      ['Created',    new Date(user.createdAt).toLocaleDateString('en-US', { year:'numeric', month:'long', day:'numeric' })],
    ].map(([l, v]) => `<div class="field"><span class="label">${l}</span><span class="value">${v}</span></div>`).join('')

    const htmlBody = page(`${user.firstName} ${user.lastName}`, `
      <h1>${user.firstName} ${user.lastName}</h1>
      <p class="sub"><a href="/users">← All users</a></p>
      ${rlInfo('TokenBucket 20 cap/2rps', rl.limit, rl.remaining, rl.reset)}
      <div class="card"><h2>User Details</h2>${fields}</div>`)

    return respond(req, res, 200, user, htmlBody)
  }

  // GET /users
  if (url.pathname === '/users') {
    if (!await applyLimit(listLimiter, req, res)) return
    const rl    = { limit: res.getHeader('X-RateLimit-Limit'), remaining: res.getHeader('X-RateLimit-Remaining'), reset: res.getHeader('X-RateLimit-Reset') }
    const page_ = Math.max(1, parseInt(url.searchParams.get('page')  ?? '1', 10))
    const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') ?? '20', 10)))
    const start = (page_ - 1) * limit
    const slice = USERS.slice(start, start + limit)
    const total = USERS.length
    const totalPages = Math.ceil(total / limit)

    const rows = slice.map(u => `
      <tr>
        <td><a href="/users/${u.id}">${u.id}</a></td>
        <td><a href="/users/${u.id}">${u.firstName} ${u.lastName}</a></td>
        <td>${u.email}</td>
        <td>${u.phone}</td>
        <td>${u.department}</td>
        <td>${u.country}</td>
        <td>${u.age}</td>
        <td>${roleBadge(u.role)}</td>
        <td>${activeBadge(u.isActive)}</td>
      </tr>`).join('')

    const prevLink = page_ > 1          ? `<a href="/users?page=${page_ - 1}&limit=${limit}">← Prev</a>` : ''
    const nextLink = page_ < totalPages ? `<a href="/users?page=${page_ + 1}&limit=${limit}">Next →</a>` : ''

    const htmlBody = page('Users', `
      <h1>Users</h1>
      <p class="sub">Showing ${start + 1}–${Math.min(start + limit, total)} of ${total} users &nbsp;|&nbsp; <a href="/users/search">Search</a></p>
      ${rlInfo('FixedWindow 10 req/30s', rl.limit, rl.remaining, rl.reset)}
      <table>
        <thead><tr><th>ID</th><th>Name</th><th>Email</th><th>Phone</th><th>Department</th><th>Country</th><th>Age</th><th>Role</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="pager">
        ${prevLink}
        <span class="cur">Page ${page_} / ${totalPages}</span>
        ${nextLink}
      </div>`)

    return respond(req, res, 200, { total, page: page_, limit, totalPages, users: slice }, htmlBody)
  }

  // GET /health
  if (url.pathname === '/health') {
    return respond(req, res, 200,
      { status: 'ok', users: USERS.length, version: '1.1.2' },
      page('Health', `<div class="card"><h2>Health</h2>
        <div class="field"><span class="label">Status</span><span class="value">ok</span></div>
        <div class="field"><span class="label">Users in DB</span><span class="value">${USERS.length}</span></div>
        <div class="field"><span class="label">Version</span><span class="value">1.1.2</span></div>
        <div class="field"><span class="label">Endpoints</span><span class="value">
          <a href="/users">/users</a> &nbsp;
          <a href="/users/user-001">/users/:id</a> &nbsp;
          <a href="/users/search?q=alice">/users/search</a>
        </span></div>
      </div>`))
  }

  respond(req, res, 404, { error: 'Not Found' },
    page('404', '<div class="err"><h2>404 — Not Found</h2><p><a href="/users">← Go to users</a></p></div>'))
})

server.listen(PORT, () => {
  const nets = networkInterfaces()
  const ip   = Object.values(nets).flat()
    .find(n => n.family === 'IPv4' && !n.internal && n.address.startsWith('10.'))
    ?.address
    ?? Object.values(nets).flat().find(n => n.family === 'IPv4' && !n.internal)?.address
    ?? 'unknown'

  console.log('\nusers-api  (ratelimit-engine@1.1.2)')
  console.log(`\n  Local:   http://localhost:${PORT}`)
  console.log(`  Network: http://${ip}:${PORT}\n`)
  console.log('Open in browser:')
  console.log(`  http://localhost:${PORT}/users`)
  console.log(`  http://localhost:${PORT}/users/user-001`)
  console.log(`  http://localhost:${PORT}/users/search?q=alice\n`)
  console.log('Rate limits:')
  console.log('  /users        FixedWindow   10 req / 30s  per IP')
  console.log('  /users/:id    TokenBucket   20 cap / 2/s  per IP')
  console.log('  /users/search SlidingWindow 5 req  / 10s  per IP\n')
})
