// ============================================================
// MARKSCERTIFY — Cohort service
// File: /app/lib/services/cohorts.js
//
// Cohorts, their members, and completion-triggered issuance. Each
// function takes the resolved `actor` and plain input, and returns
// plain data or throws a ServiceError. The /api/cohorts routes are
// thin adapters over these; the planned MCP tools will reuse them.
// ============================================================

import { supabaseAdmin } from '../supabaseAdmin'
import { generateCertificateForEarner } from '../certificateGenerator'
import { distributeCertificate } from '../distributeCertificate'
import { withBrowser } from './browser'
import { loadInstitutionForGeneration, assertCanIssueOne, recordIssued } from './planUsage'
import { ServiceError, badRequest, notFound, serverError } from './errors'
import { assertApproved, issuerOf } from './access'
import { enqueueEvent } from '../webhooks'
import { enqueueDeliveryEvents } from './certificates'

const COHORT_COLUMNS =
  'id, name, program, start_date, end_date, completion_criteria, signatory_name, signatory_title, created_at'

function toCohort(c) {
  return {
    cohortId: c.id,
    name: c.name,
    program: c.program,
    startDate: c.start_date,
    endDate: c.end_date,
    completionCriteria: c.completion_criteria,
    signatoryName: c.signatory_name,
    signatoryTitle: c.signatory_title,
    createdAt: c.created_at,
  }
}

function withStats(cohort, { memberCount, completedCount, certsIssued }) {
  return {
    ...cohort,
    memberCount,
    completedCount,
    certsIssued,
    completionRate: memberCount ? Math.round((completedCount / memberCount) * 100) : 0,
  }
}

// Ownership check shared by every per-cohort operation.
async function assertCohortOwned(institutionId, cohortId) {
  const { data: existing, error } = await supabaseAdmin
    .from('cohorts')
    .select('id')
    .eq('id', cohortId)
    .eq('institution_id', institutionId)
    .single()

  if (error || !existing) throw notFound('Cohort not found.')
}

// ── List ──────────────────────────────────────────────────────
// Row counts here stay small (cohorts, not certificates), so
// computing completion rate in JS after one extra query is simpler
// and correct rather than reaching for a SQL aggregate.
export async function listCohorts(actor) {
  const { institutionId } = actor

  const { data: cohorts, error: cohortsError } = await supabaseAdmin
    .from('cohorts')
    .select(COHORT_COLUMNS)
    .eq('institution_id', institutionId)
    .order('created_at', { ascending: false })

  if (cohortsError) throw serverError('Failed to load cohorts.', { detail: cohortsError.message })

  const { data: members, error: membersError } = await supabaseAdmin
    .from('cohort_members')
    .select('cohort_id, status, cert_id')
    .eq('institution_id', institutionId)

  if (membersError) throw serverError('Failed to load cohort members.', { detail: membersError.message })

  const statsByCohort = new Map()
  for (const m of members || []) {
    const stats = statsByCohort.get(m.cohort_id) || { memberCount: 0, completedCount: 0, certsIssued: 0 }
    stats.memberCount++
    if (m.status === 'completed') stats.completedCount++
    if (m.cert_id) stats.certsIssued++
    statsByCohort.set(m.cohort_id, stats)
  }

  return {
    cohorts: (cohorts || []).map((c) =>
      withStats(toCohort(c), statsByCohort.get(c.id) || { memberCount: 0, completedCount: 0, certsIssued: 0 })
    ),
  }
}

