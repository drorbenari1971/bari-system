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
  const full = Number(body.full_amount_agorot) || 0;
  return withShare({ kind, date, category: cat, subcategory: sub, amount_agorot: amount, full_amount_agorot: full, ...extra });
}

// ---------- business part of shared expenses ----------

export const getShares = () => db.prepare('SELECT category, numerator, denominator FROM expense_shares ORDER BY category').all()
  .map((r) => ({ ...r }));
const shareOf = (category) => db.prepare('SELECT numerator, denominator FROM expense_shares WHERE category = ?').get(category);

/**
 * For an expense type with a business part (e.g. מים 1/6) the invoice total goes to full_amount_agorot
 * and amount_agorot is that part of it. The total is the base: amount_agorot when the row was not
 * shared before, full_amount_agorot once it is, so applying again never shrinks it twice.
 */
export function withShare(t) {
  const base = t.full_amount_agorot > 0 ? t.full_amount_agorot : t.amount_agorot;
  const s = t.kind === 'expense' ? shareOf(t.category) : null;
  if (!s) return { ...t, amount_agorot: base, full_amount_agorot: 0, share: '' };
  return {
    ...t,
    full_amount_agorot: base,
    amount_agorot: Math.max(1, Math.round((base * s.numerator) / s.denominator)),
    share: `${s.numerator}/${s.denominator}`,
  };
}

/** Sets (or, with numerator 0, removes) the business part of a type, and applies it to its expenses. */
export function setShare(category, numerator, denominator) {
  const cat = clean(category);
  if (!cat) return { error: 'יש לבחור סוג הוצאה' };
  if (numerator === 0) db.prepare('DELETE FROM expense_shares WHERE category = ?').run(cat);
  else {
    if (!Number.isInteger(numerator) || !Number.isInteger(denominator) || numerator < 1 || denominator < numerator) return { error: 'חלק לא תקין, למשל 1 מתוך 6' };
    db.prepare('INSERT OR REPLACE INTO expense_shares (category, numerator, denominator) VALUES (?, ?, ?)').run(cat, numerator, denominator);
  }
  const rows = db.prepare("SELECT * FROM transactions WHERE kind = 'expense' AND category = ?").all(cat);
  const upd = db.prepare('UPDATE transactions SET amount_agorot = ?, full_amount_agorot = ?, share = ?, updated_at = ? WHERE id = ?');
  for (const r of rows) {
    const t = withShare(r);
    upd.run(t.amount_agorot, t.full_amount_agorot, t.share, nowIso(), r.id);
  }
  return { shares: getShares(), updated: rows.length };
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
    INSERT INTO transactions (kind, date, category, subcategory, amount_agorot, supplier, payment_method, invoice_number, source, receipt_file, needs_review, full_amount_agorot, share)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(t.kind, t.date, t.category, t.subcategory, t.amount_agorot, t.supplier ?? '', t.payment_method ?? '', t.invoice_number ?? '',
    source, receipt_file, needs_review ? 1 : 0, t.full_amount_agorot ?? 0, t.share ?? '');
  return getTransaction(lastInsertRowid);
}

/** Saving a row by hand also marks it as checked. */
export function updateTransaction(id, t) {
  db.prepare(`
    UPDATE transactions SET kind = ?, date = ?, category = ?, subcategory = ?, amount_agorot = ?,
      supplier = ?, payment_method = ?, invoice_number = ?, full_amount_agorot = ?, share = ?, needs_review = 0, updated_at = ? WHERE id = ?
  `).run(t.kind, t.date, t.category, t.subcategory, t.amount_agorot, t.supplier, t.payment_method, t.invoice_number,
    t.full_amount_agorot ?? 0, t.share ?? '', nowIso(), id);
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
