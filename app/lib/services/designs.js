// ============================================================
// MARKSCERTIFY — School certificate designs (Custom Design)
// File: /app/lib/services/designs.js
//
// Upload a school's own certificate artwork and place the fields on it.
// Used by the dashboard editor (Supabase session), the hosted /design
// editor (signed editor session) and, for links, the partner API.
// Behaviour of get/save/upload is unchanged from the routes it replaces.
//
// Who: dashboard admins, or approved school admins. Uploading and
// saving need the customDesign add-on (on for every partner school).
// ============================================================

import sharp from 'sharp'
import { supabaseAdmin } from '../supabaseAdmin'
import {
  CUSTOM_DESIGN_ASPECT_RATIO,
  CUSTOM_DESIGN_ASPECT_TOLERANCE,
  REQUIRED_CUSTOM_DESIGN_FIELDS,
  isMissingColumnError,
  sanitizeCustomDesignFields,
} from '../templateOptions'
import { LINK_TTL_SECONDS, SESSION_TTL_SECONDS, createEditorToken, readEditorToken } from '../editorLinks'
import { assertSchoolAdmin } from './access'
import { ServiceError, badRequest, notFound, serverError } from './errors'

const SELECT = 'name, logo_url, cert_prefix, addons, custom_design_url, custom_design_fields, custom_design_enabled'
const SELECT_BASE = 'addons, custom_design_url, custom_design_fields, custom_design_enabled'

// Print-quality background image, not a small branding icon.
const MAX_SIZE_BYTES = 8 * 1024 * 1024
// PNG/JPEG only: no SVG (can carry <script>), no PDF yet (version 2).
const MIME_EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg' }

const notEntitled = () => new ServiceError(403, 'Custom Design is a paid add-on. Contact us to unlock it.')

async function loadInstitution(institutionId) {
  let res = await supabaseAdmin.from('institutions').select(SELECT).eq('id', institutionId).single()
  if (isMissingColumnError(res.error)) {
    res = await supabaseAdmin.from('institutions').select(SELECT_BASE).eq('id', institutionId).single()
  }
  if (isMissingColumnError(res.error)) return null // migration 0007 not applied
  if (res.error || !res.data) throw notFound('Institution not found.')
  return res.data
}

function sampleCertId(institution) {
  const year = new Date().getFullYear()
  return institution?.cert_prefix ? `${institution.cert_prefix}-${year}-00001` : `MC-${year}-NG-00001`
}

// ── Read ──────────────────────────────────────────────────────
// Ungated, so the editor can show a friendly locked message.
export async function getDesign(actor) {
  assertSchoolAdmin(actor)
  const institution = await loadInstitution(actor.institutionId)
  if (!institution) return { entitled: false, designUrl: null, fields: {}, enabled: false, sampleCertId: sampleCertId(null) }
  return {
    entitled: Boolean(institution.addons?.customDesign),
    designUrl: institution.custom_design_url,
    fields: institution.custom_design_fields || {},
    enabled: institution.custom_design_enabled,
    schoolName: institution.name ?? null,
    logoUrl: institution.logo_url ?? null,
    sampleCertId: sampleCertId(institution),
  }
}

// ── Save positions and/or activate ────────────────────────────
// Strict: invalid field data is rejected, never silently coerced.
export async function saveDesign(actor, body = {}) {
  assertSchoolAdmin(actor)
  const institution = await loadInstitution(actor.institutionId)
  if (!institution) {
    throw new ServiceError(503, 'Custom Design storage isn’t set up yet. Apply database migration 0007 to enable it.')
  }
  if (!institution.addons?.customDesign) throw notEntitled()

  const { fields, invalidKeys } = sanitizeCustomDesignFields(body.fields)
  if (invalidKeys.length > 0) throw badRequest('Invalid field data.', { invalidKeys })

  const updates = { custom_design_fields: fields }
  if ('enabled' in body) {
    if (body.enabled === true) {
      if (!institution.custom_design_url) throw badRequest('Upload a design before activating it.')
      const missing = REQUIRED_CUSTOM_DESIGN_FIELDS.filter((key) => !(key in fields))
      if (missing.length > 0) throw badRequest('Place all required fields before activating.', { missing })
      updates.custom_design_enabled = true
    } else {
      updates.custom_design_enabled = false
    }
  }

  const { data: updated, error } = await supabaseAdmin
    .from('institutions')
    .update(updates)
    .eq('id', actor.institutionId)
    .select(SELECT_BASE)
    .single()
  if (error) throw serverError('Failed to save.', { detail: error.message })

  return {
    designUrl: updated.custom_design_url,
    fields: updated.custom_design_fields || {},
    enabled: updated.custom_design_enabled,
  }
}

