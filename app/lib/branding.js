// ============================================================
// MARKSCERTIFY — Who a certificate is branded by
// File: /app/lib/branding.js
//
// White-label schools show only their own brand to students, parents
// and anyone verifying: no MarksCertify watermark on the certificate,
// no MarksCertify sender, footer or sign-off on email and WhatsApp,
// and "Verified by <school>" on the verify page.
//
// A school is white-label when a partner (AbSTopiq) brought it — every
// partner school has paid for its own branding — or when a direct school
// has the `whiteLabel` add-on (the School Licence).
// ============================================================

export function isWhiteLabel(institution) {
  return Boolean(institution?.partner_id || institution?.addons?.whiteLabel)
}

const PLATFORM_FROM = process.env.RESEND_FROM || 'MarksCertify <onboarding@resend.dev>'

// "Name <addr>" or a bare address → the address.
function fromAddress(from) {
  const match = /<([^>]+)>/.exec(from)
  return (match ? match[1] : from).trim()
}

// A display name safe inside a From header: no quotes, angle brackets,
// commas or line breaks, which could break or forge the header.
export function safeDisplayName(name) {
  return String(name || '')
    .replace(/[\r\n"<>,;\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 70)
}

// The From header for certificate emails. White-label schools send in
// their own name from the platform's verified sending address; others
// keep the MarksCertify sender.
export function emailFrom(institution) {
  if (!isWhiteLabel(institution)) return PLATFORM_FROM
  const name = safeDisplayName(institution.name)
  return name ? `${name} <${fromAddress(PLATFORM_FROM)}>` : PLATFORM_FROM
}
