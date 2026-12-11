// ============================================================
// MARKSCERTIFY — Partner API: provision a school
// File: /app/api/v1/schools/route.js
//
// POST /api/v1/schools   (partner secret)
//   { schoolId, name, certPrefix?, logoUrl?, contactEmail?,
//     admins?: [{ userId, name?, email? }] }
//   → 201 { school, credential: { key, hint } }
// The credential key is shown once; store it against the school.
// ============================================================

import { resolvePartner } from '../../../lib/partnerAuth'
import { errorResponse, readJson } from '../../../lib/http'
import { provisionSchool } from '../../../lib/services/partnerSchools'

export async function POST(request) {
  const partner = await resolvePartner(request)
  if (partner instanceof Response) return partner

  try {
    return Response.json(await provisionSchool(partner, await readJson(request)), { status: 201 })
  } catch (err) {
    return errorResponse(err, 'Failed to provision school.', 'v1-schools')
  }
}
