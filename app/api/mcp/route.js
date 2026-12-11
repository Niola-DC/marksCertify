// ============================================================
// MARKSCERTIFY — MCP endpoint for partner AI assistants
// File: /app/api/mcp/route.js
//
// Streamable HTTP, stateless: every POST is a complete JSON-RPC
// exchange answered with JSON (no sessions, no server-sent streams), so
// it runs on any number of serverless instances.
//
// Auth is the same as /api/v1:
//   Authorization: Bearer <school credential, mcsk_…>
//   X-Partner-User-Id: <the teacher's partner user ID>
// The actor's channel is '<partner>-mcp' (e.g. 'abstopiq-mcp').
// Tools are defined in lib/mcp/server.js.
// ============================================================

import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { resolveActor } from '../../lib/apiAuth'
import { scheduleWebhookDispatch } from '../../lib/http'
import { buildMcpServer } from '../../lib/mcp/server'

// Issuing renders a PDF; give a tool call room to finish.
export const maxDuration = 60

export async function POST(request) {
  const actor = await resolveActor(request, { school: true, channelSuffix: 'mcp' })
  if (actor instanceof Response) return actor

  const server = buildMcpServer(actor)
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true,
  })
  try {
    await server.connect(transport)
    const response = await transport.handleRequest(request)
    scheduleWebhookDispatch() // tools may have queued partner updates
    return response
  } finally {
    // The JSON response is complete; nothing stays open per request.
    await transport.close().catch(() => {})
    await server.close().catch(() => {})
  }
}

// Stateless: no server-initiated streams to open and no session to end.
const notAllowed = () =>
  Response.json(
    { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null },
    { status: 405, headers: { Allow: 'POST' } }
  )
export const GET = notAllowed
export const DELETE = notAllowed
