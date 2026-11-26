// Payment requests across a server restart: the requests are created by one Node process, a payment
// notice is accepted and its job interrupted by a second one that dies mid-job, and this process plays
// the restarted server. Nothing may be lost or done twice. Data is fictional.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolate, fakeFetch, noSleep } from './helpers.js';

const cleanup = isolate();
const fixture = fileURLToPath(new URL('./fixtures/payment-before-restart.js', import.meta.url));
/** Runs one step in a separate process (same database) and returns its JSON answer. */
function runProcess(...args) {
  const r = spawnSync(process.execPath, ['--no-warnings', fixture, ...args], { env: process.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
}

// ---- before the restart (other processes)
const before = runProcess('create');
const crashed = runProcess('crash', String(before.connectionId), before.requests[0].ref);

// ---- the restarted server (this process)
const { db } = await import('../db.js');
const queue = await import('../accounting/queue.js');
const worker = await import('../accounting/worker.js');
const receiver = await import('../accounting/webhookReceiver.js');
const payments = await import('../accounting/paymentRequests.js');
await import('../accounting/index.js'); // registers the job handlers, as server start does

const israelToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
const receipt = (id, number) => ({ id, type: 400, number, status: 0, documentDate: israelToday, creationDate: Math.floor(Date.now() / 1000), currency: 'ILS', amountLocal: 1, vatLocal: 0, client: { id: 'cl-restart', name: 'נועם רז' }, income: [], payment: [{ type: 3, price: 1 }] });
const issued = [receipt('doc-r1', '81001'), receipt('doc-r2', '81002')];
const morning = fakeFetch((c) => {
  if (c.url.includes('oauth')) return { body: { accessToken: 't', expiresAt: Math.floor(Date.now() / 1000) + 3600 } };
  if (c.url.endsWith('/documents/search')) return { body: { total: issued.length, pages: 1, items: issued } };
  return { status: 404, body: {} };
});
payments.setPaymentDeps({ fetch: morning, sleep: noSleep });

const server = receiver.createReceiver();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(async () => {
  worker.stopWorker();
  await worker.idle();
  await new Promise((r) => server.close(r));
  await cleanup();
});
async function drain() {
  for (let i = 0; i < 50; i++) {
    worker.kick();
    await worker.idle();
    const c = queue.counts();
    if (!c.pending && !c.processing) return;
  }
}
const requestRow = (id) => db.prepare('SELECT * FROM acc_payment_requests WHERE id = ?').get(id);
const orderRow = (id) => db.prepare('SELECT * FROM acc_orders WHERE id = ?').get(id);

test('before the restart: both requests were waiting, and a payment job was left half done', () => {
  assert.deepEqual(before.requests.map((r) => r.status), ['pending', 'pending']);
  assert.equal(crashed.outcome, 'accepted');
  assert.equal(crashed.jobStatus, 'processing', 'interrupted mid-job');
});

test('on start, the interrupted payment job is picked up again and completes once', async () => {
  worker.startWorker(); // releases jobs left "processing" by the previous run
  await drain();
  const [first] = before.requests;
  assert.equal(queue.getJob(crashed.jobId).status, 'completed');
  assert.equal(requestRow(first.id).status, 'paid');
  assert.equal(requestRow(first.id).document_number, '81001');
  assert.equal(orderRow(first.orderId).status, 'paid');
});

test('a request created before the restart is paid after it: webhook accepted, queue runs, status and receipt update', async () => {
  const [, second] = before.requests;
  const body = Buffer.from(JSON.stringify({ id: 'pay-after-restart', total: 1, custom: { custom: second.ref }, transactions: [{ id: 'tx-after-restart', total: 1, createdAt: Date.now(), gateway: 'cardcom' }] }));
  const res = await fetch(`http://127.0.0.1:${server.address().port}${before.path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-webhook-topic': 'payment/received', 'x-webhook-delivery-id': 'restart-delivery-2', 'x-webhook-signature': crypto.createHmac('sha256', before.secret).update(body).digest('hex') },
    body,
  });
  assert.equal(res.status, 200);
  await drain();
  const r = requestRow(second.id);
  assert.equal(r.status, 'paid');
  assert.equal(r.provider_payment_id, 'pay-after-restart');
  assert.equal(r.document_number, '81002');
  assert.equal(orderRow(second.orderId).status, 'paid');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM acc_audit_log WHERE action = 'payment.received'").get().n, 2, 'each payment recorded once');
  assert.equal(morning.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/documents')).length, 0, 'no receipt issued by us');
});
