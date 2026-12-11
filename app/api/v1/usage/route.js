// ============================================================
// MARKSCERTIFY — Partner API: usage export
// File: /app/api/v1/usage/route.js
//
// GET ?month=YYYY-MM[&format=csv]   (partner secret)
// Defaults to the current month, Lagos time. One row per provisioned
// school with certificates issued and WhatsApp messages sent — what
// MarksCertify invoices and what the partner bills its schools.
// ============================================================

import { resolvePartner } from '../../../lib/partnerAuth'
import { errorResponse } from '../../../lib/http'
import { getUsage, usageToCsv } from '../../../lib/services/partnerAccount'

export async function GET(request) {
  const partner = await resolvePartner(request)
  if (partner instanceof Response) return partner
  const params = new URL(request.url).searchParams

  try {
    const usage = await getUsage(partner, { month: params.get('month') || undefined })
    if (params.get('format') === 'csv') {
      return new Response(usageToCsv(usage), {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="markscertify-usage-${usage.month}.csv"`,
        },
      })
    }
    return Response.json(usage)
  } catch (err) {
    return errorResponse(err, 'Failed to load usage.', 'v1-usage')
  }
}
