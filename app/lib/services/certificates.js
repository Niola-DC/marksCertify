// ============================================================
// MARKSCERTIFY — Certificate service
// File: /app/lib/services/certificates.js
//
// Everything you can do to a certificate, independent of transport.
// Each function takes the resolved `actor` (see lib/apiAuth.js
// resolveActor) and plain input, and returns plain data or throws a
// ServiceError. The REST routes under /api/certificates and
// /api/verify are thin adapters over these. The planned MCP connector
// tools will call the same functions.
//
// Rendering, storage and the DB insert for one certificate live in
// lib/certificateGenerator.js; delivery lives in
// lib/distributeCertificate.js. This module adds validation, plan
// allowance and browser lifecycle around them.
// ============================================================

import { supabaseAdmin } from '../supabaseAdmin'
import { escapePostgrestValue } from '../postgrestEscape'
import { generateCertificateForEarner } from '../certificateGenerator'
import { distributeCertificate } from '../distributeCertificate'
import { withBrowser } from './browser'
import {
  loadInstitutionForGeneration,
  assertCanIssueOne,
  getAllowance,
  recordIssued,
} from './planUsage'
import { badRequest, forbidden, notFound, serverError } from './errors'
import { assertApproved, issuerOf } from './access'
import { enqueueEvent } from '../webhooks'
import { isWhiteLabel } from '../branding'

export const MAX_BATCH_ROWS = 50

function missingIssueFields(input) {
  const missing = []
  if (!input.earnerName?.trim()) missing.push('earnerName')
  if (!input.courseTitle?.trim()) missing.push('courseTitle')
  if (!input.signatoryName?.trim()) missing.push('signatoryName')
  if (!input.signatoryTitle?.trim()) missing.push('signatoryTitle')
  return missing
}

function pickIssueFields(input) {
  return {
    earnerName: input.earnerName,       // required — full name of the person receiving the cert
    earnerEmail: input.earnerEmail,     // optional but recommended
    earnerPhone: input.earnerPhone,     // optional — needed for WhatsApp delivery
    courseTitle: input.courseTitle,     // required — name of the program
    issueDate: input.issueDate,         // optional — defaults to today
    expiryDate: input.expiryDate,       // optional — null means never expires
    signatoryName: input.signatoryName, // required — name on the signature block
    signatoryTitle: input.signatoryTitle, // required — title/role of the signatory
  }
}

// Same shape generateCertificateForEarner returns, for a saved row.
function toIssuedShape(row) {
  return {
    certId: row.cert_id,
    pdfUrl: row.pdf_url,
    verifyUrl: row.verify_url,
    earnerName: row.earners?.full_name,
    courseTitle: row.course_title,
    issueDate: row.issue_date,
    expiryDate: row.expiry_date,
    status: row.status,
  }
}

const IDEMPOTENCY_KEY_RE = /^[\w.:-]{8,200}$/

async function findByIdempotencyKey(institutionId, key) {
  const { data } = await supabaseAdmin
    .from('certificates')
    .select('cert_id, pdf_url, verify_url, course_title, issue_date, expiry_date, status, earners ( full_name )')
    .eq('institution_id', institutionId)
    .eq('idempotency_key', key)
    .maybeSingle()
  return data ? toIssuedShape(data) : null
}

// Webhook body for a certificate; `by` is the partner user who acted.
function certificateEvent(certificate, actor, extra = {}) {
  return { certificate, actedBy: actor.partnerUserRef || null, ...extra }
}

// ── Issue one certificate ─────────────────────────────────────
// Validates, checks plan allowance, renders + stores + saves the cert,
// then counts it against the month. With `idempotencyKey`, a repeat of
// the same request returns the first certificate with replayed: true
// and is not issued or billed again.
export async function issueCertificate(actor, input = {}) {
  assertApproved(actor)
  const { institutionId } = actor

  const idempotencyKey = input.idempotencyKey ?? null
  if (idempotencyKey !== null && !IDEMPOTENCY_KEY_RE.test(String(idempotencyKey))) {
    throw badRequest('Idempotency-Key must be 8–200 characters of letters, digits, _ . : or -.')
  }
  if (idempotencyKey) {
    const existing = await findByIdempotencyKey(institutionId, idempotencyKey)
    if (existing) return { ...existing, replayed: true }
  }

  const missing = missingIssueFields(input)
  if (missing.length > 0) {
    throw badRequest(`Missing required fields: ${missing.join(', ')}`)
  }

  const institution = await loadInstitutionForGeneration(institutionId)
  const allowance = await assertCanIssueOne(institution, institutionId)

  let certificate
  try {
    certificate = await withBrowser((browser) =>
      generateCertificateForEarner({
        browser,
        institution,
        institutionId,
        ...pickIssueFields(input),
        cohortId: input.cohortId, // optional — link cert to a cohort
        issuedBy: issuerOf(actor),
        idempotencyKey,
      })
    )
  } catch (err) {
    if (err.code === 'IDEMPOTENT_REPLAY') {
      const existing = await findByIdempotencyKey(institutionId, idempotencyKey)
      if (existing) return { ...existing, replayed: true }
    }
    throw err
  }

  await recordIssued(institutionId, allowance, 1)
  await enqueueEvent(institutionId, 'certificate.issued', certificateEvent(certificate, actor))
  return certificate
}

