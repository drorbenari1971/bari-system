// Invoices sent on WhatsApp become expenses: only files sent to the configured number, never twice,
// and the ones Claude could not read are kept with the reason. GREEN-API and Claude are stubbed.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isolate } from './helpers.js';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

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
const history = [];

const invoice = (over = {}) => ({
  is_invoice: true, supplier: 'משק עופות הגליל', date: '2026-11-20', expense_type: 'חומרי גלם', classification: 'הוצאה שוטפת',
  total: 842.5, payment_method: 'ויזה 4417', invoice_number: '10234', confidence: 'high', note: '', ...over,
});

wa._setDeps({
  fetch: async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body });
    if (String(url).includes('/downloadFile/')) return new Response(JSON.stringify({ downloadUrl: 'https://files.test/from-api' }));
    if (String(url).includes('/getChatHistory/')) return new Response(JSON.stringify(history));
    if (String(url).includes('expired')) return new Response('gone', { status: 404 });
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

// A ZIP like WhatsApp's export: deflated entries, a central directory and its end record.
function makeZip(files) {
  const zlib = require('node:zlib');
  const locals = []; const central = []; let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content);
    const comp = zlib.deflateRawSync(data);
    const n = Buffer.from(name, 'utf8');
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, comp); central.push(ch, n);
    offset += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('a chat export: invoices sent by the chosen sender from a date are added, and exporting again adds only new ones', async () => {
  const ex = await import('../services/whatsappExport.js');
  const img = (n) => Buffer.concat([JPEG, Buffer.from(`photo-${n}`)]);
  const chat = [
    '‎[30/12/2025, 09:00:00] בריא: ‎<attached: 00000001-PHOTO-2025-12-30-09-00-00.jpg>',
    '[05/01/2026, 10:22:33] בריא: ‎<attached: 00000002-PHOTO-2026-01-05-10-22-33.jpg>',
    '[06/01/2026, 11:00:00] בריא: שולם במזומן',
    '‎[07/01/2026, 12:00:00] בריא: ‎<attached: 00000003-invoice.pdf>',
    '[08/01/2026, 08:00:00] רואה החשבון: ‎<attached: 00000004-PHOTO-2026-01-08-08-00-00.jpg>',
    '[09/01/2026, 08:00:00] בריא: ‎<attached: 00000005-AUDIO-2026-01-09.opus>',
  ].join('\n');
  const first = makeZip([
    ['_chat.txt', chat],
    ['00000001-PHOTO-2025-12-30-09-00-00.jpg', img(1)],
    ['00000002-PHOTO-2026-01-05-10-22-33.jpg', img(2)],
    ['00000003-invoice.pdf', PDF],
    ['00000004-PHOTO-2026-01-08-08-00-00.jpg', img(4)],
    ['00000005-AUDIO-2026-01-09.opus', 'voice'],
  ]);

  const up = ex.saveExport(first);
  assert.equal(up.files, 4, 'images and PDFs only');
  assert.deepEqual(up.senders, [{ name: 'בריא', files: 3 }, { name: 'רואה החשבון', files: 1 }]);
  assert.equal(up.from, '2025-12-30');

  let n = 0;
  reading = () => invoice({ invoice_number: String(++n) });
  const job = ex.importExport({ uploadId: up.uploadId, sender: 'בריא', since: '2026-01-01' });
  assert.equal(job.found, 2);
  while (wa.whatsappStatus().importJob.running) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(wa.whatsappStatus().importJob.results, { added: 2 });
  const rows = db.prepare("SELECT received_at, mime_type FROM expense_intake ORDER BY received_at").all();
  assert.equal(rows[0].received_at, '2026-01-05T08:22:33.000Z', 'time from the chat, Israel time');
  assert.equal(rows[1].mime_type, 'application/pdf');

  // A week later: the same chat exported again, with one new invoice
  const again = makeZip([
    ['_chat.txt', `${chat}\n[20/01/2026, 09:30:00] בריא: ‎<attached: 00000006-PHOTO-2026-01-20-09-30-00.jpg>`],
    ['00000002-PHOTO-2026-01-05-10-22-33.jpg', img(2)],
    ['00000003-invoice.pdf', PDF],
    ['00000006-PHOTO-2026-01-20-09-30-00.jpg', img(6)],
  ]);
  const up2 = ex.saveExport(again);
  ex.importExport({ uploadId: up2.uploadId, sender: 'בריא', since: '2026-01-01' });
  while (wa.whatsappStatus().importJob.running) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(wa.whatsappStatus().importJob.results, { ignored: 2, added: 1 });
  assert.equal(expenses().length, 3);

  assert.throws(() => ex.saveExport(Buffer.from('not a zip')), /ZIP/);
  assert.throws(() => ex.importExport({ uploadId: '../../etc', since: '' }), /העלו אותו שוב/);
});

