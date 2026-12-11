// ============================================================
// MARKSCERTIFY — Cohort Detail API
// File: /app/api/cohorts/[cohortId]/route.js
//
// HTTP adapter over services/cohorts.js.
// ============================================================

import { resolveActor } from '../../../lib/apiAuth'
import { errorResponse, readJson } from '../../../lib/http'
import { getCohort, updateCohort, deleteCohort } from '../../../lib/services/cohorts'

// ── GET /api/cohorts/[cohortId] ───────────────────────────────
export async function GET(request, { params }) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor
  const { cohortId } = await params

  try {
    return Response.json(await getCohort(actor, cohortId))
  } catch (err) {
    return errorResponse(err, 'Failed to load cohort.', 'cohort')
  }
}

// ── PATCH /api/cohorts/[cohortId] ─────────────────────────────
export async function PATCH(request, { params }) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor
  const { cohortId } = await params

  try {
    return Response.json(await updateCohort(actor, cohortId, await readJson(request)))
  } catch (err) {
    return errorResponse(err, 'Failed to update cohort.', 'cohort')
  }
}

// ── DELETE /api/cohorts/[cohortId] ───────────────────────────
export async function DELETE(request, { params }) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor
  const { cohortId } = await params

  try {
    return Response.json(await deleteCohort(actor, cohortId))
  } catch (err) {
    return errorResponse(err, 'Failed to delete cohort.', 'cohort')
  }
}
