// ============================================================
// MARKSCERTIFY — Custom Design Field Positions API (paid add-on)
// File: /app/api/institution/custom-design/fields/route.js
//
// GET: the design state (entitlement, uploaded image, fields,
// live/draft). PATCH { fields, enabled? }: save positions and/or
// activate. Logic lives in services/designs.js.
//
// Accepts a dashboard session or a design-editor session (signed link
// from a partner platform; see lib/editorLinks.js).
// ============================================================

import { resolveActor } from '../../../../lib/apiAuth'
import { errorResponse, readJson } from '../../../../lib/http'
import { getDesign, saveDesign } from '../../../../lib/services/designs'

export async function GET(request) {
  const actor = await resolveActor(request, { editor: true })
  if (actor instanceof Response) return actor
  try {
    return Response.json(await getDesign(actor))
  } catch (err) {
    return errorResponse(err, 'Failed to load design.', 'design-get')
  }
}

export async function PATCH(request) {
  const actor = await resolveActor(request, { editor: true })
  if (actor instanceof Response) return actor
  try {
    return Response.json(await saveDesign(actor, await readJson(request)))
  } catch (err) {
    return errorResponse(err, 'Failed to save.', 'design-save')
  }
}