test('Android export lines are read too', async () => {
  const { parseChat } = await import('../services/whatsappExport.js');
  const [m] = parseChat('26/11/2026, 10:22 - בריא: IMG-20261126-WA0001.jpg (הקובץ מצורף)');
  assert.deepEqual([m.date, m.sender], ['2026-11-26', 'בריא']);
});

test('iPhone export with month first and AM/PM, and an export made without media', async () => {
  const ex = await import('../services/whatsappExport.js');
  const msgs = ex.parseChat('[10/13/26, 8:55:16 PM] את/ה: ‎<attached: 00000003-PHOTO-2026-10-13.jpg>\n[11/2/26, 9:05:00 AM] הנהלת חשבונות: התקבל');
  assert.deepEqual(msgs.map((m) => [m.at, m.sender]), [['2026-10-13T20:55:16', 'את/ה'], ['2026-11-02T09:05:00', 'הנהלת חשבונות']]);
  const noMedia = makeZip([['chat.txt', '[10/13/26, 8:55:16 PM] את/ה: <התמונה הושמטה>\n[10/14/26, 9:00:00 AM] את/ה: <המסמך הושמט> scan.pdf']]);
  assert.throws(() => ex.saveExport(noMedia), /בלי מדיה: 2/);
});

test('the owner\'s types and corrected suppliers are passed to Claude for the next invoices', async () => {
  const { insertTransaction, updateTransaction } = await import('../financeStore.js');
  db.prepare("INSERT OR IGNORE INTO finance_types (kind, name) VALUES ('expense', 'גז')").run();
  const row = insertTransaction(parseTransaction({ kind: 'expense', date: '2026-11-09', category: 'אחר', subcategory: 'הוצאה שוטפת', amount_agorot: 18000, supplier: 'תן גז המושבות' }), { source: 'whatsapp' });
  updateTransaction(row.id, parseTransaction({ ...row, category: 'גז' }));

  await wa.processNotification(sent());
  const ex = calls.find((c) => c.extract).extract;
  assert.ok(ex.types.includes('גז') && ex.types.includes('חומרי גלם'));
  assert.deepEqual({ ...ex.known.find((k) => k.supplier === 'תן גז המושבות') }, { supplier: 'תן גז המושבות', category: 'גז', subcategory: 'הוצאה שוטפת' });
});

test('a shared type (water 1/6) records the business part and keeps the invoice total, for new and existing rows', async () => {
  const fs = await import('../financeStore.js');
  const old = fs.insertTransaction(fs.parseTransaction({ kind: 'expense', date: '2026-10-01', category: 'מים', amount_agorot: 60000, supplier: 'החברה לפיתוח קיסריה' }));
  assert.equal(old.amount_agorot, 60000);

  const r = fs.setShare('מים', 1, 6);
  assert.equal(r.updated, 1);
  let row = fs.getTransaction(old.id);
  assert.deepEqual([row.amount_agorot, row.full_amount_agorot, row.share], [10000, 60000, '1/6']);

  assert.equal(fs.setShare('מים', 1, 6).updated, 1);
  assert.equal(fs.getTransaction(old.id).amount_agorot, 10000, 'applying again does not shrink it twice');

  reading = invoice({ expense_type: 'מים', total: 4179.58, supplier: 'החברה לפיתוח קיסריה', invoice_number: '4252901' });
  assert.equal(await wa.processNotification(sent()), 'added');
  row = db.prepare("SELECT * FROM transactions WHERE invoice_number = '4252901'").get();
  assert.deepEqual([row.amount_agorot, row.full_amount_agorot, row.share], [69660, 417958, '1/6']);

  // Moved to a type without a share: the full amount comes back
  const moved = fs.updateTransaction(row.id, fs.parseTransaction({ ...row, category: 'אחר' }));
  assert.deepEqual([moved.amount_agorot, moved.full_amount_agorot, moved.share], [417958, 0, '']);

  fs.setShare('מים', 0, 0);
  assert.equal(fs.getTransaction(old.id).amount_agorot, 60000, 'removing the share restores the total');
});
