// ============================================================
// MARKSCERTIFY — Partner API: design editor link
// File: /app/api/v1/editor-links/route.js
//
// POST (school credential + X-Partner-User-Id of an approved school
// admin) { returnUrl?: https URL }
//   → 201 { url, expiresAt }
// Open `url` in a browser within 15 minutes; it starts a 2-hour editing
// session for that admin. The token is in the URL fragment, so it isn't
// sent to any server when the page loads.
// ============================================================

import { resolveActor } from '../../../lib/apiAuth'
import { errorResponse, readJson } from '../../../lib/http'
import { createEditorLink } from '../../../lib/services/designs'

export async function POST(request) {
  const actor = await resolveActor(request, { school: true })
  if (actor instanceof Response) return actor
  try {
    const { returnUrl } = await readJson(request)
    return Response.json(createEditorLink(actor, { returnUrl }), { status: 201 })
  } catch (err) {
    return errorResponse(err, 'Failed to create editor link.', 'v1-editor-link')
  }
}
