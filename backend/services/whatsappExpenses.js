// Expense invoices sent on WhatsApp.
// The owner sends a photo or PDF of every expense invoice to one WhatsApp number. GREEN-API is
// connected to the owner's WhatsApp (as a linked device) and keeps a notification for every message
// sent from the phone. This service pulls those notifications (no public address or tunnel needed),
// keeps only files sent to that number, has Claude read each one, and records it as an expense in
// "כספים ותזרים". Every file is kept in data/media/invoices and listed in expense_intake, so nothing
// is lost and the same message is never added twice.
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config.js';
import { db, nowIso, MEDIA_DIR } from '../db.js';
import { parseTransaction, insertTransaction, findSameExpense, MAX_TEXT } from '../financeStore.js';

export const INVOICE_DIR = path.join(MEDIA_DIR, 'invoices');
fs.mkdirSync(INVOICE_DIR, { recursive: true });

// ---------- configuration ----------

/** "050-123 4567", "+972501234567" and "972501234567" all become "972501234567". */
export function normalizePhone(raw) {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = `972${d.slice(1)}`;
  return d;
}
const targetPhone = () => normalizePhone(env('EXPENSES_WHATSAPP_PHONE'));
export const whatsappConfigured = () => !!(env('GREEN_API_ID_INSTANCE') && env('GREEN_API_TOKEN') && targetPhone());

const apiUrl = (method, suffix = '') =>
  `${env('GREEN_API_URL', 'https://api.green-api.com').replace(/\/$/, '')}/waInstance${env('GREEN_API_ID_INSTANCE')}/${method}/${env('GREEN_API_TOKEN')}${suffix}`;

// Replaceable in tests.
const deps = {
  fetch: (...a) => globalThis.fetch(...a),
  extract: async (args) => (await import('./claude.js')).extractExpense(args),
  prepareImage,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};
export const _setDeps = (over) => Object.assign(deps, over);

const state = { running: false, lastPollAt: null, lastError: null, account: null, warnings: [] };

// ---------- files ----------

/** The real type of a file, from its first bytes (WhatsApp's mime type is sometimes missing or generic). */
export function detectType(buf, hint = '') {
  const head = buf.subarray(0, 12);
  if (head.subarray(0, 4).toString('latin1') === '%PDF') return 'application/pdf';
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg';
  if (head[0] === 0x89 && head.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (head.subarray(4, 8).toString('latin1') === 'ftyp') return 'image/heic';
  return String(hint).toLowerCase();
}
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' };

/**
 * Phone photos: straightened by their EXIF rotation, scaled so the long side is at most 2400px
 * (sharper reading, and under Claude's size limit) and sent as JPEG.
 */
async function prepareImage(buf, type) {
  try {
    const sharp = (await import('sharp')).default;
    const out = await sharp(buf).rotate()
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 }).toBuffer();
    return { buf: out, type: 'image/jpeg' };
  } catch (err) {
    if (['image/jpeg', 'image/png', 'image/webp'].includes(type) && buf.length < 5 * 1024 * 1024) return { buf, type };
    throw new Error(`לא הצלחתי לפתוח את התמונה (${type || 'סוג לא ידוע'}). שלחו אותה כתמונה רגילה או כ-PDF`);
  }
}

const fileOnDisk = (publicPath) => path.join(INVOICE_DIR, path.basename(publicPath));

// ---------- intake ----------

const getIntake = (id) => {
  const r = db.prepare('SELECT * FROM expense_intake WHERE id = ?').get(id);
  return r && { ...r, extracted: JSON.parse(r.extracted || '{}') };
};
const setIntake = (id, fields) => {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE expense_intake SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => (typeof fields[k] === 'object' && fields[k] !== null ? JSON.stringify(fields[k]) : fields[k])), nowIso(), id);
};
const cut = (v) => String(v ?? '').trim().slice(0, MAX_TEXT);
const today = () => new Date().toISOString().slice(0, 10);

