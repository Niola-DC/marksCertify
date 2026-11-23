// ============================================================
// MARKSCERTIFY — HTTP adapter helpers for API routes
// File: /app/lib/http.js
// ============================================================

import { after } from 'next/server'
import { ServiceError } from './services/errors'
import { dispatchDueWebhooks } from './webhooks'

// Sends any queued partner webhooks once this response has gone out,
// so AbSTopiq hears about an event within seconds rather than at the
// next cron run. Call from /api/v1 routes that can create events.
export function scheduleWebhookDispatch() {
  after(() => dispatchDueWebhooks().catch((err) => console.error('[webhooks] dispatch failed:', err)))
}

// Turns anything a service threw into a JSON Response. ServiceErrors
// carry their own status and body; anything else is unexpected and
// becomes a 500 with `fallbackMessage` (the raw message goes in
// `detail`, matching what the routes returned before the refactor).
export function errorResponse(err, fallbackMessage = 'Something went wrong.', logTag = 'api') {
  if (err instanceof ServiceError) {
    return Response.json({ error: err.message, ...err.extra }, { status: err.status })
  }
  console.error(`[${logTag}] Error:`, err)
  return Response.json({ error: fallbackMessage, detail: err?.message }, { status: 500 })
}

// Parses a JSON body, treating a missing or malformed body as `{}` so
// the service's own validation reports what's missing.
export async function readJson(request) {
  return request.json().catch(() => ({}))
}
