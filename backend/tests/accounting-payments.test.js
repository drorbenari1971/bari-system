// "שלח בקשת תשלום": an order collected through Morning's payment page. A fake Morning records every
// call; payment notices arrive as real signed webhooks through the existing receiver and queue.
// Data is fictional. Tests run in order and share state.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { isolate, fakeFetch, noSleep } from './helpers.js';

const cleanup = isolate();
const { db } = await import('../db.js');
const connections = await import('../accounting/connections.js');
const queue = await import('../accounting/queue.js');
const worker = await import('../accounting/worker.js');
const flags = await import('../accounting/flags.js');
const config = await import('../accounting/webhookConfig.js');
const receiver = await import('../accounting/webhookReceiver.js');
const orders = await import('../accounting/orders.js');
const payments = await import('../accounting/paymentRequests.js');
const { methodsFor, PAYMENT_METHODS } = await import('../accounting/paymentMethods.js');
const { upsertDocument } = await import('../accounting/documentStore.js');
const { toCanonicalDocument } = await import('../accounting/providers/morning/mapper.js');
const morning = (await import('../accounting/providers/morning/index.js')).default;
const router = (await import('../routes/accounting.js')).default;

// ---- fake Morning
const state = { clients: [], documents: [], forms: [], formReply: null, n: 0 };
const api = fakeFetch((c) => {
  if (c.url.includes('oauth')) return { body: { accessToken: 't', expiresAt: Math.floor(Date.now() / 1000) + 3600 } };
  const path = c.url.split('/api/v1')[1];
  if (path === '/clients' && c.method === 'POST') {
    const created = { id: `cl-${++state.n}`, ...c.body, emails: c.body.emails ?? [], creationDate: 1_800_000_000, lastUpdateDate: 1_800_000_000 };
    state.clients.push(created);
    return { status: 201, body: created };
  }
  if (path === '/payments/form') {
    state.forms.push(c.body);
    const reply = state.formReply; state.formReply = null;
    if (reply === 'lost') return { status: 503, body: {} };
    if (reply === 'no_terminal') return { status: 201, body: { success: false, errorCode: 2501, errorDescription: 'לא הוגדר מסוף סליקה' } };
    return { status: 201, body: { success: true, errorCode: 0, url: `https://pay.example.test/${state.forms.length}` } };
  }
  if (path === '/documents/search') return { body: { total: 1, pages: 1, items: state.documents.filter((d) => d.client.id === c.body.clientId && d.documentDate === c.body.fromDate) } };
  return { status: 404, body: {} };
});
const deps = { fetch: api, sleep: noSleep };
orders.setOrderDeps(deps);
payments.setPaymentDeps(deps);
const formCalls = () => api.calls.filter((c) => c.url.endsWith('/payments/form'));

const conn = connections.createConnection({ provider: 'morning', environment: 'sandbox', credentials: { clientId: 'id', clientSecret: 's' } });
db.prepare("UPDATE acc_connections SET status = 'ok' WHERE id = ?").run(conn.id);
const { secret, path: hookPath } = config.createSecret(conn.id);
flags.setFlag('webhooks', true);

const hookServer = receiver.createReceiver();
await new Promise((r) => hookServer.listen(0, '127.0.0.1', r));
const hookBase = `http://127.0.0.1:${hookServer.address().port}`;
const app = express();
app.use(express.json());
app.use('/api/accounting', router);
const appServer = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${appServer.address().port}/api/accounting`;
after(async () => {
  await new Promise((r) => hookServer.close(r));
  await new Promise((r) => appServer.close(r));
  await cleanup();
});

const call = async (method, p, body) => {
  const res = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
};
let deliveries = 0;
async function notify(body, deliveryId = `pd-${++deliveries}`) {
  const raw = Buffer.from(JSON.stringify(body));
  const res = await fetch(`${base.replace(/\/api\/accounting$/, '').replace(/:\d+$/, `:${hookServer.address().port}`)}${hookPath}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-webhook-topic': 'payment/received', 'x-webhook-delivery-id': deliveryId, 'x-webhook-signature': crypto.createHmac('sha256', secret).update(raw).digest('hex') },
    body: raw,
  });
  return res.status;
}
async function drain() {
  for (let i = 0; i < 50; i++) {
    worker.kick();
    await worker.idle();
    const c = queue.counts();
    if (!c.pending && !c.processing) return;
  }
}

