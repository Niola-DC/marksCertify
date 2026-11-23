// ============================================================
// MARKSCERTIFY — Who may do what
// File: /app/lib/services/access.js
//
// Dashboard actors are institution admins/owners and may do anything
// in their institution. Partner (school-credential) actors are school
// members: only 'approved' members may change data, and only approved
// admins may manage other members.
// ============================================================

import { ServiceError } from './errors'

export const isDashboard = (actor) => actor.channel === 'dashboard'

export function assertApproved(actor) {
  if (isDashboard(actor)) return
  if (actor.memberStatus === 'approved') return
  throw new ServiceError(
    403,
    actor.memberStatus === 'removed'
      ? 'Your access to this school has been removed.'
      : 'Your school administrator has not approved you to issue certificates yet.',
    { code: 'MEMBER_NOT_APPROVED', memberStatus: actor.memberStatus }
  )
}

export function assertSchoolAdmin(actor) {
  assertApproved(actor)
  if (isDashboard(actor) || actor.role === 'admin') return
  throw new ServiceError(403, 'Only a school administrator can do this.', { code: 'ADMIN_REQUIRED' })
}

// Who to record on a certificate this actor issues.
export function issuerOf(actor) {
  if (isDashboard(actor)) return { userId: actor.actorId, memberId: null }
  return { userId: null, memberId: actor.memberId ?? null }
}