// ── Read one ──────────────────────────────────────────────────
// Another school's certificate is reported as not found, not forbidden,
// so IDs from other schools can't be probed.
export async function getCertificate(actor, certId) {
  assertApproved(actor)
  if (!certId) throw badRequest('certId is required.')
  const { data, error } = await supabaseAdmin
    .from('certificates')
    .select(`${LIST_SELECT}, revocation_reason, email_error, whatsapp_error`)
    .eq('institution_id', actor.institutionId)
    .eq('cert_id', String(certId).toUpperCase())
    .maybeSingle()
  if (error) throw serverError('Failed to load certificate.', { detail: error.message })
  if (!data) throw notFound('Certificate not found.')
  return {
    certificate: {
      ...toListItem(data),
      revocationReason: data.revocation_reason,
      emailError: data.email_error,
      whatsappError: data.whatsapp_error,
    },
  }
}

// ── Issue a batch (one chunk of a CSV upload) ─────────────────
// Reuses one browser for the whole chunk. Per-row failures (validation,
// plan limit, render error) are reported in `results` rather than
// failing the whole call.
export async function issueCertificateBatch(actor, rows) {
  assertApproved(actor)
  const { institutionId } = actor

  if (!Array.isArray(rows) || rows.length === 0) {
    throw badRequest('No rows provided.')
  }
  if (rows.length > MAX_BATCH_ROWS) {
    throw badRequest(`Max ${MAX_BATCH_ROWS} rows per request.`)
  }

  const institution = await loadInstitutionForGeneration(institutionId)
  const allowance = await getAllowance(institution, institutionId)

  const results = []
  let successCount = 0

  await withBrowser(async (browser) => {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] || {}

      if (successCount >= allowance.remaining) {
        results.push({
          index: i,
          success: false,
          error: `Plan limit reached (${allowance.planTier}: ${allowance.limit}/month).`,
        })
        continue
      }

      const missing = missingIssueFields(row)
      if (missing.length > 0) {
        results.push({ index: i, success: false, error: `Missing required fields: ${missing.join(', ')}` })
        continue
      }

      try {
        const certificate = await generateCertificateForEarner({
          browser,
          institution,
          institutionId,
          ...pickIssueFields(row),
          issuedBy: issuerOf(actor),
        })
        results.push({ index: i, success: true, certificate })
        successCount++
        await enqueueEvent(institutionId, 'certificate.issued', certificateEvent(certificate, actor))
      } catch (err) {
        results.push({ index: i, success: false, error: err.message })
      }
    }
  })

  await recordIssued(institutionId, allowance, successCount)

  return {
    results,
    successCount,
    failureCount: results.length - successCount,
  }
}

// ── List / search ─────────────────────────────────────────────

// earner_id is NOT NULL on certificates, so !inner never excludes a
// legitimate row — it's required for the earner-name/email .or() filter
// below to actually constrain results (a plain left-join embed doesn't
// restrict top-level rows, only shapes the nested object per row).
const LIST_SELECT = `
  cert_id, course_title, issue_date, expiry_date, status, pdf_url, verify_url, created_at,
  email_sent, email_sent_at, whatsapp_sent, whatsapp_sent_at,
  earners!inner ( full_name, email, phone_number )
`

// Institutions cap out at 2,000 certs/month on the largest Stage-1 plan,
// so fetching-then-paginating in memory keeps this simple and correct.
const LIST_MAX_ROWS = 2000

const VALID_STATUSES = new Set(['active', 'revoked'])
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

