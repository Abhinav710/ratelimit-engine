/**
 * attack.js — fires 50 concurrent requests at GET /users
 * and prints a clear allowed vs blocked breakdown.
 *
 * Run against unsafe server:  npm run attack
 * (switch server first, then run again to see the difference)
 */

const BASE    = 'http://localhost:3000'
const TOTAL   = 50
const ENDPOINT = '/users'

async function fire(i) {
  const start = Date.now()
  try {
    const res  = await fetch(`${BASE}${ENDPOINT}`)
    const ms   = Date.now() - start
    const rl   = res.headers.get('x-ratelimit-remaining')
    const tag  = res.status === 200  ? '✅ ALLOWED' :
                 res.status === 429  ? '🚫 BLOCKED' : `⚠️  ${res.status}`
    const info = rl !== null ? `  remaining: ${rl}` : ''
    console.log(`  [${String(i).padStart(2)}] ${tag}  [${res.status}]  ${ms}ms${info}`)
    return res.status
  } catch {
    console.log(`  [${String(i).padStart(2)}] ❌ ERROR — server not reachable`)
    return 0
  }
}

async function main() {
  console.log('\n╔══════════════════════════════════════════════════╗')
  console.log(`║  Attack: ${TOTAL} concurrent requests → GET /users  ║`)
  console.log('╚══════════════════════════════════════════════════╝\n')

  const statuses = await Promise.all(
    Array.from({ length: TOTAL }, (_, i) => fire(i + 1))
  )

  const allowed = statuses.filter(s => s === 200).length
  const blocked = statuses.filter(s => s === 429).length
  const errors  = statuses.filter(s => s === 0).length

  console.log('\n──────────────────────────────────────────────────')
  console.log(`  Total sent : ${TOTAL}`)
  console.log(`  ✅ Allowed : ${allowed}`)
  console.log(`  🚫 Blocked : ${blocked}`)
  if (errors) console.log(`  ❌ Errors  : ${errors}`)
  console.log('──────────────────────────────────────────────────')

  if (blocked === 0) {
    console.log('\n  ⚠️  All requests went through — NO rate limiting active.')
    console.log('  Run: npm run start:safe  then  npm run attack\n')
  } else {
    console.log(`\n  ✅ ratelimit-engine blocked ${blocked}/${TOTAL} excess requests.`)
    console.log(`  Only ${allowed} requests were served as configured.\n`)
  }
}

main()