const today = new Date().toISOString().slice(0, 10);
let k = 0;
const order = (customer = { mode: 'new', name: 'מאיה גל', mobile: '050-7778899', email: 'maya@example.com' }) => ({
  customer,
  lines: [{ description: 'ציר עצמות', quantity: 2, unitPrice: 6000 }],
  receipt: { date: today, description: 'הזמנה', remarks: '' },
});
// After the first request the customer exists: a second "new" customer with her phone would be a duplicate.
let maya = null;
const request = (over = {}) => call('POST', '/orders/payment-request', { connectionId: conn.id, orderKey: `pay-order-${++k}-abcdef`, order: order(maya ? { mode: 'existing', customerId: maya } : undefined), method: 'bit', ...over });
const paymentNotice = (ref, total = 120, id = `pay-${crypto.randomUUID()}`) => ({
  id, channel: 'payment-form', description: 'הזמנה', total, custom: { custom: ref }, payer: { name: 'מאיה גל', phone: '0507778899' },
  transactions: [{ id: `tx-${id}`, createdAt: Date.now(), currency: 'ILS', gateway: 'cardcom', gatewayTransactionId: 'G-1', installments: 1, total, authorizationCode: '777', paymentMethod: { type: 'bit', cardNumber: '0008' } }],
});
const refOf = (requestId) => db.prepare('SELECT public_ref FROM acc_payment_requests WHERE id = ?').get(requestId).public_ref;

test('the method list is data: Morning methods by group, PayBox and bank transfer are manual', () => {
  const methods = methodsFor(morning, {});
  const byId = Object.fromEntries(methods.map((m) => [m.id, m]));
  assert.equal(byId.bit.channel, 'provider');
  assert.equal(byId.paybox.channel, 'manual');
  assert.equal(byId.bank_transfer.channel, 'manual');
  assert.equal(byId.paypal.enabled, false, 'PayPal is off until the owner turns it on');
  assert.ok(methods.every((m) => m.available), 'Morning collects every online group in the list');
  assert.equal(PAYMENT_METHODS.length, methods.length);
});

test('collection is off by default, and manual methods cannot be requested online', async () => {
  const off = await request();
  assert.equal(off.status, 409);
  assert.match(off.body.error, /כבויה/);
  flags.setFlag('paymentRequests', true);
  const manual = await request({ method: 'paybox' });
  assert.equal(manual.status, 400);
  assert.match(manual.body.error, /לא נגבה דרך Morning/);
  assert.equal(formCalls().length, 0);
});

