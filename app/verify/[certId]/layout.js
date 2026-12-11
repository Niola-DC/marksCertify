// ============================================================
// MARKSCERTIFY — Verify page metadata
// File: /app/verify/[certId]/layout.js
//
// The verify page is a client component, so its browser-tab title and
// link-preview text come from here. White-label schools are named
// without MarksCertify; everything else keeps the platform title.
// ============================================================

import { verifyCertificate } from '../../lib/services/certificates'

export async function generateMetadata({ params }) {
  const { certId } = await params
  let result = null
  try {
    result = await verifyCertificate(certId)
  } catch {
    // Bad ID or lookup failure: fall through to the neutral title.
  }

  if (result?.institutionName) {
    const title = `Certificate verification · ${result.institutionName}`
    return {
      title: result.whiteLabel ? title : `${title} · MarksCertify`,
      description: `Check that this certificate from ${result.institutionName} is genuine.`,
      robots: { index: false },
    }
  }
  return { title: 'Certificate verification', robots: { index: false } }
}

export default function VerifyLayout({ children }) {
  return children
}
