import express, { Router } from 'express';
import { db } from '../db.js';
import { providerIncome } from '../accounting/financeIncome.js';
import {
  parseTransaction, hydrateTransaction, getTransaction, insertTransaction, updateTransaction, getShares, setShare,
} from '../financeStore.js';
import { whatsappStatus, retryIntake, dismissIntake } from '../services/whatsappExpenses.js';
import { saveExport, importExport } from '../services/whatsappExport.js';

const router = Router();
const MAX_TEXT = 60;

router.get('/transactions', (req, res) => {
  const { from, to, kind } = req.query;
  let sql = 'SELECT * FROM transactions WHERE 1=1';
  const args = [];
  if (from) { sql += ' AND date >= ?'; args.push(String(from)); }
  if (to) { sql += ' AND date <= ?'; args.push(String(to)); }
  if (kind) { sql += ' AND kind = ?'; args.push(String(kind)); }
  sql += ' ORDER BY date DESC, id DESC';
  const manual = db.prepare(sql).all(...args).map(hydrateTransaction);
  // Income from Morning is read from the synced receipts (read-only here), never copied.
  const morning = kind === 'expense' ? [] : providerIncome({ from: from ? String(from) : null, to: to ? String(to) : null });
  res.json([...manual, ...morning].sort((a, b) => b.date.localeCompare(a.date)));
});

router.post('/transactions', (req, res) => {
  const t = parseTransaction(req.body);
  if (t.error) return res.status(400).json({ error: t.error });
  res.json(insertTransaction(t));
});

router.put('/transactions/:id', (req, res) => {
  const row = getTransaction(req.params.id);
  if (!row) return res.status(404).json({ error: 'הרשומה לא נמצאה' });
  const t = parseTransaction({ ...row, ...req.body });
  if (t.error) return res.status(400).json({ error: t.error });
  res.json(updateTransaction(row.id, t));
});

router.delete('/transactions/:id', (req, res) => {
  db.prepare('DELETE FROM transactions WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Types the owner added, plus types already used in entries (typed before this list existed).
const listTypes = (kind) => [...new Set([
  ...db.prepare('SELECT name FROM finance_types WHERE kind = ? ORDER BY id').all(kind).map((r) => r.name),
  ...db.prepare('SELECT DISTINCT category FROM transactions WHERE kind = ? ORDER BY category').all(kind).map((r) => r.category),
])];

router.get('/types', (req, res) => {
  const kind = String(req.query.kind ?? '');
  if (!['income', 'expense'].includes(kind)) return res.status(400).json({ error: 'סוג לא תקין' });
  res.json(listTypes(kind));
});

router.post('/types', (req, res) => {
  const { kind } = req.body;
  const name = String(req.body.name ?? '').trim().replace(/\s+/g, ' ');
  if (!['income', 'expense'].includes(kind)) return res.status(400).json({ error: 'סוג לא תקין' });
  if (!name) return res.status(400).json({ error: 'יש להקליד שם' });
  if (name.length > MAX_TEXT) return res.status(400).json({ error: `עד ${MAX_TEXT} תווים` });
  db.prepare('INSERT OR IGNORE INTO finance_types (kind, name) VALUES (?, ?)').run(kind, name);
  res.json({ name, types: listTypes(kind) });
});

// Business part of expenses shared with the home (e.g. מים 1/6).
router.get('/shares', (req, res) => res.json(getShares()));

router.put('/shares', (req, res) => {
  const r = setShare(req.body.category, Number(req.body.numerator), Number(req.body.denominator));
  if (r.error) return res.status(400).json({ error: r.error });
  res.json(r);
});

// Removes only the sample rows, so real entries are not mixed with them in the totals.
router.delete('/demo', (req, res) => {
  db.prepare('DELETE FROM transactions WHERE is_demo = 1').run();
  res.json({ ok: true });
});

// Invoices sent on WhatsApp: connection state and the ones that need attention.
router.get('/whatsapp', (req, res) => res.json(whatsappStatus()));

router.post('/whatsapp/intake/:id/retry', async (req, res, next) => {
  try { res.json(await retryIntake(Number(req.params.id))); } catch (e) { next(e); }
});

// Invoices sent before the connection, from a WhatsApp chat export (ZIP): upload, then import.
router.post('/whatsapp/export', express.raw({ type: () => true, limit: '500mb' }), (req, res, next) => {
  try { res.json(saveExport(req.body)); } catch (e) { next(e); }
});

router.post('/whatsapp/export/import', (req, res, next) => {
  try {
    const { uploadId, sender, since } = req.body;
    res.json(importExport({ uploadId: String(uploadId ?? ''), sender: sender ? String(sender) : '', since: since ? String(since) : '' }));
  } catch (e) { next(e); }
});

router.delete('/whatsapp/intake/:id', (req, res) => {
  dismissIntake(Number(req.params.id));
  res.json({ ok: true });
});

export default router;
