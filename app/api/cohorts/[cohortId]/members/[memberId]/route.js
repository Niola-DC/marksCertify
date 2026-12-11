// ============================================================
// MARKSCERTIFY — Cohort Member Status API
// File: /app/api/cohorts/[cohortId]/members/[memberId]/route.js
//
// PATCH changes a member's status; moving a member into 'completed'
// issues and sends their certificate. The claim-guarded generation
// logic lives in services/cohorts.js setCohortMemberStatus.
// ============================================================

import { resolveActor } from '../../../../../lib/apiAuth'
import { errorResponse, readJson } from '../../../../../lib/http'
import { setCohortMemberStatus } from '../../../../../lib/services/cohorts'

// ── PATCH /api/cohorts/[cohortId]/members/[memberId] ──────────
export async function PATCH(request, { params }) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor
  const { cohortId, memberId } = await params

  try {
    const { status } = await readJson(request)
    return Response.json(await setCohortMemberStatus(actor, { cohortId, memberId, status }))
  } catch (err) {
    return errorResponse(err, 'Certificate generation failed.', 'cohort-member')
  }
}
