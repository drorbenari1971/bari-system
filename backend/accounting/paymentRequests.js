// @ts-check
// Payment requests ("שלח בקשת תשלום"): an order collected online through the provider's payment page.
//
// The provider (Morning) collects the money and issues the receipt; this service only follows it:
//   1. requestPayment: the same order steps as a receipt (orders.prepareOrder, orders.ensureClientCard),
//      then a payment page. The order waits in 'awaiting_payment', so no receipt is issued for it here.
//   2. recordPayment: the provider's signed payment notice (webhook payment/received, through the
//      existing receiver and queue) marks the request and the order paid, with the transaction IDs.
//   3. linkPaymentDocument (queued job): finds the receipt the provider issued for that payment.
// Cancelled or expired requests send the order back to 'failed', to be paid another way. A receipt the
// provider later cancels (refund) marks the request 'refunded'.
// Shared by the owner's order form and, later, the customer's own form: both call requestPayment.
import './schema.js'; // tables must exist before statements are prepared
import crypto from 'node:crypto';
import { db, nowIso } from '../db.js';
import { prepareOrder, ensureClientCard, getRow as getOrderRow, setStatus as setOrderStatus, orderView } from './orders.js';
import { requireOnlineMethod, getMethod } from './paymentMethods.js';
import { upsertDocument } from './documentStore.js';
import { getConnection } from './connections.js';
import { getProvider } from './providers/index.js';
import { isEnabled } from './flags.js';
import { registerHandler, kick } from './worker.js';
import * as queue from './queue.js';
import { AccountingError } from './errors.js';
import { tx } from './tx.js';
import * as audit from './audit.js';
import { paymentLog } from './paymentLog.js';

/**
 * @typedef {'creating'|'pending'|'paid'|'failed'|'cancelled'|'refunded'} PaymentStatus
 * @typedef {Object} PaymentTransaction
 * @property {string} id
 * @property {string} gateway
 * @property {string} gatewayTransactionId
 * @property {number} total          agorot
 * @property {number|null} installments
 * @property {string} type           e.g. credit-card
 * @property {string|null} createdAt ISO
 * @typedef {Object} ProviderPayment  a payment notice in canonical form (providers/morning/mapper.toCanonicalPayment)
 * @property {string} providerPaymentId
 * @property {string|null} ref
 * @property {number} total          agorot
 * @property {string} paidAt         ISO
 * @property {string} channel
 * @property {PaymentTransaction[]} transactions
 * @typedef {Object} PaymentRequestView
 * @property {number} id
 * @property {number} orderId
 * @property {PaymentStatus} status
 * @property {string} method
 * @property {string} methodLabel
 * @property {number} amount
 * @property {string|null} url
 * @property {string|null} emailedTo
 * @property {number|null} paidAmount
 * @property {string|null} paidAt
 * @property {PaymentTransaction[]} transactions
 * @property {string|null} documentNumber
 * @property {string|null} pdfUrl
 * @property {string|null} note
 * @property {string|null} error
 * @property {string} expiresAt
 * @property {string} createdAt
 * @property {string} customerName
 */

export const REQUEST_TTL_DAYS = 7;
/** A receipt counts as the payment's when it was created from this long before the request on. */
const RECEIPT_MATCH_WINDOW_MS = 10 * 60_000;
const DOCUMENT_JOB_ATTEMPTS = 8; // with the queue's backoff: about three hours of looking
const DAY_MS = 86_400_000;

// Injectable provider dependencies (fetch, sleep), for tests.
/** @type {object} */
let providerDeps = {};
export const setPaymentDeps = (deps = {}) => { providerDeps = deps; };

const newRef = () => `bpr_${crypto.randomBytes(24).toString('base64url')}`;
/** The calendar day of a moment in Israel (Morning dates its documents by the Israeli day). */
const israelDay = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(iso));

const getRequest = (id) => db.prepare('SELECT * FROM acc_payment_requests WHERE id = ?').get(id);
const byRef = (connectionId, ref) => db.prepare('SELECT * FROM acc_payment_requests WHERE connection_id = ? AND public_ref = ?').get(connectionId, ref);
const byProviderPayment = (connectionId, id) => db.prepare('SELECT * FROM acc_payment_requests WHERE connection_id = ? AND provider_payment_id = ?').get(connectionId, id);

