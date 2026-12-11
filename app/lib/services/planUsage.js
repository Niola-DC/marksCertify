// ============================================================
// MARKSCERTIFY — Plan allowance (monthly certificate limits)
// File: /app/lib/services/planUsage.js
//
// Single home for the plan limits and the monthly-counter logic that
// used to be copied into generate, batch, cohort-member and stats
// routes. Behaviour is unchanged from those copies:
//
//   - the counter resets once a calendar month has passed since
//     billing_cycle_start
//   - the check is read-then-write, so two concurrent requests can
//     both pass it (known issue — the credit ledger planned for the
//     next phase replaces this with an atomic reserve/capture)
// ============================================================

import { supabaseAdmin } from '../supabaseAdmin'
import { ServiceError } from './errors'
import { isMissingColumnError } from '../templateOptions'

export const PLAN_LIMITS = {
  starter: 50,
  growth: 500,
  scale: 2000,
  enterprise: Infinity,
}

export function planLimitFor(planTier) {
  return PLAN_LIMITS[planTier]
}

// Everything generateCertificateForEarner and the allowance check need
// from the institution row.
export const GENERATION_INSTITUTION_COLUMNS =
  'name, logo_url, signature_url, plan_tier, certs_issued_this_month, billing_cycle_start, template_config, custom_design_url, custom_design_fields, custom_design_enabled'

// Added by migration 0008. Read when present; until it is applied every
// institution behaves as a direct (non-partner, active, MC-) school.
const PARTNER_COLUMNS = 'partner_id, status, cert_prefix, addons'

export async function loadInstitutionForGeneration(institutionId) {
  let result = await supabaseAdmin
    .from('institutions')
    .select(`${GENERATION_INSTITUTION_COLUMNS}, ${PARTNER_COLUMNS}`)
    .eq('id', institutionId)
    .single()

  if (isMissingColumnError(result.error)) {
    result = await supabaseAdmin
      .from('institutions')
      .select(GENERATION_INSTITUTION_COLUMNS)
      .eq('id', institutionId)
      .single()
  }

  const { data: institution, error } = result
  if (error || !institution) throw new ServiceError(404, 'Institution not found.')
  if (institution.status === 'suspended') {
    throw new ServiceError(402, 'This school is suspended. Contact your platform to restore access.', { code: 'SCHOOL_SUSPENDED' })
  }
  return institution
}

// Resets the monthly counter if the billing cycle has rolled over and
// returns where the institution stands this month. Partner schools have
// no cap: their platform is billed for usage instead.
export async function getAllowance(institution, institutionId) {
  if (institution.partner_id) {
    return { planTier: 'partner', limit: Infinity, used: institution.certs_issued_this_month, remaining: Infinity }
  }

  const cycleStart = new Date(institution.billing_cycle_start)
  const today = new Date()
  const monthsElapsed = (today.getFullYear() - cycleStart.getFullYear()) * 12
                      + (today.getMonth() - cycleStart.getMonth())

  let used = institution.certs_issued_this_month
  if (monthsElapsed >= 1) {
    await supabaseAdmin
      .from('institutions')
      .update({ certs_issued_this_month: 0, billing_cycle_start: today.toISOString().split('T')[0] })
      .eq('id', institutionId)
    used = 0
  }

  const limit = planLimitFor(institution.plan_tier)
  const remaining = limit === Infinity ? Infinity : Math.max(0, limit - used)
  return { planTier: institution.plan_tier, limit, used, remaining }
}

export function planLimitError({ planTier, limit }) {
  return new ServiceError(
    402,
    `You have reached your ${planTier} plan limit of ${limit} certificates this month.`,
    { code: 'PLAN_LIMIT_REACHED', upgradeUrl: '/dashboard/billing' }
  )
}

// Throws PLAN_LIMIT_REACHED when there's no allowance left for one more.
export async function assertCanIssueOne(institution, institutionId) {
  const allowance = await getAllowance(institution, institutionId)
  if (allowance.remaining < 1) throw planLimitError(allowance)
  return allowance
}

export async function recordIssued(institutionId, allowance, count) {
  if (count <= 0) return
  await supabaseAdmin
    .from('institutions')
    .update({ certs_issued_this_month: allowance.used + count })
    .eq('id', institutionId)
}
