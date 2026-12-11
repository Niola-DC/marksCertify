// ============================================================
// MARKSCERTIFY — Batch Certificate Generation API
// File: /app/api/certificates/batch/route.js
//
// Processes one chunk of a CSV upload (the client splits a large
// batch into chunks and calls this repeatedly so it can show real
// progress and keep each request comfortably short). Logic lives in
// services/certificates.js issueCertificateBatch.
// ============================================================

import { resolveActor } from '../../../lib/apiAuth'
import { errorResponse, readJson } from '../../../lib/http'
import { issueCertificateBatch } from '../../../lib/services/certificates'

export async function POST(request) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor

  try {
    const body = await readJson(request)
    return Response.json(await issueCertificateBatch(actor, body.rows))
  } catch (err) {
    return errorResponse(err, 'Batch generation failed.', 'batch-cert')
  }
}