/**
 * What the owner already taught: the expense types in use (built in, added in the form, used in
 * entries) and, per supplier, the type and classification of its latest expense.
 */
export function expenseContext() {
  const types = [...new Set([
    ...BUILT_IN_TYPES,
    ...db.prepare("SELECT name FROM finance_types WHERE kind = 'expense' ORDER BY id").all().map((r) => r.name),
    ...db.prepare("SELECT DISTINCT category FROM transactions WHERE kind = 'expense'").all().map((r) => r.category),
  ])];
  const known = db.prepare(`
    SELECT supplier, category, subcategory FROM transactions t
    WHERE kind = 'expense' AND supplier != '' AND is_demo = 0
      AND id = (SELECT id FROM transactions WHERE kind = 'expense' AND supplier = t.supplier ORDER BY updated_at DESC, id DESC LIMIT 1)
    ORDER BY updated_at DESC LIMIT 60
  `).all();
  return { types, known };
}
const BUILT_IN_TYPES = ['חשמל', 'מים', 'מערכות טכנולוגיות', 'מנויים', 'חומרי גלם', 'שליחויות', 'אריזות', 'שכירות', 'שיווק ופרסום', 'שכר', 'אחר'];

/** Claude reads the file; the result becomes an expense (or the reason it did not). */
async function readInvoice(intakeId, buf, type, caption) {
  let file = { buf, type };
  if (type !== 'application/pdf') file = await deps.prepareImage(buf, type);
  const x = await deps.extract({ base64: file.buf.toString('base64'), mediaType: file.type, caption, ...expenseContext() });
  setIntake(intakeId, { extracted: x });

  if (!x.is_invoice) return setIntake(intakeId, { status: 'not_invoice', error: x.note || 'לא זוהה כחשבונית' });

  const t = parseTransaction({
    kind: 'expense',
    date: x.date,
    category: x.expense_type,
    subcategory: x.classification,
    amount_agorot: Math.round(Number(x.total) * 100),
    supplier: cut(x.supplier),
    payment_method: cut(x.payment_method),
    invoice_number: cut(x.invoice_number),
  });
  if (t.error) {
    const what = !(Number(x.total) > 0) ? 'הסכום' : 'התאריך';
    return setIntake(intakeId, { status: 'failed', error: `${what} לא זוהה בחשבונית${x.note ? ` (${x.note})` : ''}` });
  }

  const same = findSameExpense(t);
  if (same) return setIntake(intakeId, { status: 'duplicate', transaction_id: same, error: 'החשבונית כבר רשומה' });

  const needsReview = x.confidence === 'low' || t.date > today();
  const { file: publicFile } = getIntake(intakeId);
  const row = insertTransaction(t, { source: 'whatsapp', receipt_file: publicFile, needs_review: needsReview });
  setIntake(intakeId, { status: needsReview ? 'review' : 'added', transaction_id: row.id, error: needsReview ? (x.note || 'כדאי לבדוק את הפרטים') : '' });
}

async function askDownloadUrl(b) {
  const r = await deps.fetch(apiUrl('downloadFile'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chatId: b.senderData?.chatId, idMessage: b.idMessage }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.downloadUrl) throw new Error('GREEN-API לא החזיר קישור להורדת הקובץ');
  return data.downloadUrl;
}

/** The file of a message. The link is not always included (messages sent from the phone) and can
 * expire (old messages), so a new one is requested from GREEN-API when needed. */
async function downloadFile(b) {
  const url = b.messageData?.fileMessageData?.downloadUrl;
  if (url) {
    const r = await deps.fetch(url).catch(() => null);
    if (r?.ok) return Buffer.from(await r.arrayBuffer());
  }
  const r = await deps.fetch(await askDownloadUrl(b));
  if (!r.ok) throw new Error(`הורדת הקובץ נכשלה (${r.status})`);
  return Buffer.from(await r.arrayBuffer());
}

/**
 * Handles one GREEN-API notification. Returns what happened: 'ignored', or the intake status.
 * Only files sent from the phone to the configured number are read.
 */
