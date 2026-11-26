// Invoices sent on WhatsApp become expenses: only files sent to the configured number, never twice,
// and the ones Claude could not read are kept with the reason. GREEN-API and Claude are stubbed.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolate } from './helpers.js';

const cleanup = isolate();
process.env.GREEN_API_URL = 'https://green.test';
process.env.GREEN_API_ID_INSTANCE = '1101';
process.env.GREEN_API_TOKEN = 'tok';
process.env.EXPENSES_WHATSAPP_PHONE = '050-123 4567';

const wa = await import('../services/whatsappExpenses.js');
const { parseTransaction } = await import('../financeStore.js');
const { db } = await import('../db.js');
after(cleanup);

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3]);
const PDF = Buffer.from('%PDF-1.7 fake');
const calls = [];
let reading; // what the stubbed Claude returns
let file = JPEG;

const invoice = (over = {}) => ({
  is_invoice: true, supplier: 'משק עופות הגליל', date: '2026-11-20', expense_type: 'חומרי גלם', classification: 'הוצאה שוטפת',
  total: 842.5, payment_method: 'ויזה 4417', invoice_number: '10234', confidence: 'high', note: '', ...over,
});

wa._setDeps({
  fetch: async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body });
    if (String(url).includes('/downloadFile/')) return new Response(JSON.stringify({ downloadUrl: 'https://files.test/from-api' }));
    return new Response(file);
  },
  extract: async (args) => { calls.push({ extract: args }); return typeof reading === 'function' ? reading() : reading; },
  prepareImage: async (buf, type) => ({ buf, type }),
});

beforeEach(() => {
  calls.length = 0; reading = invoice(); file = JPEG;
  db.exec('DELETE FROM expense_intake; DELETE FROM transactions;');
});

let msg = 0;
const sent = ({ to = '972501234567', type = 'imageMessage', webhook = 'outgoingMessageReceived', caption = '', url = 'https://files.test/a.jpg', id } = {}) => ({
  receiptId: 1,
  body: {
    typeWebhook: webhook,
    idMessage: id ?? `MSG${++msg}`,
    timestamp: 1795600000,
    senderData: { chatId: `${to}@c.us` },
    messageData: { typeMessage: type, fileMessageData: { downloadUrl: url, caption, mimeType: 'image/jpeg', fileName: 'x.jpg' } },
  },
});
const expenses = () => db.prepare("SELECT * FROM transactions WHERE kind = 'expense'").all();

test('phone numbers are compared in one format', () => {
  for (const p of ['050-123 4567', '+972 50 123 4567', '972501234567', '00972501234567']) assert.equal(wa.normalizePhone(p), '972501234567');
});

test('only files sent from the phone to the invoices number are read', async () => {
  assert.equal(await wa.processNotification(sent({ to: '972529999999' })), 'ignored');
  assert.equal(await wa.processNotification(sent({ webhook: 'incomingMessageReceived' })), 'ignored');
  assert.equal(await wa.processNotification(sent({ type: 'textMessage' })), 'ignored');
  assert.equal(calls.length, 0, 'nothing downloaded or sent to Claude');
});

test('a photo of an invoice becomes an expense with all its details and the picture', async () => {
  assert.equal(await wa.processNotification(sent({ caption: 'שולם בהעברה' })), 'added');
  const [row] = expenses();
  assert.equal(row.supplier, 'משק עופות הגליל');
  assert.equal(row.date, '2026-11-20');
  assert.equal(row.category, 'חומרי גלם');
  assert.equal(row.subcategory, 'הוצאה שוטפת');
  assert.equal(row.amount_agorot, 84250);
  assert.equal(row.payment_method, 'ויזה 4417');
  assert.equal(row.invoice_number, '10234');
  assert.equal(row.source, 'whatsapp');
  assert.equal(row.needs_review, 0);
  assert.match(row.receipt_file, /^\/media\/invoices\/.+\.jpg$/);
  assert.ok(fs.existsSync(path.join(wa.INVOICE_DIR, path.basename(row.receipt_file))));
  const ex = calls.find((c) => c.extract).extract;
  assert.equal(ex.mediaType, 'image/jpeg');
  assert.equal(ex.caption, 'שולם בהעברה');
});

