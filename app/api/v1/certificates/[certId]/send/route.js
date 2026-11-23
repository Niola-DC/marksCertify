// ============================================================
// MARKSCERTIFY — Partner API: deliver a certificate
// File: /app/api/v1/certificates/[certId]/send/route.js
//
// POST → { success, results: { email, whatsapp } }
// Emails the earner (free) and sends WhatsApp when a phone number is
// on file (billed per message). Sends certificate.delivered or
// certificate.delivery_failed per channel attempted.
// ============================================================

import { resolveActor } from '../../../../../lib/apiAuth'
import { errorResponse, scheduleWebhookDispatch } from '../../../../../lib/http'
import { getCertificate, sendCertificate } from '../../../../../lib/services/certificates'

export async function POST(request, { params }) {
  const actor = await resolveActor(request, { school: true })
  if (actor instanceof Response) return actor
  const { certId } = await params

  try {
    await getCertificate(actor, certId) // 404, not 403, for another school's ID
    const result = await sendCertificate(actor, { certId })
    scheduleWebhookDispatch()
    return Response.json(result)
  } catch (err) {
    return errorResponse(err, 'Failed to send certificate.', 'v1-send')
  }
}
