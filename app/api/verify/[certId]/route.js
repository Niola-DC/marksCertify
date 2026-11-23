// ============================================================
// MARKSCERTIFY — Certificate Verification API
// File: /app/api/verify/[certId]/route.js
//
// Public endpoint — no login required.
// Called by the verify page at /verify/[certId]
// Also called when anyone scans the QR code on a certificate.
// Lookup and status rules live in services/certificates.js
// verifyCertificate; this route adds rate limiting and HTTP codes.
// ============================================================

import { rateLimit, getClientKey } from '../../../lib/rateLimit'
import { errorResponse } from '../../../lib/http'
import { verifyCertificate } from '../../../lib/services/certificates'

const HTTP_STATUS = { NOT_FOUND: 404, ERROR: 503 }

export async function GET(request, { params }) {
  const clientKey = getClientKey(request)
  const { allowed, resetAt } = rateLimit({ key: `verify:${clientKey}`, limit: 60, windowMs: 60_000 })
  if (!allowed) {
    return Response.json(
      { valid: false, status: 'RATE_LIMITED', message: 'Too many requests. Please try again shortly.' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil((resetAt - Date.now()) / 1000)) } }
    )
  }

  const { certId } = await params   // Next.js 15+: params is a Promise, must be awaited

  try {
    const result = await verifyCertificate(certId)
    return Response.json(result, { status: HTTP_STATUS[result.status] || 200 })
  } catch (err) {
    return errorResponse(err, 'Verification failed.', 'verify')
  }
}
