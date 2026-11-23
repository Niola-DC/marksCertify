// ============================================================
// MARKSCERTIFY — Revoke Certificate API
// File: /app/api/certificates/[certId]/revoke/route.js
// ============================================================

import { resolveActor } from '../../../../lib/apiAuth'
import { errorResponse, readJson } from '../../../../lib/http'
import { revokeCertificate } from '../../../../lib/services/certificates'

export async function POST(request, { params }) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor

  const { certId } = await params

  try {
    const { reason } = await readJson(request)
    return Response.json(await revokeCertificate(actor, { certId, reason }))
  } catch (err) {
    return errorResponse(err, 'Failed to revoke certificate.', 'revoke')
  }
}
