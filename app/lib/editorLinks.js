// ============================================================
// MARKSCERTIFY — Signed design-editor links
// File: /app/lib/editorLinks.js
//
// Lets a partner school's admin open our design editor without a
// MarksCertify login:
//
//   1. AbSTopiq calls POST /api/v1/editor-links → a URL whose #fragment
//      holds a LINK token (15 minutes). Fragments never reach servers,
//      logs or Referer headers.
//   2. The /design page exchanges it (POST /api/editor/session) for a
//      SESSION token (2 hours) and drops it from the address bar.
//   3. The editor calls the design APIs with the session token.
//      resolveActor re-checks on every call that the member is still an
//      approved admin and the school isn't suspended, so removing an
//      admin or suspending the school ends their session at once.
//
// Tokens: mced_<base64url(JSON payload)>.<base64url(HMAC-SHA256)>
// Signed with EDITOR_LINK_SECRET, or a key derived from the Supabase
// service-role key when that isn't set.
// ============================================================

import { createHmac, timingSafeEqual } from 'node:crypto'
import { supabaseAdmin } from './supabaseAdmin'

export const EDITOR_TOKEN_PREFIX = 'mced_'
export const LINK_TTL_SECONDS = 15 * 60
export const SESSION_TTL_SECONDS = 2 * 60 * 60

function signingKey() {
  const explicit = process.env.EDITOR_LINK_SECRET
  if (explicit) return explicit
  const base = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base) throw new Error('No signing key: set EDITOR_LINK_SECRET.')
  return createHmac('sha256', base).update('markscertify-editor-links-v1').digest('hex')
}

const sign = (body) => createHmac('sha256', signingKey()).update(body).digest('base64url')

// kind: 'link' (open the editor) or 'session' (use the editor)
export function createEditorToken({ institutionId, memberId, kind, ttlSeconds }) {
  const payload = {
    k: kind,
    i: institutionId,
    m: memberId,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return { token: `${EDITOR_TOKEN_PREFIX}${body}.${sign(body)}`, expiresAt: new Date(payload.exp * 1000).toISOString() }
}

// Returns the payload, or null for anything forged, malformed, expired
// or of the wrong kind.
export function readEditorToken(token, expectedKind) {
  if (typeof token !== 'string' || !token.startsWith(EDITOR_TOKEN_PREFIX) || token.length > 2000) return null
  const [body, signature] = token.slice(EDITOR_TOKEN_PREFIX.length).split('.')
  if (!body || !signature) return null

  const expected = Buffer.from(sign(body))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null

  let payload
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) } catch { return null }
  if (payload?.k !== expectedKind || !payload.i || !payload.m) return null
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) return null
  return payload
}

const json = (status, error, extra = {}) => Response.json({ error, ...extra }, { status })

// Session token → actor (same shape as a school-credential actor), or a
// Response. The member and school are re-read every time.
export async function resolveEditorActor(token) {
  const payload = readEditorToken(token, 'session')
  if (!payload) return json(401, 'This editor session has expired. Open the editor again from your school platform.', { code: 'EDITOR_SESSION_EXPIRED' })

  try {
    const { data: member, error } = await supabaseAdmin
      .from('school_members')
      .select('id, role, status, partner_user_ref, institution_id, institutions ( status )')
      .eq('id', payload.m)
      .eq('institution_id', payload.i)
      .maybeSingle()
    if (error) throw error
    if (!member || member.status !== 'approved' || member.role !== 'admin') {
      return json(403, 'Only an approved school administrator can edit the design.', { code: 'ADMIN_REQUIRED' })
    }
    if (member.institutions?.status === 'suspended') {
      return json(402, 'This school is suspended. Contact your platform to restore access.', { code: 'SCHOOL_SUSPENDED' })
    }
    return {
      actorId: member.id,
      memberId: member.id,
      user: null,
      institutionId: member.institution_id,
      role: member.role,
      memberStatus: member.status,
      partnerUserRef: member.partner_user_ref,
      channel: 'editor',
    }
  } catch {
    return json(503, 'Temporarily unable to reach the server. Please try again.')
  }
}
