// ============================================================
// MARKSCERTIFY — Partner API: one certificate
// File: /app/api/v1/certificates/[certId]/route.js
//
// GET → { certificate } incl. delivery state and revocation reason.
// Another school's certificate is a 404.
// ============================================================

import { resolveActor } from '../../../../lib/apiAuth'
import { errorResponse, scheduleWebhookDispatch } from '../../../../lib/http'
import { getCertificate } from '../../../../lib/services/certificates'

export async function GET(request, { params }) {
  const actor = await resolveActor(request, { school: true })
  if (actor instanceof Response) return actor
  scheduleWebhookDispatch()
  const { certId } = await params

  try {
    return Response.json(await getCertificate(actor, certId))
  } catch (err) {
    return errorResponse(err, 'Failed to load certificate.', 'v1-cert')
  }
}
