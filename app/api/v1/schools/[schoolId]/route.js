// ============================================================
// MARKSCERTIFY — Partner API: one school
// File: /app/api/v1/schools/[schoolId]/route.js
//
// [schoolId] is the partner's own school ID.
//
// GET   → { school }  with member counts, certificates issued and
//         active credential hints
// PATCH { name?, logoUrl?, contactEmail?, certPrefix?,
//         status?: 'active' | 'suspended', admins?: [...] }
//       → { school }
// ============================================================

import { resolvePartner } from '../../../../lib/partnerAuth'
import { errorResponse, readJson } from '../../../../lib/http'
import { getSchool, updateSchool } from '../../../../lib/services/partnerSchools'

export async function GET(request, { params }) {
  const partner = await resolvePartner(request)
  if (partner instanceof Response) return partner
  const { schoolId } = await params

  try {
    return Response.json(await getSchool(partner, schoolId))
  } catch (err) {
    return errorResponse(err, 'Failed to load school.', 'v1-school')
  }
}

export async function PATCH(request, { params }) {
  const partner = await resolvePartner(request)
  if (partner instanceof Response) return partner
  const { schoolId } = await params

  try {
    return Response.json(await updateSchool(partner, schoolId, await readJson(request)))
  } catch (err) {
    return errorResponse(err, 'Failed to update school.', 'v1-school')
  }
}
