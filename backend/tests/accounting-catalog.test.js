// "מוצרים": the Morning catalog managed from the settings screen. A fake Morning keeps the items and
// records every call; data is fictional. Tests run in order.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { isolate, fakeFetch, noSleep } from './helpers.js';

const cleanup = isolate();
const { db } = await import('../db.js');
const connections = await import('../accounting/connections.js');
const catalog = await import('../accounting/catalog.js');
const router = (await import('../routes/accounting.js')).default;

// ---- fake Morning items
const items = new Map([['it-ghee', { id: 'it-ghee', name: 'גהי', description: 'גהי 250 מ"ל', price: 80, currency: 'ILS' }]]);
let createReply = null;
let n = 0;
const api = fakeFetch((c) => {
  if (c.url.includes('oauth')) return { body: { accessToken: 't', expiresAt: Math.floor(Date.now() / 1000) + 3600 } };
  const path = c.url.split('/api/v1')[1];
  if (path === '/items/search') return { body: { total: items.size, pages: 1, items: [...items.values()] } };
  if (path === '/items' && c.method === 'POST') {
    if (createReply === 'lost') { createReply = null; return { status: 503, body: {} }; }
    const item = { id: `it-new-${++n}`, ...c.body };
    items.set(item.id, item);
    return { status: 201, body: item };
  }
  const id = decodeURIComponent(path.split('/')[2] ?? '');
  if (path.startsWith('/items/') && c.method === 'PUT') {
    if (!items.has(id)) return { status: 404, body: {} };
    items.set(id, { ...items.get(id), ...c.body });
    return { body: items.get(id) };
  }
  if (path.startsWith('/items/') && c.method === 'DELETE') {
    if (!items.delete(id)) return { status: 404, body: {} };
    return { status: 200 };
  }
  return { status: 404, body: {} };
});
catalog.setCatalogDeps({ fetch: api, sleep: noSleep });
const morningCalls = (method) => api.calls.filter((c) => !c.url.includes('oauth') && c.method === method);

const conn = connections.createConnection({ provider: 'morning', environment: 'sandbox', credentials: { clientId: 'id', clientSecret: 's' } });
db.prepare("UPDATE acc_connections SET status = 'ok' WHERE id = ?").run(conn.id);

const app = express();
app.use(express.json());
app.use('/api/accounting', router);
const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const base = `http://127.0.0.1:${server.address().port}/api/accounting`;
after(async () => { await new Promise((r) => server.close(r)); await cleanup(); });
const call = async (method, p, body) => {
  const res = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
};

test('the settings screen reads the catalog fresh from Morning; the order form uses the short cache', async () => {
  const list = await call('GET', `/catalog?connectionId=${conn.id}`);
  assert.deepEqual(list.body.map((i) => [i.id, i.name, i.price]), [['it-ghee', 'גהי', 8000]]);
  await call('GET', `/orders/catalog?connectionId=${conn.id}`);
  await call('GET', `/orders/catalog?connectionId=${conn.id}`);
  assert.equal(morningCalls('POST').filter((c) => c.url.endsWith('/items/search')).length, 1, 'the order form read from the cache');
});

test('adding a product: prices go to Morning in shekels, an empty description is the name, and the order form sees it at once', async () => {
  const r = await call('POST', '/catalog', { connectionId: conn.id, item: { name: '  ציר   עוף ', description: '', price: 4550 } });
  assert.equal(r.status, 201);
  assert.equal(r.body.price, 4550);
  assert.deepEqual(morningCalls('POST').find((c) => c.url.endsWith('/items')).body, { name: 'ציר עוף', description: 'ציר עוף', price: 45.5, currency: 'ILS' });
  const forForm = (await call('GET', `/orders/catalog?connectionId=${conn.id}`)).body;
  assert.ok(forForm.some((i) => i.name === 'ציר עוף'), 'the cache was dropped');
});

test('editing sends only what changed; documents already issued are not touched', async () => {
  const r = await call('PUT', '/catalog/it-ghee', { connectionId: conn.id, item: { price: 9000 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.price, 9000);
  assert.deepEqual(morningCalls('PUT').at(-1).body, { price: 90 }, 'a partial update');
  assert.equal(items.get('it-ghee').name, 'גהי');
  const audit = db.prepare("SELECT before, after FROM acc_audit_log WHERE action = 'catalog.item_updated'").get();
  assert.equal(JSON.parse(audit.before).price, 8000);
  assert.equal(JSON.parse(audit.after).price, 9000);
});

test('deleting a product, and one Morning no longer has counts as deleted', async () => {
  const id = [...items.values()].find((i) => i.name === 'ציר עוף').id;
  assert.equal((await call('DELETE', `/catalog/${id}?connectionId=${conn.id}`)).status, 200);
  assert.equal(items.has(id), false);
  assert.equal((await call('DELETE', `/catalog/${id}?connectionId=${conn.id}`)).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM acc_audit_log WHERE action = 'catalog.item_deleted'").get().n, 2);
});

test('validation: Hebrew errors, and nothing reaches Morning', async () => {
  const writes = () => api.calls.filter((c) => ['PUT', 'DELETE'].includes(c.method) || c.url.endsWith('/items')).length;
  const before = writes();
  assert.equal((await call('POST', '/catalog', { connectionId: conn.id, item: { name: '', price: 100 } })).body.error, 'חסר שם מוצר');
  assert.equal((await call('POST', '/catalog', { connectionId: conn.id, item: { name: 'x', price: -1 } })).body.error, 'מחיר לא תקין');
  assert.equal((await call('POST', '/catalog', { connectionId: conn.id, item: { name: 'x', price: 12.5 } })).status, 400, 'agorot are whole numbers');
  assert.equal((await call('PUT', '/catalog/it-ghee', { connectionId: conn.id, item: {} })).body.error, 'אין שינוי לשמור');
  assert.equal((await call('PUT', '/catalog/bad id!', { connectionId: conn.id, item: { price: 1 } })).status, 400);
  assert.equal(writes(), before);
});

test('a lost answer on add is not retried; the owner is told to refresh before adding again', async () => {
  createReply = 'lost';
  const before = morningCalls('POST').filter((c) => c.url.endsWith('/items')).length;
  const r = await call('POST', '/catalog', { connectionId: conn.id, item: { name: 'טאלו', price: 7000 } });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /לא ידוע אם המוצר נוסף/);
  assert.equal(morningCalls('POST').filter((c) => c.url.endsWith('/items')).length, before + 1, 'one call');
});
