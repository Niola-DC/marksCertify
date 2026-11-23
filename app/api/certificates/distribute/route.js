// ============================================================
// MARKSCERTIFY — Certificate Distribution API
// File: /app/api/certificates/distribute/route.js
//
// Takes a cert ID and sends it to the earner by email (Resend) and
// WhatsApp. Logic lives in services/certificates.js sendCertificate,
// which wraps lib/distributeCertificate.js.
// ============================================================

import { resolveActor } from '../../../lib/apiAuth'
import { errorResponse, readJson } from '../../../lib/http'
import { sendCertificate } from '../../../lib/services/certificates'

// ── POST /api/certificates/distribute ────────────────────────
export async function POST(request) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor

  try {
    const { certId } = await readJson(request)
    return Response.json(await sendCertificate(actor, { certId }))
  } catch (err) {
    return errorResponse(err, 'Distribution failed.', 'distribute')
  }
}