let firstRequestId;
test('a payment request: client card, then a Morning payment page; the order waits for payment', async () => {
  const r = await request({ sendEmail: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.order.status, 'awaiting_payment');
  assert.equal(r.body.payment.status, 'pending');
  assert.equal(r.body.payment.url, 'https://pay.example.test/1');
  firstRequestId = r.body.payment.id;
  maya = r.body.order.customerId;

  const form = state.forms[0];
  assert.equal(form.group, 120, 'Bit');
  assert.equal(form.type, 400);
  assert.equal(form.amount, 120);
  assert.equal(form.client.id, 'cl-1');
  assert.deepEqual(form.client.emails, ['maya@example.com']);
  assert.match(form.custom, /^bpr_[A-Za-z0-9_-]{32}$/, 'a random reference, not an internal ID');
  assert.deepEqual(form.income, [{ description: 'ציר עצמות', quantity: 2, price: 60, currency: 'ILS', vatType: 0 }]);
});

test('the same order key never creates a second page, and the order cannot be issued as a receipt meanwhile', async () => {
  const key = db.prepare('SELECT order_key FROM acc_orders WHERE id = (SELECT order_id FROM acc_payment_requests WHERE id = ?)').get(firstRequestId).order_key;
  const again = await call('POST', '/orders/payment-request', { connectionId: conn.id, orderKey: key, order: order(), method: 'bit' });
  assert.equal(again.body.payment.id, firstRequestId);
  const receipt = await call('POST', '/orders', { connectionId: conn.id, orderKey: key, order: { ...order(), payment: { method: 'cash', amount: 12000, date: today } } });
  assert.equal(receipt.body.status, 'awaiting_payment');
  assert.equal(formCalls().length, 1);
  assert.equal(api.calls.filter((c) => c.url.endsWith('/documents') && c.method === 'POST').length, 0, 'no receipt issued here');
});

test('the signed payment notice marks the request and order paid, keeps transaction IDs, and links the receipt Morning issued', async () => {
  const ref = refOf(firstRequestId);
  const notice = paymentNotice(ref);
  // Morning issues its receipt together with the payment.
  state.documents.push({ id: 'doc-pay-1', type: 400, number: '80500', status: 0, documentDate: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }), creationDate: Math.floor(Date.now() / 1000), currency: 'ILS', amountLocal: 120, vatLocal: 0, client: { id: 'cl-1', name: 'מאיה גל' }, income: [], payment: [{ type: 10, appType: 1, price: 120 }], url: { he: 'https://example.test/doc-pay-1.pdf' } });
  assert.equal(await notify(notice), 200);
  await drain();

  const p = (await call('GET', `/payment-requests/${firstRequestId}`)).body;
  assert.equal(p.status, 'paid');
  assert.equal(p.paidAmount, 12000);
  assert.equal(p.url, null, 'the payment link is no longer shown');
  assert.deepEqual(p.transactions.map((t) => [t.id, t.gateway, t.gatewayTransactionId, t.total]), [[`tx-${notice.id}`, 'cardcom', 'G-1', 12000]]);
  assert.ok(!JSON.stringify(p).includes('0008') && !JSON.stringify(p).includes('777'), 'no card digits or authorization codes');
  assert.equal(p.documentNumber, '80500');
  const o = db.prepare('SELECT * FROM acc_orders WHERE id = ?').get(p.orderId);
  assert.equal(o.status, 'paid');
  assert.equal(o.document_number, '80500');
  assert.ok(db.prepare("SELECT 1 FROM acc_documents WHERE external_id = 'doc-pay-1'").get(), 'the receipt is in the local data');

  assert.equal(await notify(notice), 200, 'the same payment again');
  await drain();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM acc_audit_log WHERE action = 'payment.received'").get().n, 1, 'recorded once');
});

test('a payment that is not ours is logged, never attached to an order', async () => {
  assert.equal(await notify({ ...paymentNotice('bpr_unknownreference000000000000'), channel: 'sale-page' }), 200);
  await drain();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM acc_audit_log WHERE action = 'payment.unmatched'").get().n, 1);
});

test('a different amount, or a payment after cancel, is recorded with a note for the owner', async () => {
  const r = (await request()).body.payment;
  const cancelled = await call('POST', `/payment-requests/${r.id}/cancel`);
  assert.equal(cancelled.body.status, 'cancelled');
  assert.equal(db.prepare('SELECT status FROM acc_orders WHERE id = ?').get(r.orderId).status, 'failed', 'the order can be completed another way');
  assert.equal((await call('POST', `/payment-requests/${r.id}/cancel`)).status, 409);

  await notify(paymentNotice(refOf(r.id), 100));
  await drain();
  const p = (await call('GET', `/payment-requests/${r.id}`)).body;
  assert.equal(p.status, 'paid');
  await assert.rejects(payments.linkPaymentDocument(r.id), { code: 'not_ready', retryable: true }, 'no receipt in Morning yet: the job tries again later');
  assert.equal(db.prepare("SELECT status FROM acc_jobs WHERE type = 'payment_document' ORDER BY id DESC LIMIT 1").get().status, 'retry');
  assert.match(p.note, /שונה מסכום ההזמנה/);
  assert.match(p.note, /אחרי שהבקשה בוטלה/);
  const attention = (await call('GET', '/payment-requests?attention=1')).body.map((x) => x.id);
  assert.ok(attention.includes(r.id));
});