/** @returns {PaymentRequestView|null} */
export function paymentView(r) {
  if (!r) return null;
  const order = getOrderRow(r.order_id);
  return {
    id: r.id, orderId: r.order_id, status: r.status, method: r.method, methodLabel: getMethod(r.method)?.label ?? r.method,
    amount: r.amount, url: r.status === 'pending' ? r.url : null, emailedTo: r.emailed_to,
    paidAmount: r.paid_amount, paidAt: r.paid_at, transactions: JSON.parse(r.transactions),
    documentNumber: r.document_number, pdfUrl: r.pdf_url, note: r.note, error: r.error,
    expiresAt: r.expires_at, createdAt: r.created_at, customerName: order?.customer_name ?? '',
  };
}

/** Updates a request's fields, with its audit entry in the same transaction. */
function setRequest(id, fields, auditEntry) {
  const keys = Object.keys(fields);
  tx(() => {
    db.prepare(`UPDATE acc_payment_requests SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => fields[k]), nowIso(), id);
    if (auditEntry) audit.record({ source: 'manual', entityType: 'payment_request', entityId: id, ...auditEntry });
  });
}

const appendNote = (current, note) => (current ? `${current} ${note}` : note);

/** Pending requests past their expiry are closed; their orders can be completed another way. */
export function expireStale(now = new Date()) {
  const stale = db.prepare("SELECT * FROM acc_payment_requests WHERE status = 'pending' AND expires_at <= ?").all(now.toISOString());
  for (const r of stale) {
    setRequest(r.id, { status: 'cancelled', cancelled_at: nowIso(), note: appendNote(r.note, 'פג התוקף של בקשת התשלום.') }, { source: 'system', action: 'payment.expired' });
    setOrderStatus(r.order_id, { status: 'failed', error: 'בקשת התשלום פגה. אפשר לשלוח בקשה חדשה או להפיק קבלה.' });
    paymentLog('payment.expired', { requestId: r.id, orderId: r.order_id });
  }
  return stale.length;
}

/** A paid request whose receipt the provider has since cancelled (synced as cancelled) was refunded. */
export function refreshRefunds() {
  const refunded = db.prepare(`
    SELECT p.* FROM acc_payment_requests p
    JOIN acc_documents d ON d.connection_id = p.connection_id AND d.external_id = p.document_external_id
    WHERE p.status = 'paid' AND d.status IN ('cancelled', 'cancelling')
  `).all();
  for (const r of refunded) {
    setRequest(r.id, { status: 'refunded' }, { source: 'system', action: 'payment.refunded', after: { documentNumber: r.document_number } });
    paymentLog('payment.refunded', { requestId: r.id, orderId: r.order_id, receipt: r.document_number });
  }
  return refunded.length;
}

/** Brings the derived states up to date before anything reads them. */
function refresh() {
  expireStale();
  refreshRefunds();
}

function requireCollection(connectionId) {
  if (!isEnabled('paymentRequests')) {
    throw new AccountingError('הגבייה דרך Morning כבויה. מפעילים אותה בלשונית "סנכרון והגדרות".', { code: 'conflict', status: 409 });
  }
  const conn = getConnection(connectionId);
  if (!conn) throw new AccountingError('החיבור לא נמצא', { code: 'not_found', status: 404 });
  const provider = getProvider(conn.provider);
  if (!provider.capabilities.collectsPayments) throw new AccountingError('הספק לא תומך בגבייה', { code: 'validation' });
  return { conn, provider };
}

/** A Hebrew explanation for a refused payment page, with the most likely cause. */
function refusalMessage(err, methodLabel) {
  if (err.code === 'network' || err.code === 'server_error') return err.message;
  return `${err.message} ודאו שיש מסוף סליקה פעיל ב-Morning (הגדרות ← סליקה ותשלומים) ושהוא תומך ב-${methodLabel}.`;
}

/**
 * Creates the order (or continues it) and a payment page for it at the provider.
 * Repeating the same order key returns the same order and its latest request: no second page.
 * @param {number} connectionId
 * @param {string} orderKey
 * @param {object} input   the order form (customer, lines, receipt); payment fields are not needed
 * @param {{ method: string, sendEmail?: boolean }} options  sendEmail: the provider emails the link to the customer
 * @returns {Promise<{ order: object, payment: PaymentRequestView|null }>}
 */
export async function requestPayment(connectionId, orderKey, input, { method, sendEmail = false }) {
  const { conn, provider } = requireCollection(connectionId);
  const m = requireOnlineMethod(provider, conn.settings, method);
  refresh();

  const prepared = prepareOrder(conn.id, orderKey, { ...input, receipt: { ...input?.receipt, sendEmail: false } }, { paymentMethod: m.id });
  if (prepared.finalView) return { order: prepared.finalView, payment: latestForOrder(prepared.row.id) };
  const failed = await ensureClientCard(prepared);
  if (failed) return { order: failed, payment: null };
  const { row, order } = prepared;
  const emails = sendEmail && order.customer.email ? [order.customer.email] : [];

  // Saved before the provider call: the order is now being collected, so no receipt is issued for it.
  const ref = newRef();
  const requestId = tx(() => {
    const id = Number(db.prepare(`
      INSERT INTO acc_payment_requests (public_ref, order_id, connection_id, method, amount, emailed_to, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(ref, row.id, conn.id, m.id, order.total, emails[0] ?? null, new Date(Date.now() + REQUEST_TTL_DAYS * DAY_MS).toISOString()).lastInsertRowid);
    setOrderStatus(row.id, { status: 'awaiting_payment', error: null, data: JSON.stringify(order) });
    audit.record({ source: 'manual', action: 'payment.requested', entityType: 'payment_request', entityId: id, after: { orderId: row.id, method: m.id, amount: order.total, name: order.customer.name, emailed: emails.length > 0 } });
    return id;
  });
  paymentLog('payment_request.created', { requestId, orderId: row.id, method: m.id, amount: order.total, customer: order.customer.customerId ? `#${order.customer.customerId}` : null });

  try {
    const page = await provider.createPaymentForm(conn, order, { group: m.providerGroup, ref, emails }, providerDeps);
    setRequest(requestId, { status: 'pending', url: page.url }, { action: 'payment.page_created' });
    paymentLog('payment_link.created', { requestId, orderId: row.id, emailedByProvider: emails.length > 0 });
    if (emails.length) paymentLog('payment_link.sent', { requestId, orderId: row.id, channel: 'email_by_provider' });
  } catch (err) {
    if (!(err instanceof AccountingError)) throw err;
    const error = err.uncertain
      ? `לא ידוע אם Morning יצרה דף תשלום (${err.message}). אם יגיע תשלום, הוא יירשם להזמנה הזו. בדקו ב-Morning לפני שליחת בקשה נוספת.`
      : refusalMessage(err, m.label);
    setRequest(requestId, { status: 'failed', error }, { action: 'payment.page_failed', after: { error: err.message, uncertain: !!err.uncertain } });
    setOrderStatus(row.id, { status: 'failed', error }, { action: 'order.failed', after: { step: 'payment_request', error: err.message } });
    paymentLog('payment_request.failed', { requestId, orderId: row.id, code: err.code, uncertain: !!err.uncertain, error: err.message });
  }
  return { order: orderView(getOrderRow(row.id)), payment: paymentView(getRequest(requestId)) };
}

/**
 * Cancels a pending request here. The provider's page stays open (it cannot be closed through the
 * API), so a payment that still arrives is recorded, with a note.
 */
export function cancelPaymentRequest(id) {
  refresh();
  const r = getRequest(Number(id));
  if (!r) throw new AccountingError('בקשת התשלום לא נמצאה', { code: 'not_found', status: 404 });
  if (r.status !== 'pending') throw new AccountingError('אפשר לבטל רק בקשה שממתינה לתשלום', { code: 'conflict', status: 409 });
  setRequest(r.id, { status: 'cancelled', cancelled_at: nowIso() }, { action: 'payment.cancelled' });
  setOrderStatus(r.order_id, { status: 'failed', error: 'בקשת התשלום בוטלה. אפשר לשלוח בקשה חדשה או להפיק קבלה.' });
  paymentLog('payment.cancelled', { requestId: r.id, orderId: r.order_id });
  return paymentView(getRequest(r.id));
}

/** How the owner sent the link from the screen; the provider's own email is recorded when it is asked for. */
export const SHARE_CHANNELS = ['copy', 'whatsapp'];

/**
 * Records that the owner sent a pending request's link (copied it, or opened WhatsApp with it).
 * @param {number} id
 * @param {string} channel  one of SHARE_CHANNELS
 */
export function markLinkSent(id, channel) {
  if (!SHARE_CHANNELS.includes(channel)) throw new AccountingError('ערוץ שליחה לא מוכר', { code: 'validation' });
  const r = getRequest(Number(id));
  if (!r) throw new AccountingError('בקשת התשלום לא נמצאה', { code: 'not_found', status: 404 });
  audit.record({ source: 'manual', action: 'payment.link_sent', entityType: 'payment_request', entityId: r.id, after: { channel } });
  paymentLog('payment_link.sent', { requestId: r.id, orderId: r.order_id, channel });
  return { ok: true };
}

/**
 * Records a payment notice from the provider. Idempotent: the same payment twice is recorded once.
 * @param {number} connectionId
 * @param {ProviderPayment} payment
 * @param {{ source: string, jobId?: number|null }} ctx
 * @returns {'recorded'|'duplicate'|'unmatched'|'extra'}
 */
export function recordPayment(connectionId, payment, { source, jobId = null }) {
  const seen = byProviderPayment(connectionId, payment.providerPaymentId);
  if (seen) {
    paymentLog('payment.duplicate', { requestId: seen.id, orderId: seen.order_id, payment: payment.providerPaymentId, job: jobId });
    return 'duplicate';
  }
  const r = payment.ref ? byRef(connectionId, payment.ref) : null;
  const base = { source, jobId, entityType: 'payment_request' };
  if (!r) {
    // Not ours (e.g. a sale page in Morning), or a reference we never issued: kept in the log only.
    audit.record({ ...base, action: 'payment.unmatched', entityId: payment.providerPaymentId, externalId: payment.providerPaymentId, after: { total: payment.total, channel: payment.channel, transactions: payment.transactions.map((t) => t.id) } });
    paymentLog('payment.unmatched', { payment: payment.providerPaymentId, amount: payment.total, channel: payment.channel, hasRef: !!payment.ref, job: jobId });
    return 'unmatched';
  }
  if (r.status === 'paid' || r.status === 'refunded') {
    const note = appendNote(r.note, `התקבל תשלום נוסף לאותה בקשה (${payment.total / 100} ₪, מזהה ${payment.providerPaymentId}). בדקו ב-Morning אם צריך להחזיר כסף.`);
    setRequest(r.id, { note }, { ...base, action: 'payment.extra', externalId: payment.providerPaymentId, after: { total: payment.total } });
    paymentLog('payment.extra', { requestId: r.id, orderId: r.order_id, payment: payment.providerPaymentId, amount: payment.total, job: jobId });
    return 'extra';
  }

  const notes = [];
  if (payment.total !== r.amount) notes.push(`הסכום ששולם (${payment.total / 100} ₪) שונה מסכום ההזמנה (${r.amount / 100} ₪).`);
  if (r.status === 'cancelled') notes.push('התשלום הגיע אחרי שהבקשה בוטלה או פגה.');
  if (r.status === 'failed') notes.push('התשלום הגיע לבקשה שנרשמה כנכשלה.');
  tx(() => {
    setRequest(r.id, {
      status: 'paid', provider_payment_id: payment.providerPaymentId, transactions: JSON.stringify(payment.transactions),
      paid_amount: payment.total, paid_at: payment.paidAt, error: null, note: notes.reduce(appendNote, r.note ?? '') || null,
    }, { ...base, action: 'payment.received', externalId: payment.providerPaymentId, after: { total: payment.total, transactions: payment.transactions.map((t) => t.id), notes } });
    setOrderStatus(r.order_id, { status: 'paid', error: null });
    queue.enqueue({ type: 'payment_document', source, connectionId, payload: { requestId: r.id }, dedupeKey: `payment_document:${r.id}`, maxAttempts: DOCUMENT_JOB_ATTEMPTS });
  });
  kick();
  paymentLog('payment.recorded', {
    requestId: r.id, orderId: r.order_id, payment: payment.providerPaymentId, amount: payment.total, expected: r.amount,
    transactions: payment.transactions.map((t) => t.id).join(','), previousStatus: r.status, job: jobId,
  });
  return 'recorded';
}

/**
 * Finds the receipt the provider issued for a paid request (same client, Israeli day, amount; created
 * since the request; not linked to anything else) and links it to the request and the order.
 * Throws a retryable error while the provider has not issued it yet.
 */
export async function linkPaymentDocument(requestId) {
  const r = getRequest(Number(requestId));
  if (!r || r.document_external_id || !['paid', 'refunded'].includes(r.status)) return { linked: false };
  const order = getOrderRow(r.order_id);
  const conn = getConnection(r.connection_id);
  if (!conn || !order?.customer_external_id) return { linked: false };
  const provider = getProvider(conn.provider);
  const since = Date.parse(r.created_at) - RECEIPT_MATCH_WINDOW_MS;
  const days = [...new Set([israelDay(r.paid_at), israelDay(new Date(Date.parse(r.paid_at) - DAY_MS).toISOString())])];
  const taken = db.prepare(`
    SELECT 1 FROM acc_payment_requests WHERE connection_id = ? AND document_external_id = ?
    UNION SELECT 1 FROM acc_orders WHERE connection_id = ? AND document_external_id = ?
  `);
  for (const date of days) {
    const found = (await provider.findReceipts(conn, { clientId: order.customer_external_id, date }, providerDeps))
      .filter((d) => d.kind === 'receipt' && d.totals.gross === r.paid_amount && (!d.createdAt || Date.parse(d.createdAt) >= since))
      .filter((d) => !taken.get(conn.id, d.externalId, conn.id, d.externalId))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const doc = found[0];
    if (!doc) continue;
    tx(() => {
      setRequest(r.id, { document_external_id: doc.externalId, document_number: doc.number, pdf_url: doc.pdfUrl || null }, { source: 'system', action: 'payment.receipt_linked', externalId: doc.externalId, after: { number: doc.number } });
      setOrderStatus(order.id, { document_external_id: doc.externalId, document_number: doc.number, pdf_url: doc.pdfUrl || null, issued_at: nowIso() });
      upsertDocument(conn.id, doc, { source: 'system' });
    });
    paymentLog('receipt.linked', { requestId: r.id, orderId: order.id, receipt: doc.number, document: doc.externalId });
    return { linked: true, number: doc.number };
  }
  paymentLog('receipt.not_ready', { requestId: r.id, orderId: order.id, days: days.join(','), amount: r.paid_amount });
  throw new AccountingError('הקבלה של התשלום עוד לא נמצאה ב-Morning', { code: 'not_ready', retryable: true });
}

registerHandler('payment_received', async (job) => ({ result: recordPayment(job.connection_id, job.payload.data, { source: job.source, jobId: job.id }) }));
registerHandler('payment_document', async (job) => linkPaymentDocument(job.payload.requestId));

/** @returns {PaymentRequestView|null} the order's most recent request */
export function latestForOrder(orderId) {
  return paymentView(db.prepare('SELECT * FROM acc_payment_requests WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(orderId));
}

/** @returns {PaymentRequestView} */
export function getPaymentRequest(id) {
  refresh();
  const r = getRequest(Number(id));
  if (!r) throw new AccountingError('בקשת התשלום לא נמצאה', { code: 'not_found', status: 404 });
  return /** @type {PaymentRequestView} */ (paymentView(r));
}

/**
 * Requests for the screens, newest first.
 * @param {{ status?: string, attention?: boolean, limit?: number }} [filter]
 *   attention: pending, or paid with a note or without a linked receipt
 */
export function listPaymentRequests({ status, attention = false, limit = 50 } = {}) {
  refresh();
  const size = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const where = attention
    ? "WHERE status = 'pending' OR (status = 'paid' AND (note IS NOT NULL AND note <> '' OR document_external_id IS NULL))"
    : status ? 'WHERE status = ?' : '';
  const args = !attention && status ? [status] : [];
  return db.prepare(`SELECT * FROM acc_payment_requests ${where} ORDER BY id DESC LIMIT ?`).all(...args, size).map(paymentView);
}

