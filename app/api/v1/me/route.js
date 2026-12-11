// ============================================================
// MARKSCERTIFY — Partner API: who am I
// File: /app/api/v1/me/route.js
//
// GET (school credential + X-Partner-User-Id)
//   → { member, canIssue, canManageMembers }
// Works for pending members too, so the partner UI can show
// "waiting for your school admin to approve you".
// ============================================================

import { resolveActor } from '../../../lib/apiAuth'
import { errorResponse, scheduleWebhookDispatch } from '../../../lib/http'
import { getMe } from '../../../lib/services/members'

export async function GET(request) {
  const actor = await resolveActor(request, { school: true })
  if (actor instanceof Response) return actor
  scheduleWebhookDispatch()

  try {
    return Response.json(await getMe(actor))
  } catch (err) {
    return errorResponse(err, 'Failed to load member.', 'v1-me')
  }
}
