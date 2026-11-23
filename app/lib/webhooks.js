// ============================================================
// MARKSCERTIFY — Partner webhooks
// File: /app/lib/webhooks.js
//
// Events go into the webhook_events outbox first (enqueueEvent), then
// are POSTed to the partner's webhook URL (dispatchDueWebhooks). A
// failed delivery is retried with backoff for about 24 hours, so a
// partner outage loses nothing.
//
// Who runs the dispatcher:
//   - /api/v1 routes schedule it with after(), right after responding
//   - /api/internal/webhooks/dispatch (cron) retries anything left
//
// Each request carries
//   MarksCertify-Event-Id:    stable across retries — dedupe on it
//   MarksCertify-Event-Type:  e.g. certificate.issued
//   MarksCertify-Signature:   t=<unix seconds>,v1=<hex HMAC-SHA256 of
//                             "<t>.<raw body>" with the webhook secret>
//
// Events: certificate.issued, certificate.revoked,
// certificate.delivered, certificate.delivery_failed, member.requested
// ============================================================

import { createHmac, randomBytes } from 'node:crypto'
import { supabaseAdmin } from './supabaseAdmin'

export const WEBHOOK_SECRET_PREFIX = 'whsec_'
export const newWebhookSecret = () => WEBHOOK_SECRET_PREFIX + randomBytes(24).toString('base64url')

// Delay before attempt n+1 after n failures; gives up after ~24h.
const BACKOFF_SECONDS = [60, 5 * 60, 15 * 60, 60 * 60, 3 * 3600, 6 * 3600, 12 * 3600]
const GIVE_UP_AFTER_MS = 24 * 3600 * 1000
const TIMEOUT_MS = 10_000

export function signPayload(secret, timestamp, body) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
}

// Only https in production, so a partner can't point us at internal
// services over plain http.
export function validateWebhookUrl(raw) {
  let url
  try { url = new URL(String(raw)) } catch { return 'url must be a valid absolute URL.' }
  const devHttp = process.env.NODE_ENV !== 'production' && url.protocol === 'http:'
  if (url.protocol !== 'https:' && !devHttp) return 'url must use https.'
  if (url.username || url.password) return 'url must not contain credentials.'
  return null
}

// Records an event for the school's partner. Never throws: the action
// that caused it already happened and must not fail because of this.
export async function enqueueEvent(institutionId, type, data) {
  try {
    const { data: inst, error } = await supabaseAdmin
      .from('institutions')
      .select('partner_id, partner_school_ref, partners ( webhook_url )')
      .eq('id', institutionId)
      .maybeSingle()
    if (error || !inst?.partner_id || !inst.partners?.webhook_url) return null

    const { data: row, error: insertError } = await supabaseAdmin
      .from('webhook_events')
      .insert({
        partner_id: inst.partner_id,
        institution_id: institutionId,
        type,
        payload: { schoolId: inst.partner_school_ref, data },
      })
      .select('id')
      .single()
    if (insertError) throw insertError
    return row.id
  } catch (err) {
    console.error(`[webhooks] could not queue ${type}:`, err?.message || err)
    return null
  }
}

async function deliver(event, partner) {
  const body = JSON.stringify({ id: event.id, type: event.type, createdAt: event.created_at, ...event.payload })
  const t = Math.floor(Date.now() / 1000)
  try {
    const res = await fetch(partner.webhook_url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'MarksCertify-Webhooks/1',
        'MarksCertify-Event-Id': event.id,
        'MarksCertify-Event-Type': event.type,
        'MarksCertify-Signature': `t=${t},v1=${signPayload(partner.webhook_secret, t, body)}`,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    return { ok: res.status >= 200 && res.status < 300, status: res.status, error: res.ok ? null : `HTTP ${res.status}` }
  } catch (err) {
    return { ok: false, status: null, error: err?.name === 'TimeoutError' ? 'timeout' : String(err?.message || err) }
  }
}

// Sends up to `limit` due events. Returns counts for logging/tests.
export async function dispatchDueWebhooks({ limit = 25 } = {}) {
  const { data: events, error } = await supabaseAdmin.rpc('claim_webhook_events', { p_limit: limit })
  if (error) {
    console.error('[webhooks] claim failed:', error.message)
    return { claimed: 0, delivered: 0, retrying: 0, failed: 0 }
  }

  const partners = new Map()
  const counts = { claimed: events.length, delivered: 0, retrying: 0, failed: 0 }

  for (const event of events) {
    if (!partners.has(event.partner_id)) {
      const { data } = await supabaseAdmin.from('partners').select('webhook_url, webhook_secret').eq('id', event.partner_id).single()
      partners.set(event.partner_id, data)
    }
    const partner = partners.get(event.partner_id)
    const attempts = event.attempts + 1

    const result = partner?.webhook_url && partner.webhook_secret
      ? await deliver(event, partner)
      : { ok: false, status: null, error: 'no webhook URL configured' }

    let update
    if (result.ok) {
      update = { status: 'delivered', delivered_at: new Date().toISOString() }
      counts.delivered++
    } else {
      const delay = BACKOFF_SECONDS[Math.min(attempts - 1, BACKOFF_SECONDS.length - 1)]
      const next = new Date(Date.now() + delay * 1000)
      const expired = next - new Date(event.created_at) > GIVE_UP_AFTER_MS
      update = expired ? { status: 'failed' } : { next_attempt_at: next.toISOString() }
      counts[expired ? 'failed' : 'retrying']++
    }

    await supabaseAdmin
      .from('webhook_events')
      .update({ ...update, attempts, locked_until: null, last_status: result.status, last_error: result.error })
      .eq('id', event.id)
  }
  return counts
}