// Normalizes loosely-typed input (query-string values, tool arguments)
// into safe filter values. Anything invalid is dropped, not rejected.
function normalizeListParams({ q, page, pageSize, status, dateFrom, dateTo } = {}) {
  const statusValue = String(status ?? '').trim().toLowerCase()
  const from = String(dateFrom ?? '').trim()
  const to = String(dateTo ?? '').trim()
  // `|| 1` / `|| 10` also catch NaN from non-numeric input.
  const pageNum = parseInt(page ?? '1', 10) || 1
  const sizeNum = parseInt(pageSize ?? '10', 10) || 10
  return {
    q: String(q ?? '').trim() || null,
    page: Math.max(1, pageNum),
    pageSize: Math.min(50, Math.max(1, sizeNum)),
    filters: {
      status: VALID_STATUSES.has(statusValue) ? statusValue : null,
      dateFrom: ISO_DATE.test(from) ? from : null,
      dateTo: ISO_DATE.test(to) ? to : null,
    },
  }
}

// Applies the status/date filters shared by every query path below. Kept
// as one function so a filter can't accidentally be added to one query
// branch (e.g. the search-by-earner path) and forgotten on another.
function applyFilters(query, { status, dateFrom, dateTo }) {
  if (status) query = query.eq('status', status)
  if (dateFrom) query = query.gte('issue_date', dateFrom)
  if (dateTo) query = query.lte('issue_date', dateTo)
  return query
}

function toListItem(c) {
  return {
    certId: c.cert_id,
    courseTitle: c.course_title,
    issueDate: c.issue_date,
    expiryDate: c.expiry_date,
    status: c.status,
    pdfUrl: c.pdf_url,
    verifyUrl: c.verify_url,
    earnerName: c.earners?.full_name,
    earnerEmail: c.earners?.email,
    earnerPhone: c.earners?.phone_number,
    emailSent: c.email_sent,
    emailSentAt: c.email_sent_at,
    whatsappSent: c.whatsapp_sent,
    whatsappSentAt: c.whatsapp_sent_at,
  }
}

// Search by earner name/email, course title or Cert ID, with
// status/date filters and pagination.
export async function listCertificates(actor, params) {
  assertApproved(actor)
  const { institutionId } = actor
  const { q, page, pageSize, filters } = normalizeListParams(params)

  let rows = []

  if (q) {
    const safeTerm = escapePostgrestValue(`%${q}%`)

    const [
      { data: byCertOrCourse, error: e1 },
      { data: byEarner, error: e2 },
    ] = await Promise.all([
      applyFilters(
        supabaseAdmin
          .from('certificates')
          .select(LIST_SELECT)
          .eq('institution_id', institutionId)
          .or(`cert_id.ilike.${safeTerm},course_title.ilike.${safeTerm}`),
        filters
      )
        .order('created_at', { ascending: false })
        .limit(LIST_MAX_ROWS),

      applyFilters(
        supabaseAdmin
          .from('certificates')
          .select(LIST_SELECT + ', institution_id')
          .eq('institution_id', institutionId)
          .or(`full_name.ilike.${safeTerm},email.ilike.${safeTerm}`, { foreignTable: 'earners' }),
        filters
      )
        .order('created_at', { ascending: false })
        .limit(LIST_MAX_ROWS),
    ])

    if (e1) throw serverError('Search failed.', { detail: e1.message })
    if (e2) throw serverError('Search failed.', { detail: e2.message })

    const merged = new Map()
    for (const cert of [...(byCertOrCourse || []), ...(byEarner || [])]) merged.set(cert.cert_id, cert)
    rows = Array.from(merged.values()).sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
  } else {
    const { data, error } = await applyFilters(
      supabaseAdmin.from('certificates').select(LIST_SELECT).eq('institution_id', institutionId),
      filters
    )
      .order('created_at', { ascending: false })
      .limit(LIST_MAX_ROWS)

    if (error) throw serverError('Failed to load certificates.', { detail: error.message })
    rows = data || []
  }

  const start = (page - 1) * pageSize
  return {
    total: rows.length,
    page,
    pageSize,
    certificates: rows.slice(start, start + pageSize).map(toListItem),
  }
}

