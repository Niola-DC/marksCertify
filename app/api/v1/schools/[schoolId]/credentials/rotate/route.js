// ============================================================
// MARKSCERTIFY — Partner API: rotate a school's credential
// File: /app/api/v1/schools/[schoolId]/credentials/rotate/route.js
//
// POST (partner secret) → { schoolId, credential: { key, hint } }
// The old credential stops working immediately.
// ============================================================

import { resolvePartner } from '../../../../../../lib/partnerAuth'
import { errorResponse } from '../../../../../../lib/http'
import { rotateCredential } from '../../../../../../lib/services/partnerSchools'

export async function POST(request, { params }) {
  const partner = await resolvePartner(request)
  if (partner instanceof Response) return partner
  const { schoolId } = await params

  try {
    return Response.json(await rotateCredential(partner, schoolId))
  } catch (err) {
    return errorResponse(err, 'Failed to rotate credential.', 'v1-rotate')
  }
}
