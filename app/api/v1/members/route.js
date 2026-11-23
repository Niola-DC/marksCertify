// ============================================================
// MARKSCERTIFY — Partner API: school members
// File: /app/api/v1/members/route.js
//
// School credential + X-Partner-User-Id of an approved school admin.
//
// GET  ?status=pending|approved|removed → { members }
// POST { userId, role?: 'teacher' | 'admin', name?, email? }
//      → approves (or pre-approves) that user: { member, created }
// ============================================================

import { resolveActor } from '../../../lib/apiAuth'
import { errorResponse, readJson, scheduleWebhookDispatch } from '../../../lib/http'
import { addMember, listMembers } from '../../../lib/services/members'

export async function GET(request) {
  const actor = await resolveActor(request, { school: true })
  if (actor instanceof Response) return actor
  scheduleWebhookDispatch()
  const status = new URL(request.url).searchParams.get('status') || undefined

  try {
    return Response.json(await listMembers(actor, { status }))
  } catch (err) {
    return errorResponse(err, 'Failed to list members.', 'v1-members')
  }
}

export async function POST(request) {
  const actor = await resolveActor(request, { school: true })
  if (actor instanceof Response) return actor
  scheduleWebhookDispatch()

  try {
    const result = await addMember(actor, await readJson(request))
    return Response.json(result, { status: result.created ? 201 : 200 })
  } catch (err) {
    return errorResponse(err, 'Failed to save member.', 'v1-members')
  }
}
