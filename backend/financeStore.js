// Finance rows (income and expenses): validation and storage, shared by the finance screen's API
// and by the WhatsApp invoice reader, so both follow the same rules.
import { db, nowIso } from './db.js';

const MAX_AMOUNT_AGOROT = 100_000_000_000; // 1 billion NIS: catches typos
export const MAX_TEXT = 60;
const EXPENSE_TEXT_FIELDS = ['supplier', 'payment_method', 'invoice_number'];

export const isRealDate = (d) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d ?? '')) return false;
  const parsed = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === d;
};

const clean = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');

/** Returns clean fields, or { error } with a message for the user. */
export function parseTransaction(body) {
  const { kind, date, category, subcategory = '', amount_agorot: amount } = body;
  if (!['income', 'expense'].includes(kind)) return { error: 'יש לבחור הכנסה או הוצאה' };
  if (!isRealDate(date)) return { error: 'תאריך לא תקין' };
  const isExpense = kind === 'expense';
  const cat = clean(category);
  const sub = isExpense ? clean(subcategory) : '';
  const extra = Object.fromEntries(EXPENSE_TEXT_FIELDS.map((f) => [f, isExpense ? clean(body[f]) : '']));
  if (!cat) return { error: isExpense ? 'יש לבחור סוג הוצאה' : 'יש לבחור מוצר או סיווג' };
  if ([cat, sub, ...Object.values(extra)].some((v) => v.length > MAX_TEXT)) return { error: `עד ${MAX_TEXT} תווים בכל שדה` };
  if (!Number.isSafeInteger(amount) || amount <= 0) return { error: 'הסכום חייב להיות גדול מאפס' };
  if (amount > MAX_AMOUNT_AGOROT) return { error: 'הסכום גדול מדי, בדקו שאין טעות הקלדה' };
  return { kind, date, category: cat, subcategory: sub, amount_agorot: amount, ...extra };
}

export const hydrateTransaction = (row) => row && ({
  ...row,
  source: row.source || 'manual',
  is_demo: !!row.is_demo,
  needs_review: !!row.needs_review,
});

export const getTransaction = (id) => hydrateTransaction(db.prepare('SELECT * FROM transactions WHERE id = ?').get(id));

/** Inserts a parsed row. meta: { source, receipt_file, needs_review } for rows read from invoices. */
export function insertTransaction(t, { source = 'manual', receipt_file = '', needs_review = false } = {}) {
  const { lastInsertRowid } = db.prepare(`
    INSERT INTO transactions (kind, date, category, subcategory, amount_agorot, supplier, payment_method, invoice_number, source, receipt_file, needs_review)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(t.kind, t.date, t.category, t.subcategory, t.amount_agorot, t.supplier ?? '', t.payment_method ?? '', t.invoice_number ?? '',
    source, receipt_file, needs_review ? 1 : 0);
  return getTransaction(lastInsertRowid);
}

/** Saving a row by hand also marks it as checked. */
export function updateTransaction(id, t) {
  db.prepare(`
    UPDATE transactions SET kind = ?, date = ?, category = ?, subcategory = ?, amount_agorot = ?,
      supplier = ?, payment_method = ?, invoice_number = ?, needs_review = 0, updated_at = ? WHERE id = ?
  `).run(t.kind, t.date, t.category, t.subcategory, t.amount_agorot, t.supplier, t.payment_method, t.invoice_number, nowIso(), id);
  return getTransaction(id);
}

/** An expense already recorded from the same invoice (same supplier and number, or same supplier, date and amount). */
export function findSameExpense(t) {
  if (!t.supplier) return null;
  const row = t.invoice_number
    ? db.prepare("SELECT id FROM transactions WHERE kind = 'expense' AND supplier = ? AND invoice_number = ? LIMIT 1").get(t.supplier, t.invoice_number)
    : db.prepare("SELECT id FROM transactions WHERE kind = 'expense' AND supplier = ? AND date = ? AND amount_agorot = ? LIMIT 1").get(t.supplier, t.date, t.amount_agorot);
  return row ? row.id : null;
}
