// ============================================================
// MARKSCERTIFY — Partner school provisioning
// File: /app/lib/services/partnerSchools.js
//
// What a partner (AbSTopiq) does to the schools it brings: create one,
// update or suspend it, and rotate its credential. `partner` is what
// lib/partnerAuth.js resolvePartner returns. Schools are addressed by
// the partner's own school ID (`schoolRef`), never by our UUIDs.
//
// Only paying schools are provisioned. Suspending one blocks every
// school-credential call (402 SCHOOL_SUSPENDED); its certificates keep
// verifying.
// ============================================================

import { supabaseAdmin } from '../supabaseAdmin'
import { SCHOOL_KEY_PREFIX, hashSecret, newSecret } from '../partnerAuth'
import { ServiceError, badRequest, notFound, serverError } from './errors'

const PREFIX_RE = /^[A-Z]{2,6}$/
const RESERVED_PREFIXES = new Set(['MC'])
const SCHOOL_REF_MAX = 200

const SCHOOL_COLUMNS =
  'id, name, partner_school_ref, status, suspended_at, cert_prefix, logo_url, contact_email, created_at'

const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

// "Kings College Lagos" → "KCL"; "Greenfield" → "GRE".
export function derivePrefix(name) {
  const words = String(name || '').toUpperCase().match(/[A-Z]+/g) || []
  let prefix = words.length >= 2 ? words.map((w) => w[0]).join('').slice(0, 4) : (words[0] || '').slice(0, 3)
  if (RESERVED_PREFIXES.has(prefix)) prefix = (words[0] || '').slice(0, 3)
  return PREFIX_RE.test(prefix) && !RESERVED_PREFIXES.has(prefix) ? prefix : null
}

function normalizePrefix(value) {
  const prefix = String(value).trim().toUpperCase()
  if (!PREFIX_RE.test(prefix)) throw badRequest('certPrefix must be 2–6 letters A–Z.')
  if (RESERVED_PREFIXES.has(prefix)) throw badRequest(`certPrefix ${prefix} is reserved.`)
  return prefix
}

function normalizeAdmins(admins) {
  if (admins == null) return []
  if (!Array.isArray(admins)) throw badRequest('admins must be a list of { userId, name, email }.')
  if (admins.length > 20) throw badRequest('At most 20 admins per request.')
  return admins.map((a, i) => {
    const userId = text(a?.userId, SCHOOL_REF_MAX)
    if (!userId) throw badRequest(`admins[${i}].userId is required.`)
    return { userId, name: text(a.name, 200), email: text(a.email, 320)?.toLowerCase() || null }
  })
}

function toSchool(row, extra = {}) {
  return {
    schoolId: row.partner_school_ref,
    name: row.name,
    status: row.status,
    suspendedAt: row.suspended_at,
    certPrefix: row.cert_prefix,
    logoUrl: row.logo_url,
    contactEmail: row.contact_email,
    createdAt: row.created_at,
    ...extra,
  }
}

async function findSchool(partner, schoolRef) {
  const { data, error } = await supabaseAdmin
    .from('institutions')
    .select(SCHOOL_COLUMNS)
    .eq('partner_id', partner.partnerId)
    .eq('partner_school_ref', schoolRef)
    .maybeSingle()
  if (error) throw serverError('Failed to look up school.', { detail: error.message })
  if (!data) throw notFound('School not found.')
  return data
}

async function issueCredential(partner, institutionId) {
  const key = newSecret(SCHOOL_KEY_PREFIX)
  const { error } = await supabaseAdmin.from('school_credentials').insert({
    institution_id: institutionId,
    partner_id: partner.partnerId,
    key_hash: hashSecret(key),
    key_hint: key.slice(-4),
  })
  if (error) throw serverError('Failed to create school credential.', { detail: error.message })
  return { key, hint: key.slice(-4) }
}

async function upsertAdmins(institutionId, admins) {
  if (admins.length === 0) return
  const now = new Date().toISOString()
  const { error } = await supabaseAdmin.from('school_members').upsert(
    admins.map((a) => ({
      institution_id: institutionId,
      partner_user_ref: a.userId,
      name: a.name,
      email: a.email,
      role: 'admin',
      status: 'approved',
      approved_at: now,
      removed_at: null,
      updated_at: now,
    })),
    { onConflict: 'institution_id,partner_user_ref' }
  )
  if (error) throw serverError('Failed to save school admins.', { detail: error.message })
}

