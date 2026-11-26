// Invoices from a WhatsApp chat export ("ייצוא צ'אט" with media: a ZIP with _chat.txt and the files).
// Used for invoices sent before the GREEN-API connection, which WhatsApp does not share with it.
// Each file is identified by a hash of its content, so exporting the same chat again later only adds
// the new files; an invoice that also arrived live is caught as the same invoice (same supplier and
// number, or same supplier, date and amount).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DATA_DIR } from '../db.js';
import { intakeFile, startImportJob } from './whatsappExpenses.js';

const UPLOAD_DIR = path.join(DATA_DIR, 'imports');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const FILE_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic', '.pdf': 'application/pdf' };
const typeOf = (name) => FILE_TYPES[path.extname(name).toLowerCase()] ?? null;
const err = (message, status = 400) => Object.assign(new Error(message), { status });

// ---------- ZIP (stored and deflated entries, as WhatsApp writes them) ----------

export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw err('הקובץ אינו ZIP תקין. מייצאים מהווטסאפ: צ\'אט ← ייצוא צ\'אט ← צירוף מדיה');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw err('קובץ ה-ZIP פגום');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    entries.push({
      name: name.split('/').pop(),
      read: () => {
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const data = buf.subarray(start, start + size);
        if (method === 0) return Buffer.from(data);
        if (method === 8) return zlib.inflateRawSync(data);
        throw err(`שיטת דחיסה לא נתמכת בקובץ ${name}`);
      },
    });
  }
  return entries;
}

// ---------- _chat.txt ----------

const MARKS = /[‎‏‪-‮﻿]/g;
// "[05/01/2026, 10:22:33] בריא: ..." or "[10/13/26, 8:55:16 PM] את/ה: ..." (iPhone, by phone settings),
// "05/01/2026, 10:22 - בריא: ..." (Android)
const LINE = /^\[?(\d{1,2})[./-](\d{1,2})[./-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?\]?\s*(?:-\s*)?([^:]+?):\s(.*)$/i;

/**
 * Messages of the export: { date: 'YYYY-MM-DD', at, sender, text }. The date order follows the phone's
 * settings: month first when a number above 12 appears only in the second place, otherwise day first.
 */
export function parseChat(text) {
  const rows = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(MARKS, '');
    const m = line.match(LINE);
    if (m) rows.push({ m, text: m[9] });
    else if (rows.length) rows[rows.length - 1].text += `\n${line}`;
  }
  const monthFirst = rows.some(({ m }) => Number(m[2]) > 12) && !rows.some(({ m }) => Number(m[1]) > 12);
  return rows.map(({ m, text: body }) => {
    const [, a, b, y, h, mi, se, ampm, sender] = m;
    const [d, mo] = monthFirst ? [b, a] : [a, b];
    let hour = Number(h);
    if (ampm) hour = (hour % 12) + (/p/i.test(ampm) ? 12 : 0);
    const year = y.length === 2 ? `20${y}` : y;
    const date = `${year}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
    return { date, at: `${date}T${String(hour).padStart(2, '0')}:${mi}:${se ?? '00'}`, sender: sender.trim(), text: body };
  });
}

/** The date in a WhatsApp media file name, e.g. "00000012-PHOTO-2026-01-05-10-22-33.jpg" or "IMG-20260105-WA0003.jpg". */
function dateFromName(name) {
  const a = name.match(/(20\d\d)-(\d\d)-(\d\d)/);
  if (a) return `${a[1]}-${a[2]}-${a[3]}`;
  const b = name.match(/-(20\d\d)(\d\d)(\d\d)-WA/);
  return b ? `${b[1]}-${b[2]}-${b[3]}` : null;
}

// ---------- upload and import ----------

/**
 * Saves an uploaded export and describes it: who sent the invoice files, and from which date.
 * Returns { uploadId, files, senders: [{ name, files }], from, to }.
 */
export function saveExport(buf) {
  if (!buf?.length) throw err('לא התקבל קובץ');
  const files = describe(buf);
  if (!files.length) {
    const omitted = omittedCount(buf);
    throw err(omitted
      ? `הייצוא נעשה בלי מדיה: ${omitted} תמונות וקבצים הושמטו ממנו. מייצאים שוב ובוחרים "צירוף מדיה"`
      : 'לא נמצאו בקובץ תמונות או PDF. בייצוא צריך לבחור "צירוף מדיה"');
  }
  const uploadId = crypto.randomBytes(8).toString('hex');
  fs.writeFileSync(path.join(UPLOAD_DIR, `${uploadId}.zip`), buf);
  const senders = {};
  for (const f of files) senders[f.sender] = (senders[f.sender] ?? 0) + 1;
  const dates = files.map((f) => f.date).filter(Boolean).sort();
  return {
    uploadId,
    files: files.length,
    senders: Object.entries(senders).map(([name, n]) => ({ name, files: n })).sort((a, b) => b.files - a.files),
    from: dates[0] ?? null,
    to: dates[dates.length - 1] ?? null,
  };
}

/** How many files WhatsApp left out of an export made without media. */
function omittedCount(buf) {
  const chat = readZip(buf).find((e) => /\.txt$/i.test(e.name));
  if (!chat) return 0;
  return (chat.read().toString('utf8').match(/<[^>]*(?:הושמט|omitted)[^>]*>/gi) ?? []).length;
}

/** Invoice files in the export, with who sent each and when (from _chat.txt, or the file name). */
function describe(buf) {
  const entries = readZip(buf);
  const chat = entries.find((e) => /\.txt$/i.test(e.name));
  const messages = chat ? parseChat(chat.read().toString('utf8')) : [];
  return entries.filter((e) => typeOf(e.name)).map((e) => {
    const msg = messages.find((m) => m.text.includes(e.name));
    const caption = msg ? msg.text.replace(/<[^>]*>/g, '').replace(e.name, '').replace(/\((?:file attached|הקובץ מצורף)\)/i, '').trim() : '';
    return {
      entry: e,
      sender: msg?.sender ?? 'לא ידוע',
      date: msg?.date ?? dateFromName(e.name),
      at: msg?.at ?? null,
      caption,
    };
  });
}

/** Reads the invoices in a saved export, sent by `sender` from `since` (YYYY-MM-DD), in the background. */
export function importExport({ uploadId, sender, since }) {
  if (!/^[a-f0-9]{16}$/.test(uploadId ?? '')) throw err('קובץ לא נמצא, העלו אותו שוב');
  const file = path.join(UPLOAD_DIR, `${uploadId}.zip`);
  if (!fs.existsSync(file)) throw err('קובץ לא נמצא, העלו אותו שוב');
  if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) throw err('תאריך לא תקין');

  const files = describe(fs.readFileSync(file))
    .filter((f) => (!sender || f.sender === sender) && (!since || !f.date || f.date >= since))
    .sort((a, b) => String(a.at ?? a.date).localeCompare(String(b.at ?? b.date)));

  const tasks = files.map((f) => async () => {
    const data = f.entry.read();
    return intakeFile({
      key: `file:${crypto.createHash('sha256').update(data).digest('hex')}`,
      receivedAt: f.at ? new Date(`${f.at}+02:00`).toISOString() : `${f.date ?? new Date().toISOString().slice(0, 10)}T12:00:00.000Z`,
      mimeHint: typeOf(f.entry.name),
      caption: f.caption,
      getBuffer: async () => data,
    });
  });
  return startImportJob({ since: since || null, source: 'export' }, tasks);
}
