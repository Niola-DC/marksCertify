// ============================================================
// MARKSCERTIFY — Partner API: webhook settings
// File: /app/api/v1/webhook/route.js
//
// GET → { url, secretSet }
// PUT { url?: string | null, rotateSecret?: boolean }
//     → { url, secretSet, secret? }
// The signing secret is created with the first URL (or on rotation)
// and returned only in that response. See lib/webhooks.js for the
// event list and how to check MarksCertify-Signature.
// ============================================================

import { resolvePartner } from '../../../lib/partnerAuth'
import { errorResponse, readJson } from '../../../lib/http'
import { getWebhook, setWebhook } from '../../../lib/services/partnerAccount'

export async function GET(request) {
  const partner = await resolvePartner(request)
  if (partner instanceof Response) return partner
  try {
    return Response.json(await getWebhook(partner))
  } catch (err) {
    return errorResponse(err, 'Failed to load webhook settings.', 'v1-webhook')
  }
}

export async function PUT(request) {
  const partner = await resolvePartner(request)
  if (partner instanceof Response) return partner
  try {
    const { url, rotateSecret } = await readJson(request)
    return Response.json(await setWebhook(partner, { url, rotateSecret: rotateSecret === true }))
  } catch (err) {
    return errorResponse(err, 'Failed to save webhook settings.', 'v1-webhook')
  }
}
