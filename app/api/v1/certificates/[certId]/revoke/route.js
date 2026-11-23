// ============================================================
// MARKSCERTIFY — Partner API: revoke a certificate
// File: /app/api/v1/certificates/[certId]/revoke/route.js
//
// POST { reason? } → { success, certId, status: 'revoked' }
// Not refunded. Sends certificate.revoked.
// ============================================================

import { resolveActor } from '../../../../../lib/apiAuth'
import { errorResponse, readJson, scheduleWebhookDispatch } from '../../../../../lib/http'
import { getCertificate, revokeCertificate } from '../../../../../lib/services/certificates'

export async function POST(request, { params }) {
  const actor = await resolveActor(request, { school: true })
  if (actor instanceof Response) return actor
  const { certId } = await params

  try {
    const { reason } = await readJson(request)
    await getCertificate(actor, certId) // 404, not 403, for another school's ID
    const result = await revokeCertificate(actor, { certId, reason: typeof reason === 'string' ? reason : undefined })
    scheduleWebhookDispatch()
    return Response.json(result)
  } catch (err) {
    return errorResponse(err, 'Failed to revoke certificate.', 'v1-revoke')
  }
}