export async function processNotification(n) {
  const b = n?.body ?? {};
  if (b.typeWebhook !== 'outgoingMessageReceived') return 'ignored';
  const to = String(b.senderData?.chatId ?? '').split('@')[0];
  if (!to || to !== targetPhone()) return 'ignored';
  const md = b.messageData ?? {};
  if (!['imageMessage', 'documentMessage'].includes(md.typeMessage)) return 'ignored';
  if (!b.idMessage) return 'ignored';

  const fd = md.fileMessageData ?? {};
  return intakeFile({
    key: b.idMessage,
    receivedAt: b.timestamp ? new Date(b.timestamp * 1000).toISOString() : nowIso(),
    mimeHint: fd.mimeType,
    caption: fd.caption,
    getBuffer: () => downloadFile(b),
  });
}

/**
 * Records one file and reads it as an invoice. key identifies the file for good (a WhatsApp message
 * id, or a content hash for files from a chat export): a key already handled returns 'ignored'.
 * Returns the intake status.
 */
export async function intakeFile({ key, receivedAt, mimeHint = '', caption = '', getBuffer }) {
  const res = db.prepare('INSERT OR IGNORE INTO expense_intake (message_id, received_at, mime_type, caption) VALUES (?, ?, ?, ?)')
    .run(key, receivedAt, String(mimeHint ?? ''), String(caption ?? '').slice(0, 500));
  if (!res.changes) return 'ignored'; // already handled
  const intakeId = Number(res.lastInsertRowid);

  try {
    const buf = await getBuffer();
    const type = detectType(buf, mimeHint);
    const name = `${receivedAt.slice(0, 10)}-${intakeId}.${EXT[type] ?? 'bin'}`;
    fs.writeFileSync(path.join(INVOICE_DIR, name), buf);
    setIntake(intakeId, { file: `/media/invoices/${name}`, mime_type: type });
    await readInvoice(intakeId, buf, type, caption ?? '');
  } catch (err) {
    setIntake(intakeId, { status: 'failed', error: String(err.message).slice(0, 300) });
  }
  return getIntake(intakeId).status;
}

/** Reads a file again (after a failure, or once the Claude key is added). */
export async function retryIntake(id) {
  const it = getIntake(id);
  if (!it) throw Object.assign(new Error('הקובץ לא נמצא'), { status: 404 });
  if (['added', 'review', 'duplicate'].includes(it.status)) return it;
  if (!it.file || !fs.existsSync(fileOnDisk(it.file))) throw Object.assign(new Error('הקובץ לא נשמר, אפשר להזין את ההוצאה ידנית'), { status: 400 });
  setIntake(id, { status: 'pending', error: '' });
  try {
    await readInvoice(id, fs.readFileSync(fileOnDisk(it.file)), it.mime_type, it.caption);
  } catch (err) {
    setIntake(id, { status: 'failed', error: String(err.message).slice(0, 300) });
  }
  return getIntake(id);
}

// ---------- importing many files (a chat export) ----------

const importJob = { running: false, since: null, startedAt: null, finishedAt: null, found: 0, done: 0, results: {}, error: null };

/**
 * Runs tasks (each returns an intake status) one after another in the background.
 * Progress is in whatsappStatus().importJob.
 */
export function startImportJob(meta, tasks) {
  if (importJob.running) throw Object.assign(new Error('ייבוא כבר רץ, חכו שיסתיים'), { status: 409 });
  Object.assign(importJob, { ...meta, running: true, startedAt: nowIso(), finishedAt: null, found: tasks.length, done: 0, results: {}, error: null });
  (async () => {
    try {
      for (const task of tasks) {
        const result = await task().catch(() => 'failed');
        importJob.results[result] = (importJob.results[result] ?? 0) + 1;
        importJob.done += 1;
      }
    } catch (err) {
      importJob.error = err.message;
    } finally {
      importJob.running = false;
      importJob.finishedAt = nowIso();
    }
  })();
  return { ...importJob };
}