// ── Create ────────────────────────────────────────────────────
export async function createCohort(actor, input = {}) {
  assertApproved(actor)
  const { institutionId } = actor
  const { name, program, startDate, endDate, completionCriteria, signatoryName, signatoryTitle } = input

  const missing = []
  if (!name?.trim()) missing.push('name')
  if (!program?.trim()) missing.push('program')
  if (!signatoryName?.trim()) missing.push('signatoryName')
  if (!signatoryTitle?.trim()) missing.push('signatoryTitle')
  if (missing.length > 0) throw badRequest(`Missing required fields: ${missing.join(', ')}`)

  const { data: cohort, error } = await supabaseAdmin
    .from('cohorts')
    .insert({
      institution_id: institutionId,
      name: name.trim(),
      program: program.trim(),
      start_date: startDate || null,
      end_date: endDate || null,
      completion_criteria: completionCriteria?.trim() || null,
      signatory_name: signatoryName.trim(),
      signatory_title: signatoryTitle.trim(),
    })
    .select()
    .single()

  if (error) throw serverError('Failed to create cohort.', { detail: error.message })

  return { cohort: withStats(toCohort(cohort), { memberCount: 0, completedCount: 0, certsIssued: 0 }) }
}

// ── Detail ────────────────────────────────────────────────────
function toMember(m) {
  return {
    memberId: m.id,
    status: m.status,
    completedAt: m.completed_at,
    earnerName: m.earners?.full_name,
    earnerEmail: m.earners?.email,
    earnerPhone: m.earners?.phone_number,
    certId: m.certificates?.cert_id || null,
    pdfUrl: m.certificates?.pdf_url || null,
    verifyUrl: m.certificates?.verify_url || null,
    emailSent: m.certificates?.email_sent || false,
    whatsappSent: m.certificates?.whatsapp_sent || false,
    emailError: m.certificates?.email_error || null,
    whatsappError: m.certificates?.whatsapp_error || null,
  }
}

const MEMBER_DETAIL_SELECT = `
  id, status, completed_at, created_at,
  earners ( full_name, email, phone_number ),
  certificates ( cert_id, pdf_url, verify_url, email_sent, whatsapp_sent, email_error, whatsapp_error )
`

export async function getCohort(actor, cohortId) {
  const { institutionId } = actor

  const { data: cohort, error: cohortError } = await supabaseAdmin
    .from('cohorts')
    .select(COHORT_COLUMNS)
    .eq('id', cohortId)
    .eq('institution_id', institutionId)
    .single()

  if (cohortError || !cohort) throw notFound('Cohort not found.')

  const { data: members, error: membersError } = await supabaseAdmin
    .from('cohort_members')
    .select(MEMBER_DETAIL_SELECT)
    .eq('cohort_id', cohortId)
    .order('created_at', { ascending: false })

  if (membersError) throw serverError('Failed to load members.', { detail: membersError.message })

  const memberList = (members || []).map((m) => ({ ...toMember(m), createdAt: m.created_at }))

  const completedCount = memberList.filter((m) => m.status === 'completed').length
  const certsIssued = memberList.filter((m) => m.certId).length
  const failedCount = memberList.filter((m) => m.certId && (m.emailError || m.whatsappError)).length

  return {
    cohort: toCohort(cohort),
    members: memberList,
    stats: {
      memberCount: memberList.length,
      completedCount,
      certsIssued,
      completionRate: memberList.length ? Math.round((completedCount / memberList.length) * 100) : 0,
      emailsSent: memberList.filter((m) => m.emailSent).length,
      whatsappsSent: memberList.filter((m) => m.whatsappSent).length,
      failedCount,
    },
  }
}

// ── Update ────────────────────────────────────────────────────
// Maps camelCase input keys to their cohorts table columns.
// `name`/`program`/`signatory*` are NOT NULL — if the caller includes one
// it must be non-empty; the optional fields accept '' to clear them.
const EDITABLE_COLUMNS = {
  name: 'name',
  program: 'program',
  startDate: 'start_date',
  endDate: 'end_date',
  completionCriteria: 'completion_criteria',
  signatoryName: 'signatory_name',
  signatoryTitle: 'signatory_title',
}
const REQUIRED_TEXT_KEYS = new Set(['name', 'program', 'signatoryName', 'signatoryTitle'])