test('a PDF is sent to Claude as a document', async () => {
  file = PDF;
  assert.equal(await wa.processNotification(sent({ type: 'documentMessage' })), 'added');
  assert.equal(calls.find((c) => c.extract).extract.mediaType, 'application/pdf');
});

test('the same message or the same invoice is never added twice', async () => {
  const m = sent();
  await wa.processNotification(m);
  assert.equal(await wa.processNotification(m), 'ignored');
  assert.equal(await wa.processNotification(sent()), 'duplicate', 'same supplier and invoice number, sent again');
  assert.equal(expenses().length, 1);
});

test('an unsure reading is added and marked for checking; saving it by hand clears the mark', async () => {
  reading = invoice({ confidence: 'low', note: 'הספרה האחרונה מטושטשת' });
  assert.equal(await wa.processNotification(sent()), 'review');
  const [row] = expenses();
  assert.equal(row.needs_review, 1);
  const { updateTransaction } = await import('../financeStore.js');
  assert.equal(updateTransaction(row.id, parseTransaction({ ...row })).needs_review, false);
});

test('files that are not invoices or have no readable amount are kept with the reason, and can be read again', async () => {
  reading = invoice({ is_invoice: false, note: 'תמונה של צנצנת' });
  assert.equal(await wa.processNotification(sent()), 'not_invoice');

  reading = invoice({ total: 0, note: 'הסכום חתוך' });
  assert.equal(await wa.processNotification(sent()), 'failed');
  const st = wa.whatsappStatus();
  assert.equal(st.attention.length, 2);
  assert.match(st.attention.find((a) => a.status === 'failed').error, /הסכום לא זוהה.*חתוך/);
  assert.equal(expenses().length, 0);

  reading = invoice();
  const failed = st.attention.find((a) => a.status === 'failed');
  assert.equal((await wa.retryIntake(failed.id)).status, 'added');
  assert.equal(expenses().length, 1);

  wa.dismissIntake(st.attention.find((a) => a.status === 'not_invoice').id);
  assert.equal(wa.whatsappStatus().attention.length, 0);
});

test('when Claude fails the file is kept as failed, not lost', async () => {
  reading = () => { throw new Error('Claude API 529'); };
  assert.equal(await wa.processNotification(sent()), 'failed');
  assert.match(wa.whatsappStatus().attention[0].error, /529/);
});

test('without a link in the message, the file link is requested from GREEN-API', async () => {
  const m = sent({ url: '' });
  delete m.body.messageData.fileMessageData.downloadUrl;
  assert.equal(await wa.processNotification(m), 'added');
  assert.ok(calls.some((c) => c.url === 'https://green.test/waInstance1101/downloadFile/tok' && JSON.parse(c.body).idMessage === m.body.idMessage));
  assert.ok(calls.some((c) => c.url === 'https://files.test/from-api'));
});

test('file types are read from the bytes', () => {
  assert.equal(wa.detectType(JPEG), 'image/jpeg');
  assert.equal(wa.detectType(PDF, 'application/octet-stream'), 'application/pdf');
  assert.equal(wa.detectType(Buffer.from('\x89PNG\r\n\x1a\n0000', 'latin1')), 'image/png');
});

test('supplier, payment method and invoice number are kept for expenses only, up to 60 characters', () => {
  const base = { date: '2026-11-01', category: 'אריזות', amount_agorot: 100, supplier: ' צנצנות  בע"מ ', payment_method: 'מזומן', invoice_number: '7' };
  assert.equal(parseTransaction({ ...base, kind: 'expense' }).supplier, 'צנצנות בע"מ');
  assert.equal(parseTransaction({ ...base, kind: 'income' }).supplier, '');
  assert.equal(parseTransaction({ ...base, kind: 'expense', supplier: 'א'.repeat(61) }).error, 'עד 60 תווים בכל שדה');
});