// ── Upload the artwork ────────────────────────────────────────
// `file` is a web File. A new upload resets the design to draft: fields
// placed on the old artwork may not fit the new one.
export async function uploadDesign(actor, file) {
  assertSchoolAdmin(actor)
  const { institutionId } = actor
  const institution = await loadInstitution(institutionId)
  if (!institution?.addons?.customDesign) throw notEntitled()

  if (!(file instanceof File)) throw badRequest('file is required.')
  if (file.size > MAX_SIZE_BYTES) throw badRequest('Image must be under 8MB.')
  const ext = MIME_EXTENSIONS[file.type]
  if (!ext) throw badRequest('Supported formats: PNG, JPEG.')

  const buffer = Buffer.from(await file.arrayBuffer())

  // Reject a shape far from A4 landscape rather than crop the school's
  // design without them choosing where.
  let metadata
  try {
    metadata = await sharp(buffer).metadata()
  } catch (err) {
    throw badRequest('Could not read image file.', { detail: err.message })
  }
  if (!metadata.width || !metadata.height) throw badRequest('Could not read image dimensions.')

  const ratio = metadata.width / metadata.height
  const deviation = Math.abs(ratio - CUSTOM_DESIGN_ASPECT_RATIO) / CUSTOM_DESIGN_ASPECT_RATIO
  if (deviation > CUSTOM_DESIGN_ASPECT_TOLERANCE) {
    throw badRequest(
      'Image shape doesn\'t match a certificate (A4 landscape). Export your design at roughly 297x210mm proportions and try again.',
      { detail: `Uploaded image is ${metadata.width}x${metadata.height}px (ratio ${ratio.toFixed(2)}), expected close to ${CUSTOM_DESIGN_ASPECT_RATIO.toFixed(2)}.` }
    )
  }

  const storagePath = `custom-designs/${institutionId}/design.${ext}`
  const { error: uploadError } = await supabaseAdmin.storage
    .from('certificates')
    .upload(storagePath, buffer, { contentType: file.type, upsert: true })
  if (uploadError) throw serverError('Upload failed.', { detail: uploadError.message })

  const { data: { publicUrl } } = supabaseAdmin.storage.from('certificates').getPublicUrl(storagePath)
  const versionedUrl = `${publicUrl}?v=${Date.now()}`

  const { error: updateError } = await supabaseAdmin
    .from('institutions')
    .update({ custom_design_url: versionedUrl, custom_design_enabled: false })
    .eq('id', institutionId)
  if (updateError) throw serverError('Failed to save design URL.', { detail: updateError.message })

  return { success: true, url: versionedUrl }
}

// ── Editor links (partner schools) ────────────────────────────
// A 15-minute link for an approved school admin. `returnUrl` (https
// only) becomes the editor's "Back" button.
export function createEditorLink(actor, { returnUrl } = {}) {
  assertSchoolAdmin(actor)
  if (!actor.memberId) throw badRequest('Editor links are for partner school members.')

  let back = null
  if (returnUrl != null && returnUrl !== '') {
    try { back = new URL(String(returnUrl)) } catch { throw badRequest('returnUrl must be a valid URL.') }
    if (back.protocol !== 'https:') throw badRequest('returnUrl must use https.')
  }

  const { token, expiresAt } = createEditorToken({
    institutionId: actor.institutionId,
    memberId: actor.memberId,
    kind: 'link',
    ttlSeconds: LINK_TTL_SECONDS,
  })
  const base = (process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/$/, '')
  const params = new URLSearchParams({ t: token })
  if (back) params.set('return', back.toString())
  return { url: `${base}/design#${params}`, expiresAt }
}

// Exchanges a link token for a 2-hour session token, after checking the
// member is still an approved admin of an active school.
export async function startEditorSession(linkToken) {
  const payload = readEditorToken(linkToken, 'link')
  if (!payload) {
    throw new ServiceError(401, 'This editor link has expired or is invalid. Open the editor again from your school platform.', { code: 'EDITOR_LINK_EXPIRED' })
  }
  const { data: member } = await supabaseAdmin
    .from('school_members')
    .select('status, role, institutions ( status )')
    .eq('id', payload.m)
    .eq('institution_id', payload.i)
    .maybeSingle()
  if (!member || member.status !== 'approved' || member.role !== 'admin') {
    throw new ServiceError(403, 'Only an approved school administrator can edit the design.', { code: 'ADMIN_REQUIRED' })
  }
  if (member.institutions?.status === 'suspended') {
    throw new ServiceError(402, 'This school is suspended. Contact your platform to restore access.', { code: 'SCHOOL_SUSPENDED' })
  }
  const { token, expiresAt } = createEditorToken({
    institutionId: payload.i,
    memberId: payload.m,
    kind: 'session',
    ttlSeconds: SESSION_TTL_SECONDS,
  })
  return { sessionToken: token, expiresAt }
}