// Only the keys present in `patch` are touched, so callers can send a
// partial patch or the whole form.
//
// `program` is copied onto each certificate as its course_title at
// generation time (see certificateGenerator.js), so editing it here only
// affects certs issued AFTER the edit — already-issued certificates keep
// the title they were generated with.
export async function updateCohort(actor, cohortId, patch = {}) {
  assertApproved(actor)
  const { institutionId } = actor
  await assertCohortOwned(institutionId, cohortId)

  const updates = {}
  for (const [key, column] of Object.entries(EDITABLE_COLUMNS)) {
    if (patch[key] === undefined) continue

    if (REQUIRED_TEXT_KEYS.has(key)) {
      const value = String(patch[key]).trim()
      if (!value) throw badRequest(`${key} cannot be empty.`)
      updates[column] = value
    } else if (key === 'startDate' || key === 'endDate') {
      updates[column] = patch[key] || null
    } else {
      updates[column] = patch[key]?.trim() || null
    }
  }

  if (Object.keys(updates).length === 0) throw badRequest('No fields to update.')

  const { data: cohort, error } = await supabaseAdmin
    .from('cohorts')
    .update(updates)
    .eq('id', cohortId)
    .eq('institution_id', institutionId)
    .select(COHORT_COLUMNS)
    .single()

  if (error) throw serverError('Failed to update cohort.', { detail: error.message })

  return { cohort: toCohort(cohort) }
}

// ── Delete ────────────────────────────────────────────────────
// Removes the cohort and, via ON DELETE CASCADE on
// cohort_members.cohort_id, its participant rows. Certificates already
// issued through the cohort are NOT touched — they're standalone records
// with their own verify URLs and stay valid and verifiable afterwards.
export async function deleteCohort(actor, cohortId) {
  assertApproved(actor)
  const { institutionId } = actor
  await assertCohortOwned(institutionId, cohortId)

  const { error } = await supabaseAdmin
    .from('cohorts')
    .delete()
    .eq('id', cohortId)
    .eq('institution_id', institutionId)

  if (error) throw serverError('Failed to delete cohort.', { detail: error.message })

  return { success: true }
}

// ── Add members ───────────────────────────────────────────────
export const MAX_MEMBERS_PER_REQUEST = 500

// Accepts rows from either a CSV upload or manual entry. Each row
// finds-or-creates an earner (same match-by-email logic as
// certificateGenerator.js) then enrolls them in the cohort — re-adding
// an existing member is a no-op rather than resetting their progress.
export async function addCohortMembers(actor, cohortId, rows) {
  assertApproved(actor)
  const { institutionId } = actor
  await assertCohortOwned(institutionId, cohortId)

  if (!Array.isArray(rows) || rows.length === 0) throw badRequest('No members provided.')
  if (rows.length > MAX_MEMBERS_PER_REQUEST) {
    throw badRequest(`Max ${MAX_MEMBERS_PER_REQUEST} members per request.`)
  }

  const results = []
  let addedCount = 0

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || {}
    const earnerName = row.earnerName?.trim()
    const earnerEmail = row.earnerEmail?.trim()
    const earnerPhone = row.earnerPhone?.trim()

    if (!earnerName) {
      results.push({ index: i, success: false, error: 'Missing earnerName' })
      continue
    }

    try {
      // ── Find or create the earner (mirrors certificateGenerator.js) ──
      let earnerId
      if (earnerEmail) {
        const { data: existingEarner } = await supabaseAdmin
          .from('earners')
          .select('id')
          .eq('institution_id', institutionId)
          .eq('email', earnerEmail.toLowerCase())
          .single()
        if (existingEarner) earnerId = existingEarner.id
      }

      if (!earnerId) {
        const { data: newEarner, error: earnerError } = await supabaseAdmin
          .from('earners')
          .insert({
            institution_id: institutionId,
            full_name: earnerName,
            email: earnerEmail?.toLowerCase() || null,
            phone_number: earnerPhone || null,
          })
          .select('id')
          .single()
        if (earnerError) throw new Error(earnerError.message)
        earnerId = newEarner.id
      }

      // ignoreDuplicates: re-adding an earner already in this cohort
      // leaves their existing status/cert untouched instead of resetting it.
      const { error: memberError, data: inserted } = await supabaseAdmin
        .from('cohort_members')
        .upsert(
          { cohort_id: cohortId, institution_id: institutionId, earner_id: earnerId, status: 'enrolled' },
          { onConflict: 'cohort_id,earner_id', ignoreDuplicates: true }
        )
        .select('id')

      if (memberError) throw new Error(memberError.message)

      results.push({ index: i, success: true, alreadyMember: !inserted || inserted.length === 0 })
      addedCount++
    } catch (err) {
      results.push({ index: i, success: false, error: err.message })
    }
  }

  return { results, addedCount, failureCount: results.length - addedCount }
}

