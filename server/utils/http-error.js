/**
 * Module: an error that knows its HTTP answer
 * Purpose: a route or service throws it, and the central error handler
 *          (server/middleware/error-handler.js) answers with its status, its
 *          sentence and its `reason`. A 4xx is a refusal the client may read
 *          (`expose`). A 5xx is a failure on this server that we named: status,
 *          sentence and `reason` go out too, never `expose`, the cause stays in
 *          the log (RFC 9457: a machine-readable kind also for a 5xx).
 *
 *          The message is the sentence the client sees: English, written by us,
 *          never the text of a foreign error (CONTRIBUTING, error contract).
 *          Pass the foreign error as `cause` so the log keeps it. The handler
 *          logs the cause's message, so a cause must not carry a secret (an
 *          upstream error that quotes a URL with a token, a password): wrap
 *          such an error in one of our own first.
 *
 *          `fields` names what a request got wrong, one `{ path, rule, reason? }`
 *          per place (server/api/validate-request.ts): place plus pointer, the
 *          schema keyword and the reason its schema names (`x-reason`), never a
 *          value of the request. The handler sends it only when it is a
 *          non-empty array.
 */

export class HttpError extends Error {
  /**
   * @param {number} status HTTP status: a 4xx refusal or a 5xx failure we named
   * @param {string} message our own sentence for the client
   * @param {{ reason?: string, cause?: unknown, fields?: { path: string, rule: string, reason?: string }[] }} [options]
   */
  constructor(status, message, { reason, cause, fields } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'HttpError';
    this.status = status;
    this.expose = Number.isInteger(status) && status >= 400 && status <= 499;
    if (reason !== undefined) this.reason = reason;
    if (fields !== undefined) this.fields = fields;
  }
}
