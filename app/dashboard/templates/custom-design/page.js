// ============================================================
// MARKSCERTIFY — Custom Design Editor (dashboard)
// File: /app/dashboard/templates/custom-design/page.js
//
// The editor itself is app/components/CustomDesignEditor.js, shared
// with the hosted editor partner schools open at /design.
// ============================================================

'use client'

import { useSessionContext } from '../../SessionContext'
import CustomDesignEditor from '../../../components/CustomDesignEditor'

export default function CustomDesignPage() {
  const { session } = useSessionContext()
  return <CustomDesignEditor authToken={session.access_token} backHref="/dashboard/templates" backLabel="← Back to Templates" />
}