test('Morning refuses the page (no terminal): a clear error, the order can be tried again', async () => {
  state.formReply = 'no_terminal';
  const r = await request({ method: 'card' });
  assert.equal(r.body.payment.status, 'failed');
  assert.match(r.body.payment.error, /לא הוגדר מסוף סליקה/);
  assert.match(r.body.payment.error, /מסוף סליקה פעיל ב-Morning/);
  assert.equal(r.body.order.status, 'failed');
});

test('a lost answer is never retried: the request is marked so the owner checks Morning first', async () => {
  const before = formCalls().length;
  state.formReply = 'lost';
  const r = await request();
  assert.equal(formCalls().length, before + 1, 'one call, no retry');
  assert.equal(r.body.payment.status, 'failed');
  assert.match(r.body.payment.error, /לא ידוע אם Morning יצרה דף תשלום/);
});

test('expired requests close; a receipt cancelled in Morning marks the payment refunded', async () => {
  const r = (await request()).body.payment;
  db.prepare('UPDATE acc_payment_requests SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), r.id);
  assert.equal((await call('GET', `/payment-requests/${r.id}`)).body.status, 'cancelled');

  upsertDocument(conn.id, toCanonicalDocument({ id: 'doc-pay-1', type: 400, number: '80500', status: 4, documentDate: today, creationDate: 1_800_000_000, currency: 'ILS', amountLocal: 120, vatLocal: 0, client: { id: 'cl-1', name: 'מאיה גל' }, income: [], payment: [] }), { source: 'polling' });
  assert.equal((await call('GET', `/payment-requests/${firstRequestId}`)).body.status, 'refunded');
});

test('the screen API: methods with the collection switch, settings validate method IDs', async () => {
  const m = (await call('GET', `/payment-methods?connectionId=${conn.id}`)).body;
  assert.equal(m.collectionEnabled, true);
  const set = await call('PUT', `/connections/${conn.id}`, { settings: { paymentMethods: ['card', 'bit', 'paybox'] } });
  assert.equal(set.status, 200);
  const after = (await call('GET', `/payment-methods?connectionId=${conn.id}`)).body.methods;
  assert.deepEqual(after.filter((x) => x.enabled).map((x) => x.id), ['card', 'bit', 'paybox']);
  assert.equal((await call('PUT', `/connections/${conn.id}`, { settings: { paymentMethods: ['bitcoin'] } })).status, 400);
  assert.equal((await request({ method: 'apple_pay' })).status, 400, 'a method turned off in the settings');
});

test('server log: every step of the life of a request, with the request and order IDs and no card data', async () => {
  const lines = [];
  const original = { log: console.log, warn: console.warn };
  console.log = (...a) => { const s = a.join(' '); if (s.startsWith('[payments]')) lines.push(s); else original.log(...a); };
  console.warn = (...a) => { const s = a.join(' '); if (s.startsWith('[payments]')) lines.push(s); else original.warn(...a); };
  try {
    flags.setFlag('paymentRequests', true);
    await call('PUT', `/connections/${conn.id}`, { settings: { paymentMethods: ['card', 'bit'] } });
    const r = (await request({ sendEmail: true })).body.payment;
    assert.equal((await call('POST', `/payment-requests/${r.id}/sent`, { channel: 'whatsapp' })).status, 200);
    assert.equal((await call('POST', `/payment-requests/${r.id}/sent`, { channel: 'fax' })).status, 400);
    state.documents.push({ id: 'doc-pay-log', type: 400, number: '80600', status: 0, documentDate: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }), creationDate: Math.floor(Date.now() / 1000), currency: 'ILS', amountLocal: 120, vatLocal: 0, client: { id: 'cl-1', name: 'מאיה גל' }, income: [], payment: [{ type: 10, appType: 1, price: 120 }] });
    await notify(paymentNotice(refOf(r.id)));
    await drain();
    const other = (await request()).body.payment;
    await call('POST', `/payment-requests/${other.id}/cancel`);

    const events = lines.map((l) => l.split(' ')[1]);
    for (const e of ['payment_request.created', 'payment_link.created', 'payment_link.sent', 'webhook.received', 'webhook.signature_verified', 'webhook.queued', 'payment.recorded', 'receipt.linked', 'payment.cancelled']) {
      assert.ok(events.includes(e), `logged: ${e}`);
    }
    const sent = lines.filter((l) => l.includes('payment_link.sent'));
    assert.deepEqual(sent.map((l) => l.match(/channel=(\S+)/)[1]), ['email_by_provider', 'whatsapp']);
    for (const l of lines.filter((x) => /payment_request\.created|payment_link|payment\.recorded|receipt\.linked|payment\.cancelled/.test(x))) {
      assert.match(l, /request=#\d+ order=#\d+/, l);
    }
    const recorded = lines.find((l) => l.includes('payment.recorded'));
    assert.match(recorded, new RegExp(`request=#${r.id} order=#${r.orderId}`));
    assert.ok(!lines.some((l) => /0008|777|maya@|pay\.example|bpr_/.test(l)), 'no card digits, codes, emails, links or references');
  } finally {
    Object.assign(console, original);
  }
});

