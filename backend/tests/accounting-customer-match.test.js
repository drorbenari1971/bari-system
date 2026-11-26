// "הזמנה חדשה": an existing customer is recognized while typing (phone, then email, then name) and
// again at save time, so a duplicate customer is never created. Data is fictional.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { isolate, fakeFetch, noSleep } from './helpers.js';

const cleanup = isolate();
const { db } = await import('../db.js');
const connections = await import('../accounting/connections.js');
const orders = await import('../accounting/orders.js');
const { findCustomerMatches } = await import('../accounting/customerMatch.js');
const { upsertCustomerRecord } = await import('../accounting/customerStore.js');
const { upsertDocument } = await import('../accounting/documentStore.js');
const { toCanonicalCustomer, toCanonicalDocument } = await import('../accounting/providers/morning/mapper.js');
const router = (await import('../routes/accounting.js')).default;

// A fake Morning that records every call: a blocked order must never reach it.
const api = fakeFetch((c) => {
  if (c.url.includes('oauth')) return { body: { accessToken: 't', expiresAt: Math.floor(Date.now() / 1000) + 3600 } };
  return { status: 500, body: {} };
});
orders.setOrderDeps({ fetch: api, sleep: noSleep });
const morningCalls = () => api.calls.filter((c) => !c.url.includes('oauth'));

const conn = connections.createConnection({ provider: 'morning', environment: 'sandbox', credentials: { clientId: 'id', clientSecret: 's' } });
db.prepare("UPDATE acc_connections SET status = 'ok' WHERE id = ?").run(conn.id);

const app = express();
app.use(express.json());
app.use('/api/accounting', router);
const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${server.address().port}/api/accounting`;
after(async () => { await new Promise((r) => server.close(r)); await cleanup(); });

const ctx = { source: 'polling' };
const card = (id, name, mobile, emails = []) => upsertCustomerRecord(conn.id, toCanonicalCustomer({ id, name, mobile, phone: '', emails, active: true, creationDate: 1700000000, lastUpdateDate: 1700000000 }), ctx);
card('cl-1', 'נועה ברק', '050-1112233', ['Noa@Example.com']);
card('cl-2', 'דנה לוי', '052-9998877');
card('cl-3', 'דנה לוי', '054-1234567'); // same name, another phone
upsertDocument(conn.id, toCanonicalDocument({ id: 'doc-1', type: 400, number: '1', status: 0, documentDate: '2026-10-01', creationDate: 1759300000, currency: 'ILS', amountLocal: 80, vatLocal: 0, client: { name: 'רותם שקד' }, income: [], payment: [{ type: 1, price: 80 }] }), ctx);
const idOf = (name, phoneEnd = '') => db.prepare("SELECT id FROM customers WHERE display_name = ? AND phone LIKE ?").get(name, `%${phoneEnd}`).id;

test('phone first, normalized: spaces, dashes and +972 do not matter', () => {
  for (const mobile of ['0501112233', '050 111 2233', '+972-50-111-2233']) {
    const r = findCustomerMatches({ name: 'שם אחר לגמרי', mobile });
    assert.equal(r.match, 'phone');
    assert.equal(r.auto, true);
    assert.equal(r.customers[0].id, idOf('נועה ברק'));
  }
});

test('email second, case-insensitive and trimmed', () => {
  const r = findCustomerMatches({ name: '', mobile: '', email: '  NOA@example.COM ' });
  assert.equal(r.match, 'email');
  assert.equal(r.auto, true);
  assert.equal(r.customers[0].name, 'נועה ברק');
});

test('name decides only without phone or email; several same-name customers are listed, never picked', () => {
  const one = findCustomerMatches({ name: '  רותם   שקד ' });
  assert.deepEqual([one.match, one.auto, one.customers[0].purchases], ['name', true, 1]);

  const two = findCustomerMatches({ name: 'דנה לוי' });
  assert.equal(two.match, 'name');
  assert.equal(two.auto, false);
  assert.equal(two.customers.length, 2);

  const otherPhone = findCustomerMatches({ name: 'רותם שקד', mobile: '058-0000000' });
  assert.equal(otherPhone.auto, false, 'same name, another phone: a possibility, not a match');

  assert.deepEqual(findCustomerMatches({ name: 'לקוח שלא קיים' }), { match: null, auto: false, customers: [] });
});

test('the live check route', async () => {
  const r = await (await fetch(`${base}/customers/match?${new URLSearchParams({ name: 'x', mobile: '050-111-2233' })}`)).json();
  assert.equal(r.auto, true);
  assert.equal(r.customers[0].name, 'נועה ברק');
});

const today = new Date().toISOString().slice(0, 10);
const order = (customer) => ({
  customer: { mode: 'new', ...customer },
  lines: [{ description: 'גהי', quantity: 1, unitPrice: 8000 }],
  payment: { method: 'cash', amount: 8000, date: today },
  receipt: { date: today },
});
const submit = (customer, key) => fetch(`${base}/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ connectionId: conn.id, orderKey: key, order: order(customer) }) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));

test('at save time a duplicate is refused before anything is saved or sent to Morning', async () => {
  const customersBefore = db.prepare('SELECT COUNT(*) AS n FROM customers').get().n;

  const r = await submit({ name: 'נועה', mobile: '0501112233' }, 'dup-order-0001');
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'duplicate_customer');
  assert.equal(r.body.error, 'הלקוח כבר קיים במערכת ולכן לא נוצר לקוח חדש.');
  assert.equal(r.body.details.customers[0].id, idOf('נועה ברק'));

  const several = await submit({ name: 'דנה לוי' }, 'dup-order-0002');
  assert.equal(several.status, 409);
  assert.equal(several.body.details.customers.length, 2);
  assert.match(several.body.error, /הוסיפו טלפון או מייל/);

  assert.equal(morningCalls().length, 0, 'Morning was not called');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM acc_orders').get().n, 0, 'no order row');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, customersBefore, 'no customer');
});

test('a same-name customer with a new phone is another person: the order goes on', async () => {
  const r = await submit({ name: 'דנה לוי', mobile: '053-7654321' }, 'dup-order-0003');
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'failed', 'the fake Morning fails the client creation, which proves it was attempted');
  assert.equal(morningCalls().length, 1);
});
