// ============================================================
// MARKSCERTIFY — Certificate List API (admin)
// File: /app/api/certificates/list/route.js
//
// Scoped to the logged-in admin's institution. Search, filters and
// pagination live in services/certificates.js listCertificates.
// ============================================================

import { resolveActor } from '../../../lib/apiAuth'
import { errorResponse } from '../../../lib/http'
import { listCertificates } from '../../../lib/services/certificates'

export async function GET(request) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor

  const { searchParams } = new URL(request.url)

  try {
    return Response.json(await listCertificates(actor, {
      q: searchParams.get('q'),
      page: searchParams.get('page'),
      pageSize: searchParams.get('pageSize'),
      status: searchParams.get('status'),
      dateFrom: searchParams.get('dateFrom'),
      dateTo: searchParams.get('dateTo'),
    }))
  } catch (err) {
    return errorResponse(err, 'Failed to load certificates.', 'list-certs')
  }
}
