// ============================================================
// MARKSCERTIFY — Webhook retry runner
// File: /app/api/internal/webhooks/dispatch/route.js
//
// GET with Authorization: Bearer $CRON_SECRET. Run every minute (Vercel
// Cron sends this header automatically when CRON_SECRET is set; or use
// Supabase pg_cron / any scheduler). Delivers due webhook events and
// schedules retries; most events are already sent right after the API
// call that caused them, so this mainly handles retries.
// ============================================================

import { timingSafeEqual } from 'node:crypto'
import { dispatchDueWebhooks } from '../../../../lib/webhooks'

function authorised(request) {
  const secret = process.env.CRON_SECRET
  const given = request.headers.get('Authorization') || ''
  if (!secret) return false
  const a = Buffer.from(given), b = Buffer.from(`Bearer ${secret}`)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function GET(request) {
  if (!process.env.CRON_SECRET) {
    return Response.json({ error: 'CRON_SECRET is not set.' }, { status: 503 })
  }
  if (!authorised(request)) return Response.json({ error: 'Unauthorised' }, { status: 401 })

  const totals = { claimed: 0, delivered: 0, retrying: 0, failed: 0 }
  // Up to 4 rounds of 25 so a backlog drains without one huge request.
  for (let i = 0; i < 4; i++) {
    const r = await dispatchDueWebhooks({ limit: 25 })
    for (const k of Object.keys(totals)) totals[k] += r[k]
    if (r.claimed < 25) break
  }
  return Response.json(totals)
}
