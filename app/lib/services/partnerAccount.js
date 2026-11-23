// ============================================================
// MARKSCERTIFY — Partner account: usage export and webhook settings
// File: /app/lib/services/partnerAccount.js
//
// `partner` is what lib/partnerAuth.js resolvePartner returns.
// ============================================================

import { supabaseAdmin } from '../supabaseAdmin'
import { newWebhookSecret, validateWebhookUrl } from '../webhooks'
import { badRequest, serverError } from './errors'

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/

// Months run on Lagos time (UTC+1, no daylight saving), so a
// certificate issued at 00:30 on the 1st counts in the new month.
function monthRange(month) {
  const m = MONTH_RE.exec(month)
  if (!m) throw badRequest('month must be YYYY-MM.')
  const y = Number(m[1]), mo = Number(m[2])
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`
  return { from: `${month}-01T00:00:00+01:00`, to: `${next}-01T00:00:00+01:00` }
}

function currentLagosMonth() {
  return new Date(Date.now() + 3600 * 1000).toISOString().slice(0, 7)
}

// ── Usage for one month, per school ───────────────────────────
// Returns every provisioned school, including ones with no usage, so
// the partner can reconcile against its own school list.
export async function getUsage(partner, { month } = {}) {
  const period = month || currentLagosMonth()
  const { from, to } = monthRange(period)

  const [{ data: totals, error }, { data: schools, error: schoolsError }] = await Promise.all([
    supabaseAdmin.rpc('partner_usage', { p_partner_id: partner.partnerId, p_from: from, p_to: to }),
    supabaseAdmin.from('institutions').select('id, partner_school_ref, name, status').eq('partner_id', partner.partnerId),
  ])
  if (error || schoolsError) throw serverError('Failed to load usage.', { detail: (error || schoolsError).message })

  const bySchool = new Map((schools || []).map((s) => [s.id, {
    schoolId: s.partner_school_ref, name: s.name, status: s.status, certificates: 0, whatsapp: 0,
  }]))
  for (const row of totals || []) {
    const school = bySchool.get(row.institution_id)
    if (!school) continue
    if (row.kind === 'certificate') school.certificates = Number(row.total)
    if (row.kind === 'whatsapp') school.whatsapp = Number(row.total)
  }

  const rows = [...bySchool.values()].sort((a, b) => b.certificates - a.certificates || a.name.localeCompare(b.name))
  return {
    month: period,
    timezone: 'Africa/Lagos',
    from,
    to,
    totals: {
      certificates: rows.reduce((n, r) => n + r.certificates, 0),
      whatsapp: rows.reduce((n, r) => n + r.whatsapp, 0),
    },
    schools: rows,
  }
}

const csvCell = (v) => {
  const s = String(v ?? '')
  // Quote, and defuse spreadsheet formulas in school names.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(safe) || safe !== s ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function usageToCsv(usage) {
  const header = ['month', 'school_id', 'school_name', 'status', 'certificates', 'whatsapp']
  const lines = usage.schools.map((s) =>
    [usage.month, s.schoolId, s.name, s.status, s.certificates, s.whatsapp].map(csvCell).join(',')
  )
  return [header.join(','), ...lines].join('\r\n') + '\r\n'
}

// ── Webhook settings ──────────────────────────────────────────
export async function getWebhook(partner) {
  const { data, error } = await supabaseAdmin.from('partners').select('webhook_url, webhook_secret').eq('id', partner.partnerId).single()
  if (error) throw serverError('Failed to load webhook settings.', { detail: error.message })
  return { url: data.webhook_url, secretSet: Boolean(data.webhook_secret) }
}

// Sets the URL. A signing secret is created the first time, or when
// rotateSecret is true, and returned only in that response.
export async function setWebhook(partner, { url, rotateSecret = false } = {}) {
  const update = {}
  if (url === null) {
    update.webhook_url = null
  } else if (url !== undefined) {
    const problem = validateWebhookUrl(url)
    if (problem) throw badRequest(problem)
    update.webhook_url = String(url)
  }

  const current = await getWebhook(partner)
  let secret = null
  if (rotateSecret || (!current.secretSet && update.webhook_url)) {
    secret = newWebhookSecret()
    update.webhook_secret = secret
  }
  if (Object.keys(update).length === 0) throw badRequest('Send url and/or rotateSecret: true.')

  const { data, error } = await supabaseAdmin
    .from('partners')
    .update(update)
    .eq('id', partner.partnerId)
    .select('webhook_url')
    .single()
  if (error) throw serverError('Failed to save webhook settings.', { detail: error.message })
  return { url: data.webhook_url, secretSet: Boolean(secret || current.secretSet), ...(secret ? { secret } : {}) }
}
