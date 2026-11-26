// @ts-check
// Server log of a payment request's life, for finding problems in the field: one line per event,
// always with the payment request and order IDs when they are known, e.g.
//   [payments] payment.recorded request=#12 order=#34 payment=6f70... amount=12000
// Internal only (the console of the server), separate from the audit log the screens show.
// Never logs card digits, authorization codes, payer details, URLs or secrets.

/**
 * @typedef {'payment_request.created'|'payment_link.created'|'payment_link.sent'|'payment_request.failed'
 *   |'webhook.received'|'webhook.signature_verified'|'webhook.signature_rejected'|'webhook.queued'
 *   |'payment.recorded'|'payment.duplicate'|'payment.unmatched'|'payment.extra'
 *   |'receipt.linked'|'receipt.not_ready'|'payment.cancelled'|'payment.expired'|'payment.refunded'} PaymentEvent
 */

/** Events that point at a problem go to the error stream. */
const WARNINGS = new Set(['payment_request.failed', 'webhook.signature_rejected', 'payment.unmatched', 'payment.extra']);

/** @param {unknown} v */
const show = (v) => {
  const s = String(v);
  return /[\s"=]/.test(s) ? JSON.stringify(s) : s;
};

/**
 * @param {PaymentEvent} event
 * @param {{ requestId?: number|null, orderId?: number|null } & Record<string, unknown>} [fields]
 */
export function paymentLog(event, { requestId, orderId, ...rest } = {}) {
  const parts = [`[payments] ${event}`];
  if (requestId) parts.push(`request=#${requestId}`);
  if (orderId) parts.push(`order=#${orderId}`);
  for (const [k, v] of Object.entries(rest)) if (v !== undefined && v !== null && v !== '') parts.push(`${k}=${show(v)}`);
  (WARNINGS.has(event) ? console.warn : console.log)(parts.join(' '));
}
