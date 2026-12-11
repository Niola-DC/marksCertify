// ============================================================
// MARKSCERTIFY — MCP tools for partner AI assistants
// File: /app/lib/mcp/server.js
//
// Builds an MCP server whose tools call the same services as the
// /api/v1 REST API, for one already-resolved actor (a school member,
// via the school credential + X-Partner-User-Id). Every rule — teacher
// approval, admin-only actions, suspension, idempotent billing — is
// enforced by the services, not here.
//
// Tool annotations tell the assistant which tools change data:
//   readOnlyHint     safe to call freely
//   destructiveHint  revoke — clients should confirm with the teacher
//   openWorldHint    send — reaches students/parents outside the system
// ============================================================

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { ServiceError } from '../services/errors'
import {
  getCertificate,
  issueCertificate,
  listCertificates,
  revokeCertificate,
  sendCertificate,
  verifyCertificate,
} from '../services/certificates'
import { addCohortMembers, createCohort, getCohort, listCohorts, setCohortMemberStatus } from '../services/cohorts'
import { getMe, listMembers, updateMember } from '../services/members'
import { createEditorLink } from '../services/designs'

const json = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] })

// Service errors become tool errors the assistant can read and act on
// (e.g. "not approved yet"); anything unexpected stays generic.
async function run(fn) {
  try {
    return json(await fn())
  } catch (err) {
    const message = err instanceof ServiceError
      ? JSON.stringify({ error: err.message, ...err.extra })
      : 'Something went wrong. Please try again.'
    if (!(err instanceof ServiceError)) console.error('[mcp] tool failed:', err)
    return { isError: true, content: [{ type: 'text', text: message }] }
  }
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
const certId = z.string().min(3).max(64).describe('Certificate ID, e.g. KCL-2026-00042')
const text = (max) => z.string().trim().min(1).max(max)

const READ = { readOnlyHint: true, openWorldHint: false }

export function buildMcpServer(actor) {
  const server = new McpServer({ name: 'markscertify', version: '1.0.0' })

  // ── Who am I ───────────────────────────────────────────────
  server.registerTool('whoami', {
    title: 'My access',
    description: 'Shows the current teacher\'s access: whether a school administrator has approved them to issue certificates and whether they can manage other teachers. Call this first if an action is refused.',
    annotations: READ,
  }, () => run(() => getMe(actor)))

  // ── Certificates ───────────────────────────────────────────
  server.registerTool('list_certificates', {
    title: 'List certificates',
    description: 'Lists this school\'s certificates, newest first. Search by student name, email, course or certificate ID; filter by status or issue date.',
    inputSchema: {
      query: z.string().max(200).optional().describe('Search text'),
      status: z.enum(['active', 'revoked']).optional(),
      issued_from: isoDate.optional(),
      issued_to: isoDate.optional(),
      page: z.number().int().min(1).max(1000).optional(),
      page_size: z.number().int().min(1).max(50).optional(),
    },
    annotations: READ,
  }, (a) => run(() => listCertificates(actor, {
    q: a.query, status: a.status, dateFrom: a.issued_from, dateTo: a.issued_to, page: a.page, pageSize: a.page_size,
  })))

  server.registerTool('get_certificate', {
    title: 'Get a certificate',
    description: 'Gets one of this school\'s certificates with its delivery status and any revocation reason.',
    inputSchema: { cert_id: certId },
    annotations: READ,
  }, (a) => run(() => getCertificate(actor, a.cert_id)))

  server.registerTool('issue_certificate', {
    title: 'Issue a certificate',
    description: 'Issues one certificate in the school\'s design and returns its ID, PDF link and verification link. This is billed. It does not send it; use send_certificate for that. Confirm the student name and course with the teacher first. Reuse the same idempotency_key when retrying the same certificate so it is never issued twice.',
    inputSchema: {
      idempotency_key: z.string().regex(/^[\w.:-]{8,200}$/).describe('Unique per certificate you mean to issue; reuse it on retries'),
      student_name: text(200),
      course_title: text(300),
      signatory_name: text(200).describe('Name on the signature line'),
      signatory_title: text(200).describe('e.g. Principal'),
      student_email: z.string().email().max(320).optional().describe('For email delivery; use the parent\'s for under-18s'),
      student_phone: z.string().max(30).optional().describe('For WhatsApp delivery'),
      issue_date: isoDate.optional().describe('Defaults to today'),
      expiry_date: isoDate.optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (a) => run(async () => {
    const { replayed, ...certificate } = await issueCertificate(actor, {
      idempotencyKey: a.idempotency_key,
      earnerName: a.student_name,
      courseTitle: a.course_title,
      signatoryName: a.signatory_name,
      signatoryTitle: a.signatory_title,
      earnerEmail: a.student_email,
      earnerPhone: a.student_phone,
      issueDate: a.issue_date,
      expiryDate: a.expiry_date,
    })
    return replayed ? { certificate, replayed: true, note: 'Already issued for this idempotency_key; not issued again.' } : { certificate }
  }))

  server.registerTool('send_certificate', {
    title: 'Send a certificate',
    description: 'Emails the certificate to the student (and sends it by WhatsApp if a phone number is on file, which is billed). Confirm with the teacher before sending.',
    inputSchema: { cert_id: certId },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, (a) => run(async () => {
    await getCertificate(actor, a.cert_id) // another school's ID reads as not found
    return sendCertificate(actor, { certId: a.cert_id })
  }))

  server.registerTool('revoke_certificate', {
    title: 'Revoke a certificate',
    description: 'Permanently marks a certificate as revoked; its verification page will say so. Cannot be undone and is not refunded. Always confirm with the teacher first.',
    inputSchema: { cert_id: certId, reason: z.string().max(500).optional() },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, (a) => run(async () => {
    await getCertificate(actor, a.cert_id)
    return revokeCertificate(actor, { certId: a.cert_id, reason: a.reason })
  }))

  server.registerTool('verify_certificate', {
    title: 'Verify a certificate',
    description: 'Checks whether any certificate ID is genuine and currently valid, as the public verification page does.',
    inputSchema: { cert_id: certId },
    annotations: READ,
  }, (a) => run(() => verifyCertificate(a.cert_id)))

  // ── Cohorts (a class or programme) ─────────────────────────
  server.registerTool('list_cohorts', {
    title: 'List cohorts',
    description: 'Lists the school\'s cohorts (classes or programmes) with member and completion counts.',
    annotations: READ,
  }, () => run(() => listCohorts(actor)))

  server.registerTool('get_cohort', {
    title: 'Get a cohort',
    description: 'Gets a cohort with its members and their status.',
    inputSchema: { cohort_id: z.string().uuid() },
    annotations: READ,
  }, (a) => run(() => getCohort(actor, a.cohort_id)))

  server.registerTool('create_cohort', {
    title: 'Create a cohort',
    description: 'Creates a cohort; members marked completed later get a certificate for its programme automatically.',
    inputSchema: {
      name: text(200),
      program: text(300).describe('The course title printed on certificates'),
      signatory_name: text(200),
      signatory_title: text(200),
      start_date: isoDate.optional(),
      end_date: isoDate.optional(),
      completion_criteria: z.string().max(1000).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, (a) => run(() => createCohort(actor, {
    name: a.name, program: a.program, signatoryName: a.signatory_name, signatoryTitle: a.signatory_title,
    startDate: a.start_date, endDate: a.end_date, completionCriteria: a.completion_criteria,
  })))

  server.registerTool('add_cohort_members', {
    title: 'Add students to a cohort',
    description: 'Enrols students in a cohort. Re-adding someone already enrolled changes nothing.',
    inputSchema: {
      cohort_id: z.string().uuid(),
      students: z.array(z.object({
        name: text(200),
        email: z.string().email().max(320).optional(),
        phone: z.string().max(30).optional(),
      })).min(1).max(100),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (a) => run(() => addCohortMembers(actor, a.cohort_id, a.students.map((s) => ({
    earnerName: s.name, earnerEmail: s.email, earnerPhone: s.phone,
  })))))

  server.registerTool('set_cohort_member_status', {
    title: 'Update a student\'s progress',
    description: 'Sets a cohort member\'s status. Setting "completed" issues their certificate (billed) and sends it to them, once. Confirm with the teacher first.',
    inputSchema: {
      cohort_id: z.string().uuid(),
      member_id: z.string().uuid().describe('memberId from get_cohort'),
      status: z.enum(['enrolled', 'in_progress', 'completed', 'dropped']),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, (a) => run(() => setCohortMemberStatus(actor, { cohortId: a.cohort_id, memberId: a.member_id, status: a.status })))

  // ── School administrators ──────────────────────────────────
  server.registerTool('list_teachers', {
    title: 'List teachers',
    description: 'School administrators only: lists who can use certificates, including teachers waiting for approval.',
    inputSchema: { status: z.enum(['pending', 'approved', 'removed']).optional() },
    annotations: READ,
  }, (a) => run(() => listMembers(actor, { status: a.status })))

  server.registerTool('update_teacher', {
    title: 'Approve or remove a teacher',
    description: 'School administrators only: approve or remove a teacher, or change their role. Removing stops them issuing at once; their certificates stay valid. Confirm with the administrator first.',
    inputSchema: {
      user_id: z.string().min(1).max(200).describe('The teacher\'s platform user ID, from list_teachers'),
      status: z.enum(['approved', 'removed']).optional(),
      role: z.enum(['teacher', 'admin']).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, (a) => run(() => updateMember(actor, a.user_id, { status: a.status, role: a.role })))

  server.registerTool('get_design_editor_link', {
    title: 'Open the certificate design editor',
    description: 'School administrators only: returns a link, valid for 15 minutes, that opens the editor for uploading the school\'s certificate design and placing fields. Give the link to the administrator; do not open it yourself.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => run(() => createEditorLink(actor)))

  return server
}
