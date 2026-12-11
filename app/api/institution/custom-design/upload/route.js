// ============================================================
// MARKSCERTIFY — Custom Design Upload API (paid add-on)
// File: /app/api/institution/custom-design/upload/route.js
//
// POST multipart { file }: the school's own certificate artwork
// (PNG/JPEG, up to 8MB, A4 landscape). Logic lives in
// services/designs.js. Accepts a dashboard or design-editor session.
// ============================================================

import { resolveActor } from '../../../../lib/apiAuth'
import { errorResponse } from '../../../../lib/http'
import { badRequest } from '../../../../lib/services/errors'
import { uploadDesign } from '../../../../lib/services/designs'

export async function POST(request) {
  const actor = await resolveActor(request, { editor: true })
  if (actor instanceof Response) return actor
  try {
    const formData = await request.formData().catch(() => null)
    if (!formData) throw badRequest('Expected multipart form data.')
    return Response.json(await uploadDesign(actor, formData.get('file')))
  } catch (err) {
    return errorResponse(err, 'Upload failed.', 'design-upload')
  }
}