// ── Member status (completion issues the certificate) ─────────
//
// Moving a member INTO 'completed' (from any other status) auto-triggers
// certificate generation and distribution — completion itself issues the
// cert, no separate "generate" click needed. Any other status change is
// a plain field update.
//
// Generation is guarded by an atomic claim (generation_claimed_at) so
// two overlapping completion triggers for the same member — a double
// click, a resumed/retried batch, a re-delivered webhook — can't both
// pass a stale check and issue duplicate certificates. A request that
// loses the race waits for the winner to finish rather than bouncing
// back a conflict, since the caller has no useful way to "retry
// shortly" on its own.

export const MEMBER_STATUSES = new Set(['enrolled', 'in_progress', 'completed', 'dropped'])

// A claim older than this is assumed abandoned (the process that held it
// crashed or got killed before it could release the claim itself) and can
// be taken over. Comfortably above observed generation time.
const CLAIM_STALE_MS = 2 * 60 * 1000
// How long we'll wait, polling, for a concurrent claim to resolve before
// giving up and telling the caller to retry later.
const CLAIM_MAX_WAIT_MS = 20 * 1000
const CLAIM_POLL_INTERVAL_MS = 1000

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// Atomically claims memberId for generation. Returns true if this call won
// the claim, false if someone else holds a live (non-stale) one or the
// member already has a cert. WHERE-clause conditions, not a read-then-write
// check, so concurrent callers can't both see "unclaimed" and both proceed.
async function tryClaim(memberId) {
  const cutoff = new Date(Date.now() - CLAIM_STALE_MS).toISOString()
  const { data, error } = await supabaseAdmin
    .from('cohort_members')
    .update({ generation_claimed_at: new Date().toISOString() })
    .eq('id', memberId)
    .is('cert_id', null)
    .or(`generation_claimed_at.is.null,generation_claimed_at.lt.${cutoff}`)
    .select('id')

  if (error) console.error('[cohort-claim] tryClaim query failed:', error)

  return Boolean(data && data.length > 0)
}

async function releaseClaim(memberId) {
  await supabaseAdmin
    .from('cohort_members')
    .update({ generation_claimed_at: null })
    .eq('id', memberId)
}

async function fetchMember(memberId) {
  const { data } = await supabaseAdmin
    .from('cohort_members')
    .select(MEMBER_DETAIL_SELECT)
    .eq('id', memberId)
    .single()
  return toMember(data)
}

// Waits for a competing claim to resolve. Returns 'already-done' if the
// other request issued the cert, 'claimed' if we took over a stale claim.
async function waitForClaim(memberId) {
  const deadline = Date.now() + CLAIM_MAX_WAIT_MS

  while (Date.now() < deadline) {
    await sleep(CLAIM_POLL_INTERVAL_MS)

    const { data: current } = await supabaseAdmin
      .from('cohort_members')
      .select('cert_id')
      .eq('id', memberId)
      .single()

    if (current?.cert_id) return 'already-done'
    if (await tryClaim(memberId)) return 'claimed'
  }

  throw new ServiceError(
    503,
    'Certificate generation is taking longer than expected for this participant. Please try again in a moment.'
  )
}

