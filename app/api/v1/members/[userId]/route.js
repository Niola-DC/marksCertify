// ============================================================
// MARKSCERTIFY — Partner API: one school member
// File: /app/api/v1/members/[userId]/route.js
//
// [userId] is the partner's own user ID. Approved school admins only.
//
// PATCH  { status?: 'approved' | 'removed', role?: 'teacher' | 'admin' }
// DELETE → same as PATCH { status: 'removed' }; certificates the
//          member issued stay valid
// ============================================================

import { resolveActor } from '../../../../lib/apiAuth'
import { errorResponse, readJson, scheduleWebhookDispatch } from '../../../../lib/http'
import { removeMember, updateMember } from '../../../../lib/services/members'

export async function PATCH(request, { params }) {
  const actor = await resolveActor(request, { school: true })
  if (actor instanceof Response) return actor
  scheduleWebhookDispatch()
  const { userId } = await params

  try {
    return Response.json(await updateMember(actor, userId, await readJson(request)))
  } catch (err) {
    return errorResponse(err, 'Failed to update member.', 'v1-member')
  }
}

export async function DELETE(request, { params }) {
  const actor = await resolveActor(request, { school: true })
  if (actor instanceof Response) return actor
  scheduleWebhookDispatch()
  const { userId } = await params

  try {
    return Response.json(await removeMember(actor, userId))
  } catch (err) {
    return errorResponse(err, 'Failed to remove member.', 'v1-member')
  }
}
