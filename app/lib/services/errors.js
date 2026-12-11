// ============================================================
// MARKSCERTIFY — Service errors
// File: /app/lib/services/errors.js
//
// Services never build HTTP responses — they return plain data or
// throw a ServiceError. Each caller decides how to surface it: the
// REST routes turn it into a JSON response (see lib/http.js), and the
// MCP tools (planned) will turn it into a tool error.
//
// `status` is an HTTP-style code because it's the most widely
// understood vocabulary for "not found / forbidden / invalid input",
// not because services know about HTTP. `extra` is merged into the
// error body (e.g. { detail, code, upgradeUrl }).
// ============================================================

export class ServiceError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.name = 'ServiceError'
    this.status = status
    this.extra = extra
  }
}

export const badRequest = (message, extra) => new ServiceError(400, message, extra)
export const forbidden = (message = 'Forbidden.', extra) => new ServiceError(403, message, extra)
export const notFound = (message, extra) => new ServiceError(404, message, extra)
export const serverError = (message, extra) => new ServiceError(500, message, extra)
