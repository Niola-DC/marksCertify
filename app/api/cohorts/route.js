// ============================================================
// MARKSCERTIFY — Cohorts API (list + create)
// File: /app/api/cohorts/route.js
//
// HTTP adapter over services/cohorts.js.
// ============================================================

import { resolveActor } from '../../lib/apiAuth'
import { errorResponse, readJson } from '../../lib/http'
import { listCohorts, createCohort } from '../../lib/services/cohorts'

// ── GET /api/cohorts ──────────────────────────────────────────
export async function GET(request) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor

  try {
    return Response.json(await listCohorts(actor))
  } catch (err) {
    return errorResponse(err, 'Failed to load cohorts.', 'cohorts')
  }
}

// ── POST /api/cohorts ─────────────────────────────────────────
export async function POST(request) {
  const actor = await resolveActor(request)
  if (actor instanceof Response) return actor

  try {
    return Response.json(await createCohort(actor, await readJson(request)), { status: 201 })
  } catch (err) {
    return errorResponse(err, 'Failed to create cohort.', 'cohorts')
  }
}
