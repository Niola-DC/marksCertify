// ============================================================
// MARKSCERTIFY — Partner and school credentials
// File: /app/lib/partnerAuth.js
//
// Two kinds of secret, told apart by prefix:
//
//   mcpk_…  partner secret. Held by AbSTopiq's servers. Creates,
//           updates and suspends schools, and rotates their keys.
//   mcsk_…  school credential. Returned once when a school is
//           provisioned. Sent with every call made for that school,
//           together with the acting partner user in headers.
//
// Only SHA-256 hashes are stored. Secrets are 32 random bytes, so a
// fast hash is enough: there is nothing to brute-force.
//
// Acting-user headers (school calls):
//   X-Partner-User-Id     required — the partner's own user ID
//   X-Partner-User-Name   optional — shown to the school admin
//   X-Partner-User-Email  optional
// These are trusted because only the partner's servers hold the
// school credential; a signature keyed by that same secret would add
// nothing over TLS.
// ============================================================

import { createHash, randomBytes } from 'node:crypto'
import { supabaseAdmin } from './supabaseAdmin'
import { enqueueEvent } from './webhooks'

export const PARTNER_SECRET_PREFIX = 'mcpk_'
export const SCHOOL_KEY_PREFIX = 'mcsk_'

export function hashSecret(secret) {
  return createHash('sha256').update(secret).digest('hex')
}

export function newSecret(prefix) {
  return prefix + randomBytes(32).toString('base64url')
}

export function bearerToken(request) {
  const header = request.headers.get('Authorization') || ''
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null
}

const json = (status, error, extra = {}) => Response.json({ error, ...extra }, { status })

// Migration 0008 adds the partner tables. Until it is applied, partner
// calls get a clear 503 instead of a confusing 500.
function isMissingSchema(error) {
  return ['42P01', '42703', 'PGRST200', 'PGRST204', 'PGRST205'].includes(error?.code)
}
const notMigrated = () => json(503, 'Partner API is not set up yet: database migration 0008 has not been applied.')

// ── Partner secret → partner ─────────────────────────────────
export async function resolvePartner(request) {
  const token = bearerToken(request)
  if (!token?.startsWith(PARTNER_SECRET_PREFIX)) return json(401, 'Partner secret required.')

  try {
    const { data, error } = await supabaseAdmin
      .from('partners')
      .select('id, slug, name, active')
      .eq('secret_hash', hashSecret(token))
      .maybeSingle()
    if (isMissingSchema(error)) return notMigrated()
    if (error) throw error
    if (!data || !data.active) return json(401, 'Invalid partner secret.')
    return { partnerId: data.id, slug: data.slug, name: data.name }
  } catch {
    return json(503, 'Temporarily unable to reach the server. Please try again.')
  }
}

// ── School credential + acting user → actor ──────────────────
// Returns
//   { actorId, memberId, user: null, institutionId, role, memberStatus,
//     channel, partnerId, credentialId }
// or a Response. A partner user calling for the first time is recorded
// as a pending teacher, so the school admin can approve them; services
// refuse anything that changes data until they are approved.
export async function resolveSchoolActor(request, token, { channelSuffix = 'api' } = {}) {
  const userRef = request.headers.get('X-Partner-User-Id')?.trim()
  if (!userRef) return json(400, 'Missing X-Partner-User-Id header.')
  if (userRef.length > 200) return json(400, 'X-Partner-User-Id is too long.')

  try {
    const { data: cred, error } = await supabaseAdmin
      .from('school_credentials')
      .select('id, institution_id, partner_id, last_used_at, partners ( slug, active ), institutions ( status )')
      .eq('key_hash', hashSecret(token))
      .is('revoked_at', null)
      .maybeSingle()
    if (isMissingSchema(error)) return notMigrated()
    if (error) throw error
    if (!cred || !cred.partners?.active) return json(401, 'Invalid school credential.')
    if (cred.institutions?.status === 'suspended') {
      return json(402, 'This school is suspended. Contact your platform to restore access.', { code: 'SCHOOL_SUSPENDED' })
    }

    const member = await findOrCreateMember(cred.institution_id, userRef, {
      name: request.headers.get('X-Partner-User-Name')?.trim().slice(0, 200) || null,
      email: request.headers.get('X-Partner-User-Email')?.trim().toLowerCase().slice(0, 320) || null,
    })

    // Record use at most hourly to avoid a write on every call.
    const lastUsed = cred.last_used_at ? Date.parse(cred.last_used_at) : 0
    if (Date.now() - lastUsed > 60 * 60 * 1000) {
      await supabaseAdmin.from('school_credentials').update({ last_used_at: new Date().toISOString() }).eq('id', cred.id)
    }

    return {
      actorId: member.id,
      memberId: member.id,
      user: null,
      institutionId: cred.institution_id,
      role: member.role,
      memberStatus: member.status,
      partnerUserRef: userRef,
      channel: `${cred.partners.slug}-${channelSuffix}`,
      partnerId: cred.partner_id,
      credentialId: cred.id,
    }
  } catch {
    return json(503, 'Temporarily unable to reach the server. Please try again.')
  }
}

const MEMBER_COLUMNS = 'id, role, status, name, email'

async function findOrCreateMember(institutionId, userRef, { name, email }) {
  const existing = await supabaseAdmin
    .from('school_members')
    .select(MEMBER_COLUMNS)
    .eq('institution_id', institutionId)
    .eq('partner_user_ref', userRef)
    .maybeSingle()
  if (existing.error) throw existing.error
  if (existing.data) {
    // Fill in a name or email we didn't have; never overwrite.
    const fill = {}
    if (name && !existing.data.name) fill.name = name
    if (email && !existing.data.email) fill.email = email
    if (Object.keys(fill).length) {
      await supabaseAdmin.from('school_members').update(fill).eq('id', existing.data.id)
    }
    return existing.data
  }

  const inserted = await supabaseAdmin
    .from('school_members')
    .insert({ institution_id: institutionId, partner_user_ref: userRef, name, email, role: 'teacher', status: 'pending' })
    .select(MEMBER_COLUMNS)
    .single()
  if (!inserted.error) {
    await enqueueEvent(institutionId, 'member.requested', {
      member: { userId: userRef, name, email, role: 'teacher', status: 'pending' },
    })
    return inserted.data
  }

  // Two first calls from the same user raced; the other one won.
  if (inserted.error.code === '23505') {
    const again = await supabaseAdmin
      .from('school_members')
      .select(MEMBER_COLUMNS)
      .eq('institution_id', institutionId)
      .eq('partner_user_ref', userRef)
      .single()
    if (again.error) throw again.error
    return again.data
  }
  throw inserted.error
}