test('idempotency: the same payment/received twice is one payment, one receipt link, and a payment.duplicate log line', async () => {
  const lines = [];
  const original = console.log;
  console.log = (...a) => { const s = a.join(' '); if (s.startsWith('[payments]')) lines.push(s); else original(...a); };
  try {
    const r = (await request({ method: 'card' })).body.payment;
    state.documents.push({ id: 'doc-pay-idem', type: 400, number: '80700', status: 0, documentDate: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }), creationDate: Math.floor(Date.now() / 1000), currency: 'ILS', amountLocal: 120, vatLocal: 0, client: { id: 'cl-1', name: 'מאיה גל' }, income: [], payment: [{ type: 3, price: 120 }] });
    const notice = paymentNotice(refOf(r.id));
    const receiptCallsBefore = api.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/documents')).length;

    assert.equal(await notify(notice, 'idem-delivery'), 200);
    assert.equal(await notify(notice, 'idem-delivery'), 200, 'Morning retries the same delivery');
    assert.equal(db.prepare("SELECT outcome FROM acc_webhook_archive WHERE delivery_id = 'idem-delivery' ORDER BY id DESC LIMIT 1").get().outcome, 'duplicate', 'stopped at the receiver, no second job');
    await drain();
    assert.equal(await notify(notice, 'idem-delivery-new'), 200, 'the same payment in a new delivery');
    await drain();

    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM acc_audit_log WHERE action = 'payment.received' AND entity_id = ?").get(String(r.id)).n, 1, 'one payment record');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM acc_payment_requests WHERE provider_payment_id = ?').get(notice.id).n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM acc_jobs WHERE type = 'payment_document' AND json_extract(payload, '$.requestId') = ?").get(r.id).n, 1, 'one receipt lookup');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM acc_audit_log WHERE action = 'payment.receipt_linked' AND entity_id = ?").get(String(r.id)).n, 1, 'the receipt linked once');
    assert.equal(api.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/documents')).length, receiptCallsBefore, 'no receipt issued');
    assert.equal(lines.filter((l) => l.includes('payment.recorded') && l.includes(`request=#${r.id} `)).length, 1);
    assert.ok(lines.some((l) => l.includes('payment.duplicate') && l.includes(`request=#${r.id} order=#${r.orderId}`)), 'payment.duplicate logged with the request and order');
  } finally {
    console.log = original;
  }
});
