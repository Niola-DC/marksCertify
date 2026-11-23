// ============================================================
// MARKSCERTIFY — School members (teacher approval)
// File: /app/lib/services/members.js
//
// A partner school's people, as the school admin manages them from
// inside the partner platform. Members are addressed by the partner's
// own user ID (`userId`). Rules:
//
//   - only approved admins can list, approve, remove or re-role
//   - a user who calls in unknown is recorded as a pending teacher
//     (lib/partnerAuth.js); an admin can also pre-approve by user ID
//   - removing someone stops new actions at once; certificates they
//     issued stay valid
//   - a school always keeps at least one approved admin
// ============================================================

import { supabaseAdmin } from '../supabaseAdmin'
import { assertSchoolAdmin } from './access'
import { ServiceError, badRequest, notFound, serverError } from './errors'

const ROLES = new Set(['admin', 'teacher'])
const STATUSES = new Set(['pending', 'approved', 'removed'])
const COLUMNS =
  'id, partner_user_ref, name, email, role, status, approved_at, removed_at, created_at, approver:approved_by ( partner_user_ref )'

const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

function toMember(row) {
  return {
    userId: row.partner_user_ref,
    name: row.name,
    email: row.email,
    role: row.role,
    status: row.status,
    approvedAt: row.approved_at,
    approvedBy: row.approver?.partner_user_ref || null,
    removedAt: row.removed_at,
    createdAt: row.created_at,
  }
}

// The caller's own record — any member, approved or not, may read it,
// so a pending teacher can be told they're waiting.
export async function getMe(actor) {
  if (!actor.memberId) throw badRequest('Only partner school members have a member record.')
  const { data, error } = await supabaseAdmin.from('school_members').select(COLUMNS).eq('id', actor.memberId).single()
  if (error || !data) throw notFound('Member not found.')
  return {
    member: toMember(data),
    canIssue: data.status === 'approved',
    canManageMembers: data.status === 'approved' && data.role === 'admin',
  }
}

export async function listMembers(actor, { status } = {}) {
  assertSchoolAdmin(actor)
  let query = supabaseAdmin
    .from('school_members')
    .select(COLUMNS)
    .eq('institution_id', actor.institutionId)
    .order('created_at', { ascending: true })
  if (status) {
    if (!STATUSES.has(status)) throw badRequest(`status must be one of: ${[...STATUSES].join(', ')}`)
    query = query.eq('status', status)
  }
  const { data, error } = await query
  if (error) throw serverError('Failed to list members.', { detail: error.message })
  return { members: (data || []).map(toMember) }
}

async function findMember(institutionId, userId) {
  const { data, error } = await supabaseAdmin
    .from('school_members')
    .select(COLUMNS)
    .eq('institution_id', institutionId)
    .eq('partner_user_ref', userId)
    .maybeSingle()
  if (error) throw serverError('Failed to look up member.', { detail: error.message })
  return data
}

async function approvedAdminCount(institutionId) {
  const { count, error } = await supabaseAdmin
    .from('school_members')
    .select('id', { count: 'exact', head: true })
    .eq('institution_id', institutionId)
    .eq('role', 'admin')
    .eq('status', 'approved')
  if (error) throw serverError('Failed to count admins.', { detail: error.message })
  return count || 0
}

function approvalFields(actor, status) {
  const now = new Date().toISOString()
  if (status === 'approved') return { status, approved_at: now, approved_by: actor.memberId || null, removed_at: null }
  if (status === 'removed') return { status, removed_at: now }
  return { status }
}

// ── Pre-approve (or re-approve) a user ────────────────────────
export async function addMember(actor, input = {}) {
  assertSchoolAdmin(actor)
  const userId = text(input.userId, 200)
  if (!userId) throw badRequest('userId is required.')
  const role = input.role ?? 'teacher'
  if (!ROLES.has(role)) throw badRequest("role must be 'admin' or 'teacher'.")

  const existing = await findMember(actor.institutionId, userId)
  if (existing?.role === 'admin' && existing.status === 'approved' && role !== 'admin' &&
      (await approvedAdminCount(actor.institutionId)) <= 1) {
    throw new ServiceError(409, 'A school must keep at least one approved admin.', { code: 'LAST_ADMIN' })
  }
  const fields = {
    role,
    ...approvalFields(actor, 'approved'),
    updated_at: new Date().toISOString(),
    ...(text(input.name, 200) ? { name: text(input.name, 200) } : {}),
    ...(text(input.email, 320) ? { email: text(input.email, 320).toLowerCase() } : {}),
  }

  const { data, error } = existing
    ? await supabaseAdmin.from('school_members').update(fields).eq('id', existing.id).select(COLUMNS).single()
    : await supabaseAdmin
        .from('school_members')
        .insert({ institution_id: actor.institutionId, partner_user_ref: userId, ...fields })
        .select(COLUMNS)
        .single()
  if (error) throw serverError('Failed to save member.', { detail: error.message })
  return { member: toMember(data), created: !existing }
}

// ── Approve / remove / change role ────────────────────────────
export async function updateMember(actor, userId, patch = {}) {
  assertSchoolAdmin(actor)
  const member = await findMember(actor.institutionId, userId)
  if (!member) throw notFound('Member not found.')

  const update = {}
  if (patch.role !== undefined) {
    if (!ROLES.has(patch.role)) throw badRequest("role must be 'admin' or 'teacher'.")
    update.role = patch.role
  }
  if (patch.status !== undefined) {
    if (!['approved', 'removed'].includes(patch.status)) throw badRequest("status must be 'approved' or 'removed'.")
    if (patch.status !== member.status) Object.assign(update, approvalFields(actor, patch.status))
  }
  if (patch.role === undefined && patch.status === undefined) {
    throw badRequest('No fields to update. Send status and/or role.')
  }
  if (Object.keys(update).length === 0) return { member: toMember(member) }

  // Keep at least one approved admin, so the school can't lock itself out.
  const losesAdmin =
    member.role === 'admin' && member.status === 'approved' &&
    ((update.role && update.role !== 'admin') || update.status === 'removed')
  if (losesAdmin && (await approvedAdminCount(actor.institutionId)) <= 1) {
    throw new ServiceError(409, 'A school must keep at least one approved admin.', { code: 'LAST_ADMIN' })
  }

  const { data, error } = await supabaseAdmin
    .from('school_members')
    .update({ ...update, updated_at: new Date().toISOString() })
    .eq('id', member.id)
    .select(COLUMNS)
    .single()
  if (error) throw serverError('Failed to update member.', { detail: error.message })
  return { member: toMember(data) }
}

export function removeMember(actor, userId) {
  return updateMember(actor, userId, { status: 'removed' })
}