export const dismissIntake = (id) => setIntake(id, { status: 'dismissed' });

const maskPhone = (p) => (p.length > 6 ? `${p.slice(0, 5)}•••${p.slice(-3)}` : p);

export function whatsappStatus() {
  const rows = (sql) => db.prepare(sql).all().map((r) => ({ ...r, extracted: JSON.parse(r.extracted || '{}') }));
  return {
    configured: whatsappConfigured(),
    phone: maskPhone(targetPhone()),
    running: state.running,
    account: state.account,
    lastPollAt: state.lastPollAt,
    lastError: state.lastError,
    warnings: state.warnings,
    importJob: importJob.startedAt ? { ...importJob } : null,
    // Files that did not become an expense and were not dismissed
    attention: rows("SELECT * FROM expense_intake WHERE status IN ('failed', 'not_invoice', 'pending') ORDER BY received_at DESC LIMIT 30"),
    recent: rows("SELECT * FROM expense_intake WHERE status != 'dismissed' ORDER BY received_at DESC LIMIT 10"),
    counts: Object.fromEntries(db.prepare('SELECT status, COUNT(*) AS n FROM expense_intake GROUP BY status').all().map((r) => [r.status, r.n])),
  };
}

// ---------- polling ----------

async function checkAccount() {
  const warnings = [];
  try {
    const st = await deps.fetch(apiUrl('getStateInstance')).then((r) => r.json());
    state.account = st.stateInstance ?? null;
    if (state.account !== 'authorized') warnings.push('הווטסאפ לא מחובר ל-GREEN-API: סרקו את קוד ה-QR ב-console.green-api.com');
    const s = await deps.fetch(apiUrl('getSettings')).then((r) => r.json());
    if (s.outgoingMessageWebhook !== 'yes') warnings.push('ב-GREEN-API כבויה ההתראה על הודעות שנשלחות מהטלפון (outgoingMessageWebhook)');
    if (s.webhookUrl) warnings.push('ב-GREEN-API מוגדרת כתובת Webhook, ולכן ההתראות לא מגיעות למערכת. מחקו אותה בהגדרות האינסטנס');
  } catch (err) {
    warnings.push(`לא הצלחתי להתחבר ל-GREEN-API: ${err.message}`);
  }
  state.warnings = warnings;
  for (const w of warnings) console.warn(`[whatsapp] ${w}`);
}

export function startWhatsappExpenses() {
  if (!whatsappConfigured()) {
    console.log('[whatsapp] invoices: off (set GREEN_API_* and EXPENSES_WHATSAPP_PHONE in backend/.env)');
    return;
  }
  if (state.running) return;
  state.running = true;
  console.log(`[whatsapp] invoices: listening for files sent to ${maskPhone(targetPhone())}`);
  checkAccount();
  setInterval(checkAccount, 30 * 60 * 1000).unref();

  (async () => {
    while (state.running) {
      let n = null;
      try {
        const r = await deps.fetch(apiUrl('receiveNotification', '?receiveTimeout=20'), { signal: AbortSignal.timeout(45_000) });
        if (!r.ok) throw new Error(`GREEN-API ${r.status}`);
        const text = await r.text();
        n = text && text !== 'null' ? JSON.parse(text) : null;
        state.lastPollAt = nowIso();
        state.lastError = null;
      } catch (err) {
        state.lastError = err.message;
        await deps.sleep(30_000);
        continue;
      }
      if (!n) continue;
      try {
        const result = await processNotification(n);
        if (result !== 'ignored') console.log(`[whatsapp] invoice -> ${result}`);
      } catch (err) {
        console.error('[whatsapp]', err.message);
      }
      // Removed from GREEN-API's queue either way: the file and its status are kept here.
      await deps.fetch(apiUrl('deleteNotification', `/${n.receiptId}`), { method: 'DELETE' }).catch(() => {});
    }
  })();
}
