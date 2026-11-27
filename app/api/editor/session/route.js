// ============================================================
// MARKSCERTIFY — Design editor: start a session
// File: /app/api/editor/session/route.js
//
// POST { token: <link token from the URL fragment> }
//   → { sessionToken, expiresAt }   (2 hours)
// Called by the /design page; see lib/editorLinks.js.
// ============================================================

import { errorResponse, readJson } from '../../../lib/http'
import { startEditorSession } from '../../../lib/services/designs'
import { getClientKey, rateLimit } from '../../../lib/rateLimit'

export async function POST(request) {
  const { allowed } = rateLimit({ key: `editor-session:${getClientKey(request)}`, limit: 30, windowMs: 60_000 })
  if (!allowed) return Response.json({ error: 'Too many requests. Try again shortly.' }, { status: 429 })

  try {
    const { token } = await readJson(request)
    return Response.json(await startEditorSession(token))
  } catch (err) {
    return errorResponse(err, 'Could not open the editor.', 'editor-session')
  }
}
