// ============================================================
// MARKSCERTIFY — Partner API: certificates
// File: /app/api/v1/certificates/route.js
//
// School credential + X-Partner-User-Id of an approved member.
//
// POST  Idempotency-Key: <8–200 chars, unique per request you mean>
//       { earnerName, courseTitle, signatoryName, signatoryTitle,
//         earnerEmail?, earnerPhone?, issueDate?, expiryDate? }
//       → 201 { certificate }            issued now (billed once)
//       → 200 { certificate, replayed }  same key seen before
//       Issuing doesn't send it; call /send for email/WhatsApp.
// GET   ?q&status=active|revoked&dateFrom&dateTo&page&pageSize
//       → { certificates, total, page, pageSize }
// ============================================================

import { resolveActor } from '../../../lib/apiAuth'
import { errorResponse, readJson, scheduleWebhookDispatch } from '../../../lib/http'
import { issueCertificate, listCertificates } from '../../../lib/services/certificates'

const ISSUE_FIELDS = ['earnerName', 'earnerEmail', 'earnerPhone', 'courseTitle', 'issueDate', 'expiryDate', 'signatoryName', 'signatoryTitle']

export async function POST(request) {
  const actor = await resolveActor(request, { school: true })
  if (actor instanceof Response) return actor

  const idempotencyKey = request.headers.get('Idempotency-Key')?.trim()
  if (!idempotencyKey) {
    return Response.json({ error: 'Idempotency-Key header is required.', code: 'IDEMPOTENCY_KEY_REQUIRED' }, { status: 400 })
  }

  try {
    const body = await readJson(request)
    const input = Object.fromEntries(ISSUE_FIELDS.map((k) => [k, typeof body[k] === 'string' ? body[k] : undefined]))
    const { replayed, ...certificate } = await issueCertificate(actor, { ...input, idempotencyKey })
    scheduleWebhookDispatch()
    return Response.json(replayed ? { certificate, replayed: true } : { certificate }, { status: replayed ? 200 : 201 })
  } catch (err) {
    return errorResponse(err, 'Certificate generation failed.', 'v1-issue')
  }
}

export async function GET(request) {
  const actor = await resolveActor(request, { school: true })
  if (actor instanceof Response) return actor
  scheduleWebhookDispatch()

  try {
    const params = Object.fromEntries(new URL(request.url).searchParams)
    return Response.json(await listCertificates(actor, params))
  } catch (err) {
    return errorResponse(err, 'Failed to list certificates.', 'v1-list')
  }
}
