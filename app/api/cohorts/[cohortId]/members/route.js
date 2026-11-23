// ============================================================
// MARKSCERTIFY — Cohort Members API (add participants)
// File: /app/api/cohorts/[cohortId]/members/route.js
//
// HTTP adapter over services/cohorts.js addCohortMembers.
// ============================================================

import { resolveActor } from '../../../../lib/apiAuth'
import { errorResponse, readJson } from '../../../../lib/http'
import { addCohortMembers } from '../../../../lib/services/cohorts'

// ── POST /api/cohorts/[cohortId]/members ──────────────────────
export async function POST(request, { params }) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor
  const { cohortId } = await params

  try {
    const body = await readJson(request)
    return Response.json(await addCohortMembers(actor, cohortId, body.members))
  } catch (err) {
    return errorResponse(err, 'Failed to add members.', 'cohort-members')
  }
}
