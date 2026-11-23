// ============================================================
// MARKSCERTIFY — Certificate Generation API Route
// File: /app/api/certificates/generate/route.js
//
// HTTP adapter over services/certificates.js issueCertificate:
// validation, plan allowance, render/store/save and the monthly
// counter all live there.
// ============================================================

import { resolveActor } from '../../../lib/apiAuth'
import { errorResponse, readJson } from '../../../lib/http'
import { issueCertificate } from '../../../lib/services/certificates'

// ── POST /api/certificates/generate ──────────────────────────
export async function POST(request) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor

  try {
    const certificate = await issueCertificate(actor, await readJson(request))
    return Response.json({ success: true, certificate }, { status: 201 })
  } catch (err) {
    return errorResponse(err, 'Certificate generation failed. Please try again.', 'generate-cert')
  }
}