// ── Revoke ────────────────────────────────────────────────────
export async function revokeCertificate(actor, { certId, reason } = {}) {
  assertApproved(actor)
  const { institutionId } = actor
  if (!certId) throw badRequest('certId is required.')
  const normalizedId = String(certId).toUpperCase()

  const { data: cert, error: fetchError } = await supabaseAdmin
    .from('certificates')
    .select('id, institution_id, status')
    .eq('cert_id', normalizedId)
    .single()

  if (fetchError || !cert) throw notFound('Certificate not found.')
  if (cert.institution_id !== institutionId) throw forbidden()
  if (cert.status === 'revoked') throw badRequest('Certificate is already revoked.')

  const { error: updateError } = await supabaseAdmin
    .from('certificates')
    .update({ status: 'revoked', revocation_reason: reason?.trim() || null })
    .eq('id', cert.id)

  if (updateError) {
    throw serverError('Failed to revoke certificate.', { detail: updateError.message })
  }

  await enqueueEvent(institutionId, 'certificate.revoked', {
    certificate: { certId: normalizedId, status: 'revoked', revocationReason: reason?.trim() || null },
    actedBy: actor.partnerUserRef || null,
  })
  return { success: true, certId: normalizedId, status: 'revoked' }
}

// ── Deliver (email + WhatsApp) ────────────────────────────────
export async function sendCertificate(actor, { certId } = {}) {
  assertApproved(actor)
  if (!certId) throw badRequest('certId is required.')
  const results = await distributeCertificate({ certId, institutionId: actor.institutionId, sentBy: issuerOf(actor) })
  await enqueueDeliveryEvents(actor.institutionId, String(certId).toUpperCase(), results, actor.partnerUserRef)
  return { success: true, results }
}

// One event per channel that was attempted; skipped channels say
// nothing. Shared with cohort completion.
export async function enqueueDeliveryEvents(institutionId, certId, results, actedBy = null) {
  for (const channel of ['email', 'whatsapp']) {
    const outcome = results?.[channel]
    if (outcome !== 'sent' && outcome !== 'failed') continue
    await enqueueEvent(institutionId, outcome === 'sent' ? 'certificate.delivered' : 'certificate.delivery_failed', {
      certificate: { certId },
      channel,
      error: outcome === 'failed' ? results[`${channel}Error`] || null : null,
      actedBy,
    })
  }
}

// ── Public verification ───────────────────────────────────────
// No actor: anyone holding a Cert ID (e.g. by scanning the QR code) may
// verify it. Always returns a result object; `status` is one of
// ACTIVE | EXPIRED | REVOKED | NOT_FOUND | ERROR. Callers map that to
// their own transport (the REST route uses 404 / 503 for the last two).
export async function verifyCertificate(certId) {
  if (!certId) throw badRequest('Certificate ID is required.')

  let cert, error
  try {
    ;({ data: cert, error } = await supabaseAdmin
      .from('certificates')
      .select(`
        cert_id,
        course_title,
        issue_date,
        expiry_date,
        status,
        revocation_reason,
        created_at,
        earners (
          full_name
        ),
        institutions (
          name,
          logo_url,
          partner_id,
          addons
        )
      `)
      .eq('cert_id', String(certId).toUpperCase())  // cert IDs are always uppercase
      .single())
  } catch {
    // A thrown exception (network/connectivity failure talking to
    // Supabase) is a different problem from "no such certificate" — this
    // is the page an employer scans a QR code to trust, so telling them
    // "NOT FOUND" during a transient outage is actively misleading.
    return {
      valid: false,
      status: 'ERROR',
      message: 'Temporarily unable to check this certificate. Please try again shortly.',
    }
  }

  if (error || !cert) {
    return {
      valid: false,
      status: 'NOT_FOUND',
      message: 'This certificate ID does not exist in our records.',
    }
  }

  const base = {
    certId: cert.cert_id,
    earnerName: cert.earners.full_name,
    courseTitle: cert.course_title,
    institutionName: cert.institutions.name,
    institutionLogo: cert.institutions.logo_url,
    issueDate: cert.issue_date,
    // The verify page shows only the school's brand when true.
    whiteLabel: isWhiteLabel(cert.institutions),
  }

  if (cert.expiry_date && new Date(cert.expiry_date) < new Date()) {
    return {
      valid: false,
      status: 'EXPIRED',
      ...base,
      expiryDate: cert.expiry_date,
      message: 'This certificate has expired.',
    }
  }

  if (cert.status === 'revoked') {
    return {
      valid: false,
      status: 'REVOKED',
      ...base,
      message: 'This certificate has been revoked by the issuing institution.',
    }
  }

  return {
    valid: true,
    status: 'ACTIVE',
    ...base,
    expiryDate: cert.expiry_date || null,
    issuedAt: cert.created_at,
  }
}
