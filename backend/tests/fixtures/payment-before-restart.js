// Runs in its own Node process, against the test's database (BARI_DATA_DIR from the parent), and then
// exits: everything it leaves behind must survive a server restart. Used by
// accounting-payments-restart.test.js. Prints one JSON line with what the next process needs.
//   node payment-before-restart.js create   connection, webhook secret, two payment requests
//   node payment-before-restart.js crash <connectionId> <ref>
//        a signed payment notice is accepted and its job taken, then the process dies mid-job
import crypto from 'node:crypto';
import { fakeFetch, noSleep } from '../helpers.js';

const [step, ...args] = process.argv.slice(2);
const { db } = await import('../../db.js');

if (step === 'create') {
  const connections = await import('../../accounting/connections.js');
  const config = await import('../../accounting/webhookConfig.js');
  const flags = await import('../../accounting/flags.js');
  const orders = await import('../../accounting/orders.js');
  const payments = await import('../../accounting/paymentRequests.js');
  let n = 0;
  const morning = fakeFetch((c) => {
    if (c.url.includes('oauth')) return { body: { accessToken: 't', expiresAt: Math.floor(Date.now() / 1000) + 3600 } };
    if (c.url.endsWith('/clients')) return { status: 201, body: { id: 'cl-restart', ...c.body, emails: c.body.emails ?? [], creationDate: 1_800_000_000, lastUpdateDate: 1_800_000_000 } };
    if (c.url.endsWith('/payments/form')) return { status: 201, body: { success: true, url: `https://pay.example.test/r${++n}` } };
    return { status: 404, body: {} };
  });
  orders.setOrderDeps({ fetch: morning, sleep: noSleep });
  payments.setPaymentDeps({ fetch: morning, sleep: noSleep });

  const conn = connections.createConnection({ provider: 'morning', environment: 'sandbox', credentials: { clientId: 'id', clientSecret: 's' } });
  db.prepare("UPDATE acc_connections SET status = 'ok' WHERE id = ?").run(conn.id);
  const { secret, path } = config.createSecret(conn.id);
  flags.setFlag('webhooks', true);
  flags.setFlag('paymentRequests', true);
  const today = new Date().toISOString().slice(0, 10);
  const order = (customer) => ({ customer, lines: [{ description: 'גהי', quantity: 1, unitPrice: 100 }], receipt: { date: today } });

  const first = await payments.requestPayment(conn.id, 'restart-order-0001', order({ mode: 'new', name: 'נועם רז', mobile: '050-4445566' }), { method: 'bit' });
  const second = await payments.requestPayment(conn.id, 'restart-order-0002', order({ mode: 'existing', customerId: first.order.customerId }), { method: 'card' });
  const refOf = (id) => db.prepare('SELECT public_ref FROM acc_payment_requests WHERE id = ?').get(id).public_ref;
  console.log(JSON.stringify({
    connectionId: conn.id, secret, path,
    requests: [first, second].map((r) => ({ id: r.payment.id, orderId: r.order.id, status: r.payment.status, ref: refOf(r.payment.id) })),
  }));
} else if (step === 'crash') {
  const [connectionId, ref] = args;
  const receiver = await import('../../accounting/webhookReceiver.js');
  const worker = await import('../../accounting/worker.js');
  // The payment job starts and never finishes: this process dies while handling it.
  worker.registerHandler('payment_received', () => new Promise(() => {}));
  const queue = await import('../../accounting/queue.js');
  const { webhookSecret } = await import('../../accounting/webhookConfig.js');
  const { getProvider } = await import('../../accounting/providers/index.js');
  const body = Buffer.from(JSON.stringify({ id: 'pay-before-crash', total: 1, custom: ref, transactions: [{ id: 'tx-before-crash', total: 1, createdAt: Date.now(), gateway: 'cardcom' }] }));
  const signature = crypto.createHmac('sha256', webhookSecret(Number(connectionId))).update(body).digest('hex');
  const result = receiver.ingest({
    connectionId: Number(connectionId), provider: getProvider('morning'), rawBody: body, remoteIp: '203.0.113.9',
    headers: { 'x-webhook-topic': 'payment/received', 'x-webhook-delivery-id': 'restart-delivery-1', 'x-webhook-signature': signature },
  });
  const jobId = result.jobIds[0];
  console.log(JSON.stringify({ outcome: result.outcome, jobId, jobStatus: queue.getJob(jobId).status }));
  process.exit(0);
} else {
  throw new Error(`unknown step: ${step}`);
}