// ── Create ────────────────────────────────────────────────────
// Returns the school and its credential. The credential is shown only
// here (and on rotation); the partner must store it.
export async function provisionSchool(partner, input = {}) {
  const schoolRef = text(input.schoolId, SCHOOL_REF_MAX)
  const name = text(input.name, 200)
  const missing = [!schoolRef && 'schoolId', !name && 'name'].filter(Boolean)
  if (missing.length) throw badRequest(`Missing required fields: ${missing.join(', ')}`)

  const admins = normalizeAdmins(input.admins)
  const prefix = input.certPrefix != null ? normalizePrefix(input.certPrefix) : derivePrefix(name)
  if (!prefix) throw badRequest('Could not derive a Cert ID prefix from the name; pass certPrefix (2–6 letters).')

  const { data: row, error } = await supabaseAdmin
    .from('institutions')
    .insert({
      name,
      partner_id: partner.partnerId,
      partner_school_ref: schoolRef,
      cert_prefix: prefix,
      logo_url: text(input.logoUrl, 2000),
      contact_email: text(input.contactEmail, 320)?.toLowerCase() || null,
      // Every partner school has paid, so its own design is unlocked.
      addons: { customDesign: true },
    })
    .select(SCHOOL_COLUMNS)
    .single()

  if (error?.code === '23505') {
    if (/cert_prefix/.test(error.message)) {
      throw new ServiceError(409, `Cert ID prefix ${prefix} is taken; pass a different certPrefix.`, { code: 'PREFIX_TAKEN', certPrefix: prefix })
    }
    throw new ServiceError(409, 'This school is already provisioned.', { code: 'SCHOOL_EXISTS' })
  }
  if (error) throw serverError('Failed to create school.', { detail: error.message })

  // Not one transaction: undo the school if its credential or admins fail,
  // so a retry of the same request starts clean.
  try {
    await upsertAdmins(row.id, admins)
    const credential = await issueCredential(partner, row.id)
    return { school: toSchool(row, { adminCount: admins.length }), credential }
  } catch (err) {
    await supabaseAdmin.from('institutions').delete().eq('id', row.id)
    throw err
  }
}

// ── Read ──────────────────────────────────────────────────────
export async function getSchool(partner, schoolRef) {
  const row = await findSchool(partner, schoolRef)

  const [{ data: members }, { count: certificates }, { data: creds }] = await Promise.all([
    supabaseAdmin.from('school_members').select('role, status').eq('institution_id', row.id),
    supabaseAdmin.from('certificates').select('id', { count: 'exact', head: true }).eq('institution_id', row.id),
    supabaseAdmin.from('school_credentials').select('key_hint, created_at, last_used_at').eq('institution_id', row.id).is('revoked_at', null),
  ])

  const counts = { admins: 0, teachers: 0, pending: 0 }
  for (const m of members || []) {
    if (m.status === 'pending') counts.pending++
    else if (m.status === 'approved') counts[m.role === 'admin' ? 'admins' : 'teachers']++
  }

  return {
    school: toSchool(row, {
      members: counts,
      certificatesIssued: certificates || 0,
      credentials: (creds || []).map((c) => ({ hint: c.key_hint, createdAt: c.created_at, lastUsedAt: c.last_used_at })),
    }),
  }
}

// ── Update / suspend / resume ─────────────────────────────────
export async function updateSchool(partner, schoolRef, patch = {}) {
  const row = await findSchool(partner, schoolRef)
  const update = {}

  if (patch.name !== undefined) {
    const name = text(patch.name, 200)
    if (!name) throw badRequest('name cannot be empty.')
    update.name = name
  }
  if (patch.logoUrl !== undefined) update.logo_url = text(patch.logoUrl, 2000)
  if (patch.contactEmail !== undefined) update.contact_email = text(patch.contactEmail, 320)?.toLowerCase() || null
  if (patch.certPrefix !== undefined) update.cert_prefix = normalizePrefix(patch.certPrefix)
  if (patch.status !== undefined) {
    if (!['active', 'suspended'].includes(patch.status)) throw badRequest("status must be 'active' or 'suspended'.")
    update.status = patch.status
    update.suspended_at = patch.status === 'suspended' ? (row.suspended_at || new Date().toISOString()) : null
  }

  const admins = normalizeAdmins(patch.admins)
  if (Object.keys(update).length === 0 && admins.length === 0) {
    throw badRequest('No fields to update. Send name, logoUrl, contactEmail, certPrefix, status or admins.')
  }

  let updated = row
  if (Object.keys(update).length) {
    const { data, error } = await supabaseAdmin
      .from('institutions')
      .update(update)
      .eq('id', row.id)
      .select(SCHOOL_COLUMNS)
      .single()
    if (error?.code === '23505') {
      throw new ServiceError(409, `Cert ID prefix ${update.cert_prefix} is taken.`, { code: 'PREFIX_TAKEN' })
    }
    if (error) throw serverError('Failed to update school.', { detail: error.message })
    updated = data
  }

  await upsertAdmins(row.id, admins)
  return { school: toSchool(updated) }
}

// ── Rotate the credential ─────────────────────────────────────
// Revokes every active credential for the school and issues one new
// one. Calls with the old credential fail from this moment.
export async function rotateCredential(partner, schoolRef) {
  const row = await findSchool(partner, schoolRef)
  const { error } = await supabaseAdmin
    .from('school_credentials')
    .update({ revoked_at: new Date().toISOString() })
    .eq('institution_id', row.id)
    .is('revoked_at', null)
  if (error) throw serverError('Failed to revoke old credential.', { detail: error.message })

  const credential = await issueCredential(partner, row.id)
  return { schoolId: schoolRef, credential }
}