export async function setCohortMemberStatus(actor, { cohortId, memberId, status }) {
  assertApproved(actor)
  const { institutionId } = actor

  if (!MEMBER_STATUSES.has(status)) {
    throw badRequest(`status must be one of: ${[...MEMBER_STATUSES].join(', ')}`)
  }

  const { data: member, error: memberError } = await supabaseAdmin
    .from('cohort_members')
    .select(`
      id, status, cert_id, cohort_id, earner_id,
      earners ( full_name, email, phone_number ),
      cohorts ( id, program, signatory_name, signatory_title, institution_id )
    `)
    .eq('id', memberId)
    .eq('cohort_id', cohortId)
    .eq('institution_id', institutionId)
    .single()

  if (memberError || !member) throw notFound('Cohort member not found.')

  // Moving away from 'completed', or re-confirming completion for a member
  // who was already issued a cert, is a plain update — no claim needed,
  // there's nothing to generate. Returns the raw row (existing response
  // shape for this path).
  if (status !== 'completed' || member.cert_id) {
    const { data: updated, error: updateError } = await supabaseAdmin
      .from('cohort_members')
      .update({ status, completed_at: status === 'completed' ? new Date().toISOString() : null })
      .eq('id', memberId)
      .select()
      .single()

    if (updateError) throw serverError('Failed to update status.', { detail: updateError.message })
    return { member: updated }
  }

  // ── Transitioning to 'completed' — claim the row before generating ──
  if (!(await tryClaim(memberId))) {
    const outcome = await waitForClaim(memberId)
    if (outcome === 'already-done') return { member: await fetchMember(memberId) }
  }

  // ── We hold the claim — every failure from here must release it ──
  let certificate
  try {
    const institution = await loadInstitutionForGeneration(institutionId)
    const allowance = await assertCanIssueOne(institution, institutionId)

    try {
      certificate = await withBrowser((browser) =>
        generateCertificateForEarner({
          browser,
          institution,
          institutionId,
          earnerName: member.earners.full_name,
          earnerEmail: member.earners.email,
          earnerPhone: member.earners.phone_number,
          courseTitle: member.cohorts.program,
          signatoryName: member.cohorts.signatory_name,
          signatoryTitle: member.cohorts.signatory_title,
          cohortId,
          issuedBy: issuerOf(actor),
          existingEarnerId: member.earner_id,
          cohortMemberId: memberId,
        })
      )
    } catch (err) {
      throw serverError('Certificate generation failed.', { detail: err.message })
    }

    await recordIssued(institutionId, allowance, 1)
  } catch (err) {
    await releaseClaim(memberId)
    if (err instanceof ServiceError) throw err
    throw serverError('Certificate generation failed.', { detail: err.message })
  }

  // generateCertificateForEarner already updated cohort_members
  // (status -> completed, cert_id, completed_at) as a side effect —
  // cert_id now being set is itself what keeps the claim from ever being
  // re-taken, so there's nothing left to release here.
  const actedBy = actor.partnerUserRef || null
  await enqueueEvent(institutionId, 'certificate.issued', { certificate, actedBy, cohortId })

  let distribution = null
  try {
    distribution = await distributeCertificate({ certId: certificate.certId, institutionId, sentBy: issuerOf(actor) })
  } catch (err) {
    console.error('[cohort-complete] Distribution failed:', err)
    distribution = { email: 'failed', whatsapp: 'failed', error: err.message }
  }
  await enqueueDeliveryEvents(institutionId, certificate.certId, distribution, actedBy)

  return {
    member: await fetchMember(memberId),
    certificate,
    distribution,
  }
}
