// "הזמנה חדשה": customer intake (existing or new), order lines from the Morning catalog, payment,
// and a receipt issued in Morning. Preview first; issuing asks for a final confirmation, because a
// receipt cannot be deleted. Each opened form has its own order key, so a repeated submit never
// issues a second receipt.
//
// Payment: either the money was already received (the receipt is issued here, as before), or it is
// collected through Morning's payment page ("שלח בקשת תשלום"; Morning issues the receipt after payment).
// The payment methods come from the server (paymentMethods.js), never from a list in this file.
//
// The customer step finds the right path by itself: while a new customer is typed, an existing one
// with the same phone, email or name is found (GET /customers/match) and the form moves to it; a search
// that finds nobody offers to continue as a new customer with what was typed. The server checks again
// on submit, so a duplicate customer is never created.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, Eye, FileCheck2, Search, AlertTriangle, CheckCircle2, ExternalLink, RotateCcw, Info, X, UserPlus, Send } from 'lucide-react';
import { api } from '../../api.js';
import { Modal, ErrorNote, Spinner } from '../../components/ui.jsx';
import { parseAmount, amountToInput, toDateInput } from '../../financeSummary.js';
import { fmtMoney } from './customerFormat.js';
import PaymentRequestStatus from './PaymentRequestStatus.jsx';

/** Methods that print no reference on the receipt. */
const NO_REFERENCE = ['bank_transfer', 'cash', 'card'];
const MATCH_DELAY_MS = 400;
const EMPTY_CUSTOMER = { name: '', mobile: '', email: '', address: '', city: '', taxId: '', remarks: '' };
const MATCH_LABEL = { phone: 'אותו טלפון', email: 'אותו מייל', name: 'אותו שם' };
const digitsOf = (v) => String(v ?? '').replace(/\D/g, '');
const looksLikeEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v ?? '').trim());

/** Text typed in the customer search, put in the matching field of a new customer. */
function fieldsFromSearch(text) {
  const v = text.trim();
  if (v.includes('@')) return { email: v };
  if (/^[\d\s\-+()]+$/.test(v) && digitsOf(v).length >= 7) return { mobile: v };
  return { name: v };
}

const emptyLine = () => ({ key: crypto.randomUUID(), itemId: '', description: '', quantity: '1', price: '' });
const lineTotal = (l) => {
  const q = Number(l.quantity);
  const p = parseAmount(l.price);
  return Number.isFinite(q) && q > 0 && p ? Math.round(q * p) : 0;
};

function Field({ label, children, hint }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-0.5 block text-xs text-charcoal-400">{hint}</span>}
    </label>
  );
}

/** A short, non-blocking message above the customer fields. */
function Banner({ notice, onClose }) {
  if (!notice) return null;
  const tone = notice.tone === 'warn' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-sky-200 bg-sky-50 text-sky-900';
  return (
    <div className={`mb-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-sm ${tone}`} role="status">
      {notice.tone === 'warn' ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" />}
      <span className="flex-1">{notice.text}</span>
      <button type="button" className="-m-1 p-1 opacity-60 hover:opacity-100" onClick={onClose} aria-label="סגירת ההודעה"><X className="h-3.5 w-3.5" /></button>
    </div>
  );
}

/** Several possible matches: the owner picks one (or goes on with a new customer). */
function Candidates({ found, onPick, onDismiss }) {
  if (!found?.customers.length) return null;
  return (
    <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
      <div className="mb-2 flex items-start justify-between gap-2">
        <span className="font-medium">
          {found.customers.length === 1 ? 'יש במערכת לקוח' : `יש במערכת ${found.customers.length} לקוחות`} עם {MATCH_LABEL[found.match]}. אם זה אחד מהם, בחרו אותו:
        </span>
        <button type="button" className="-m-1 p-1 opacity-60 hover:opacity-100" onClick={onDismiss} aria-label="סגירה"><X className="h-3.5 w-3.5" /></button>
      </div>
      <ul className="divide-y divide-amber-100 overflow-hidden rounded-lg border border-amber-100 bg-surface">
        {found.customers.map((c) => (
          <li key={c.id}>
            <button type="button" className="w-full px-3 py-2 text-right text-charcoal-800 hover:bg-sage-50/60" onClick={() => onPick(c)}>
              <span className="font-medium" dir="auto">{c.name || 'ללא שם'}</span>
              <span className="text-xs text-charcoal-500">{c.phone && <span dir="ltr"> · {c.phone}</span>}{c.email && <span dir="ltr"> · {c.email}</span>} · {c.purchases} רכישות</span>
            </button>
          </li>
        ))}
      </ul>
      {found.match === 'name' && <p className="mt-2 text-xs">לקוח אחר עם אותו שם? הוסיפו טלפון או מייל והמשיכו כלקוח חדש.</p>}
    </div>
  );
}

/** Pick an existing customer by searching the synced customers; nobody found: continue as a new customer. */
function CustomerPicker({ value, onChange, onCreateNew }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState({ q: null, items: [] });
  useEffect(() => {
    if (value) return undefined;
    const query = q.trim();
    const t = setTimeout(() => {
      api.get(`/accounting/customers?${new URLSearchParams({ q: query, pageSize: '8', sort: 'last_purchase' })}`)
        .then((r) => setResults({ q: query, items: r.items }))
        .catch(() => setResults({ q: query, items: [] }));
    }, 250);
    return () => clearTimeout(t);
  }, [q, value]);
  const notFound = !!q.trim() && results.q === q.trim() && !results.items.length;

  if (value) {
    return (
      <div className="flex items-center justify-between rounded-xl border border-sage-200 bg-sage-50 px-3 py-2 text-sm">
        <span><span className="font-medium" dir="auto">{value.name}</span>{value.phone && <span className="text-charcoal-500" dir="ltr"> · {value.phone}</span>}{value.email && <span className="text-charcoal-500" dir="ltr"> · {value.email}</span>}</span>
        <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => onChange(null)}>החלפה</button>
      </div>
    );
  }
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-charcoal-400" />
        <input autoFocus className="input pr-9" placeholder="חיפוש לפי שם, טלפון או מייל" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {notFound ? (
        <div className="mt-2 rounded-xl border border-charcoal-100 px-3 py-3 text-sm">
          <p className="text-charcoal-600">לא נמצא לקוח במערכת.</p>
          <button type="button" className="btn-secondary mt-2 px-3 py-1.5" onClick={() => onCreateNew(q)}><UserPlus className="h-4 w-4" /> צור כלקוח חדש</button>
          <p className="mt-1 text-xs text-charcoal-400">מה שהקלדתם יועבר לטופס הלקוח החדש.</p>
        </div>
      ) : (
      <ul className="mt-2 max-h-48 divide-y divide-charcoal-100 overflow-y-auto rounded-xl border border-charcoal-100 text-sm">
        {results.items.map((c) => (
          <li key={c.id}>
            <button type="button" className="w-full px-3 py-2 text-right hover:bg-sage-50/60" onClick={() => onChange(c)}>
              <span dir="auto">{c.name || 'ללא שם'}</span>
              <span className="text-xs text-charcoal-400"> · {c.purchases} רכישות{c.phone ? ` · ${c.phone}` : ''}</span>
            </button>
          </li>
        ))}
        {!results.items.length && <li className="px-3 py-2 text-charcoal-400">{results.q === null ? 'מחפש…' : 'אין לקוחות עדיין'}</li>}
      </ul>
      )}
    </div>
  );
}

export default function NewOrderForm({ open, onClose, presetCustomer = null, onIssued }) {
  const today = toDateInput(new Date());
  const [orderKey, setOrderKey] = useState(() => crypto.randomUUID());
  const [connectionId, setConnectionId] = useState(null);
  const [catalog, setCatalog] = useState([]);
  const [mode, setMode] = useState(presetCustomer ? 'existing' : 'new');
  const [picked, setPicked] = useState(presetCustomer);
  const [nc, setNc] = useState(EMPTY_CUSTOMER);
  const [notice, setNotice] = useState(null);
  const [candidates, setCandidates] = useState(null);
  const checkedKey = useRef('');
  const [lines, setLines] = useState([emptyLine()]);
  const [pay, setPay] = useState({ option: '', date: today, reference: '' });
  const [methods, setMethods] = useState([]);
  const [collectionEnabled, setCollectionEnabled] = useState(false);
  const [collect, setCollect] = useState({ on: false, method: '', sendEmail: false });
  const [receipt, setReceipt] = useState({ date: today, description: '', remarks: '', sendEmail: false });
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!open) return;
    api.get('/accounting/connections').then((list) => {
      const conn = list.find((c) => c.enabled && c.provider === 'morning');
      if (!conn) { setError('אין חיבור פעיל ל-Morning. הגדירו אותו בלשונית "סנכרון והגדרות".'); return; }
      setConnectionId(conn.id);
      api.get(`/accounting/orders/catalog?connectionId=${conn.id}`).then(setCatalog).catch((e) => setError(`לא ניתן לטעון את קטלוג המוצרים: ${e.message}`));
      api.get(`/accounting/payment-methods?connectionId=${conn.id}`).then((r) => {
        const enabled = r.methods.filter((m) => m.enabled);
        setMethods(enabled);
        setCollectionEnabled(r.collectionEnabled && enabled.some((m) => m.channel === 'provider'));
        setPay((p) => (p.option ? p : { ...p, option: (enabled.find((m) => m.id === 'bit') ?? enabled[0])?.id ?? '' }));
        setCollect((c) => (c.method ? c : { ...c, method: enabled.find((m) => m.channel === 'provider')?.id ?? '' }));
      }).catch((e) => setError(`לא ניתן לטעון את אמצעי התשלום: ${e.message}`));
    }).catch((e) => setError(e.message));
  }, [open]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const switchToExisting = (customer, text) => {
    setPicked(customer); setMode('existing'); setCandidates(null);
    setNotice(text ? { tone: 'info', text } : null);
  };
  const createNewFrom = (text) => {
    setNc((cur) => ({ ...cur, ...fieldsFromSearch(text) }));
    setPicked(null); setMode('new');
    setNotice({ tone: 'info', text: 'עברנו ל"לקוח חדש" עם מה שהקלדתם. השלימו את שאר הפרטים.' });
  };

  // While a new customer is typed: is it someone the system already knows? Each combination of name,
  // phone and email is checked once, so going back to "לקוח חדש" by hand does not jump away again.
  useEffect(() => {
    if (!open || mode !== 'new') return undefined;
    const key = [nc.name, nc.mobile, nc.email].map((v) => v.trim()).join('|');
    if (key === checkedKey.current) return undefined;
    const worthChecking = digitsOf(nc.mobile).length >= 9 || looksLikeEmail(nc.email) || nc.name.trim().length >= 2;
    if (!worthChecking) { checkedKey.current = key; setCandidates(null); return undefined; }
    let cancelled = false;
    const t = setTimeout(() => {
      checkedKey.current = key;
      api.get(`/accounting/customers/match?${new URLSearchParams({ name: nc.name, mobile: nc.mobile, email: nc.email })}`).then((r) => {
        if (cancelled) return;
        if (r.auto) switchToExisting(r.customers[0], 'נראה שהלקוח כבר קיים במערכת. עברנו ללקוח הקיים, ופרטי ההזמנה נשארו כמו שהם.');
        else setCandidates(r.customers.length ? r : null);
      }).catch(() => {});
    }, MATCH_DELAY_MS);
    return () => { cancelled = true; clearTimeout(t); };
  }, [open, mode, nc.name, nc.mobile, nc.email]);

  const total = useMemo(() => lines.reduce((n, l) => n + lineTotal(l), 0), [lines]);
  const customerEmail = mode === 'existing' ? picked?.email : nc.email.trim();
  const customerPhone = mode === 'existing' ? picked?.phone : nc.mobile.trim();
  const option = methods.find((m) => m.id === pay.option);
  const onlineMethods = methods.filter((m) => m.channel === 'provider');
  const collecting = collect.on && collectionEnabled;

  const setLine = (key, patch) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const pickItem = (key, itemId) => {
    const item = catalog.find((i) => i.id === itemId);
    setLine(key, item ? { itemId, description: item.name, price: amountToInput(item.price) } : { itemId: '' });
  };

  const buildOrder = () => ({
    customer: mode === 'existing' ? { mode, customerId: picked?.id } : { mode, ...nc },
    lines: lines.filter((l) => l.description.trim() || l.price).map((l) => ({
      description: l.description, quantity: Number(l.quantity), unitPrice: parseAmount(l.price) ?? -1,
      itemId: l.itemId || undefined, sku: undefined,
    })),
    payment: { method: option?.receipt.method, app: option?.receipt.app ?? '', amount: total, date: pay.date, reference: pay.reference },
    receipt,
  });

  const preview = async () => {
    setBusy('preview'); setError(null); setConfirming(false);
    try {
      const r = await api.post('/accounting/orders/preview', { connectionId, order: buildOrder() });
      const bytes = Uint8Array.from(atob(r.pdfBase64), (ch) => ch.charCodeAt(0));
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })));
    } catch (e) { setError(e.message); } finally { setBusy(null); }
  };

  const issue = async () => {
    setBusy('issue'); setError(null);
    try {
      const r = await api.post('/accounting/orders', { connectionId, orderKey, order: buildOrder() });
      setResult(r);
      setConfirming(false);
      if (r.status === 'issued') onIssued?.(r);
    } catch (e) { handleSubmitError(e); } finally { setBusy(null); }
  };

  /** Collect through Morning: the same order, then a payment page instead of a receipt. */
  const requestPayment = async () => {
    setBusy('collect'); setError(null);
    try {
      const r = await api.post('/accounting/orders/payment-request', { connectionId, orderKey, order: buildOrder(), method: collect.method, sendEmail: collect.sendEmail });
      // Kept apart from the order's own "payment" (method and app), which every order has.
      setResult({ ...r.order, paymentRequest: r.payment });
    } catch (e) { handleSubmitError(e); } finally { setBusy(null); }
  };

  // The server found the customer after all (checked again on submit): nothing was created.
  const handleSubmitError = (e) => {
    setConfirming(false);
    if (e.code === 'duplicate_customer' && e.details?.customers?.length) {
      if (e.details.customers.length === 1) switchToExisting(e.details.customers[0], 'הלקוח כבר קיים במערכת ולכן לא נוצר לקוח חדש. עברנו ללקוח הקיים: בדקו ושלחו שוב.');
      else { setCandidates(e.details); setNotice({ tone: 'warn', text: e.message }); }
    } else setError(e.message);
  };

  const reconcile = async () => {
    setBusy('reconcile'); setError(null);
    try {
      const r = await api.post(`/accounting/orders/${result.id}/reconcile`);
      setResult(r);
      if (r.status === 'issued') onIssued?.(r);
    } catch (e) { setError(e.message); } finally { setBusy(null); }
  };

  const reset = () => {
    setOrderKey(crypto.randomUUID());
    setMode('new'); setPicked(null);
    setNc(EMPTY_CUSTOMER); setNotice(null); setCandidates(null); checkedKey.current = '';
    setLines([emptyLine()]); setPay((p) => ({ ...p, date: today, reference: '' })); setCollect((c) => ({ ...c, on: false, sendEmail: false }));
    setReceipt({ date: today, description: '', remarks: '', sendEmail: false });
    setResult(null); setPreviewUrl(null); setConfirming(false); setError(null);
  };
  const close = () => {
    if (busy) return;
    const dirty = !result && (nc.name || lines.some((l) => l.description || l.price));
    if (dirty && !confirm('לסגור את הטופס? הפרטים שהוזנו לא יישמרו.')) return;
    reset();
    onClose();
  };

  const customerLabel = mode === 'existing' ? picked?.name : nc.name.trim();
  const canSubmit = connectionId && total > 0 && (mode === 'existing' ? !!picked : !!nc.name.trim()) && (collecting ? !!collect.method : !!option);

  return (
    <Modal open={open} onClose={close} title="הזמנה חדשה וקבלה" wide>
      {result ? (
        <div className="space-y-4">
          {result.paymentRequest && (
            <PaymentRequestStatus payment={result.paymentRequest} phone={customerPhone} onChanged={(p) => { setResult((r) => ({ ...r, paymentRequest: p })); if (p.status === 'paid') onIssued?.(p); }} />
          )}
          {result.paymentRequest?.status === 'failed' && <button className="btn-secondary px-3 py-1.5" onClick={() => setResult(null)}>חזרה לטופס</button>}
          {result.status === 'issued' && (
            <div className="rounded-xl border border-sage-200 bg-sage-50 p-4">
              <div className="flex items-center gap-2 font-semibold text-sage-800"><CheckCircle2 className="h-5 w-5" /> הקבלה הופקה ב-Morning</div>
              <p className="mt-1 text-sm">קבלה מס' {result.documentNumber} · {result.customerName} · {fmtMoney(result.total)}{result.sendEmail ? ' · נשלחה במייל' : ''}</p>
              {result.pdfUrl && <a className="btn-secondary mt-3 inline-flex px-3 py-1.5" href={result.pdfUrl} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4" /> פתיחת הקבלה</a>}
            </div>
          )}
          {result.status === 'uncertain' && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">
              <div className="flex items-center gap-2 font-semibold text-amber-800"><AlertTriangle className="h-5 w-5" /> לא ידוע אם הקבלה נוצרה</div>
              <p className="mt-1">{result.error}</p>
              <button className="btn-secondary mt-3 px-3 py-1.5" onClick={reconcile} disabled={!!busy}>{busy === 'reconcile' ? <Spinner /> : <RotateCcw className="h-4 w-4" />} בדיקה ב-Morning</button>
            </div>
          )}
          {result.status === 'failed' && !result.paymentRequest && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm">
              <div className="flex items-center gap-2 font-semibold text-red-800"><AlertTriangle className="h-5 w-5" /> הקבלה לא הופקה</div>
              <p className="mt-1">{result.error}</p>
              <button className="btn-secondary mt-3 px-3 py-1.5" onClick={() => setResult(null)}>חזרה לטופס לתיקון ולניסיון נוסף</button>
            </div>
          )}
          <ErrorNote error={error} />
          <div className="flex gap-2">
            <button className="btn-primary" onClick={reset}><Plus className="h-4 w-4" /> הזמנה חדשה נוספת</button>
            <button className="btn-ghost" onClick={close}>סגירה</button>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <section>
            <div className="mb-2 flex items-center justify-between">
              <h4 className="font-semibold">1. לקוח</h4>
              <div className="flex rounded-xl border border-charcoal-200 p-0.5 text-sm">
                {[['new', 'לקוח חדש'], ['existing', 'לקוח קיים']].map(([id, label]) => (
                  <button key={id} type="button" onClick={() => { setMode(id); setNotice(null); }} className={`rounded-lg px-3 py-1 ${mode === id ? 'bg-sage-600 text-white' : 'text-charcoal-600'}`}>{label}</button>
                ))}
              </div>
            </div>
            <Banner notice={notice} onClose={() => setNotice(null)} />
            {mode === 'new' && <Candidates found={candidates} onPick={(c) => switchToExisting(c, 'עברנו ללקוח הקיים שבחרתם. פרטי ההזמנה נשארו כמו שהם.')} onDismiss={() => setCandidates(null)} />}
            {mode === 'existing' ? <CustomerPicker value={picked} onChange={(c) => { setPicked(c); setNotice(null); }} onCreateNew={createNewFrom} /> : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Field label="שם מלא *"><input className="input" value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} /></Field>
                <Field label="נייד"><input className="input" dir="ltr" inputMode="tel" value={nc.mobile} onChange={(e) => setNc({ ...nc, mobile: e.target.value })} placeholder="050-0000000" /></Field>
                <Field label="מייל"><input className="input" dir="ltr" type="email" value={nc.email} onChange={(e) => setNc({ ...nc, email: e.target.value })} /></Field>
                <Field label="כתובת"><input className="input" value={nc.address} onChange={(e) => setNc({ ...nc, address: e.target.value })} /></Field>
                <Field label="עיר"><input className="input" value={nc.city} onChange={(e) => setNc({ ...nc, city: e.target.value })} /></Field>
                <Field label="ח.פ / ת.ז"><input className="input" dir="ltr" inputMode="numeric" value={nc.taxId} onChange={(e) => setNc({ ...nc, taxId: e.target.value })} /></Field>
                <div className="sm:col-span-2 lg:col-span-3"><Field label="הערות ללקוח (פנימי)"><input className="input" value={nc.remarks} onChange={(e) => setNc({ ...nc, remarks: e.target.value })} /></Field></div>
                <p className="text-xs text-charcoal-500 sm:col-span-2 lg:col-span-3">הלקוח ייווצר ככרטיס לקוח ב-Morning, כך שהקבלות הבאות שלו יזוהו בוודאות.</p>
              </div>
            )}
          </section>

          <section>
            <h4 className="mb-2 font-semibold">2. הזמנה</h4>
            <div className="space-y-2">
              {lines.map((l) => (
                <div key={l.key} className="grid grid-cols-12 items-end gap-2">
                  <div className="col-span-12 sm:col-span-4">
                    <Field label="מוצר">
                      <select className="input" value={l.itemId} onChange={(e) => pickItem(l.key, e.target.value)}>
                        <option value="">מוצר אחר (תיאור חופשי)</option>
                        {catalog.map((i) => <option key={i.id} value={i.id}>{i.name} · {fmtMoney(i.price)}</option>)}
                      </select>
                    </Field>
                  </div>
                  <div className="col-span-12 sm:col-span-4"><Field label="תיאור בקבלה"><input className="input" value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} /></Field></div>
                  <div className="col-span-4 sm:col-span-1"><Field label="כמות"><input className="input" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} /></Field></div>
                  <div className="col-span-5 sm:col-span-2"><Field label="מחיר ליחידה (₪)"><input className="input" inputMode="decimal" value={l.price} onChange={(e) => setLine(l.key, { price: e.target.value })} /></Field></div>
                  <div className="col-span-3 sm:col-span-1 pb-1">
                    <button type="button" className="btn-ghost px-2 py-2" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : ls))} aria-label="הסרת שורה" disabled={lines.length === 1}><Trash2 className="h-4 w-4" /></button>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-2 flex items-center justify-between">
              <button type="button" className="btn-ghost px-2 py-1 text-sm" onClick={() => setLines((ls) => [...ls, emptyLine()])}><Plus className="h-4 w-4" /> הוספת שורה</button>
              <div className="text-lg font-semibold">סה"כ: {fmtMoney(total)}</div>
            </div>
          </section>

          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-semibold">3. תשלום</h4>
              {collectionEnabled && (
                <div className="flex rounded-xl border border-charcoal-200 p-0.5 text-sm">
                  {[[false, 'התשלום התקבל'], [true, 'גבייה דרך Morning']].map(([on, label]) => (
                    <button key={label} type="button" onClick={() => { setCollect({ ...collect, on }); setPreviewUrl(null); }} className={`rounded-lg px-3 py-1 ${collect.on === on ? 'bg-sage-600 text-white' : 'text-charcoal-600'}`}>{label}</button>
                  ))}
                </div>
              )}
            </div>
            {collecting ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  {onlineMethods.map((m) => (
                    <button key={m.id} type="button" onClick={() => setCollect({ ...collect, method: m.id })}
                      className={`rounded-lg border px-3 py-1.5 text-sm ${collect.method === m.id ? 'border-sage-500 bg-sage-50 font-medium text-sage-800' : 'border-charcoal-200 text-charcoal-600'}`}>{m.label}</button>
                  ))}
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={collect.sendEmail} disabled={!customerEmail} onChange={(e) => setCollect({ ...collect, sendEmail: e.target.checked })} />
                  Morning תשלח ללקוח את קישור התשלום במייל{customerEmail ? <span className="text-charcoal-500" dir="ltr"> ({customerEmail})</span> : <span className="text-charcoal-400"> (אין מייל ללקוח)</span>}
                </label>
                <p className="text-xs text-charcoal-500">הלקוח משלם {fmtMoney(total)} בדף התשלום המאובטח של Morning, ו-Morning מפיקה את הקבלה בעצמה אחרי התשלום. אפשר לשלוח את הקישור גם ב-WhatsApp.</p>
              </div>
            ) : (<>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="אמצעי תשלום">
                <select className="input" value={pay.option} onChange={(e) => setPay({ ...pay, option: e.target.value })}>
                  {methods.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </Field>
              <Field label="תאריך התשלום"><input className="input" type="date" max={today} value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} /></Field>
              <Field label="אסמכתה (לא חובה)" hint={NO_REFERENCE.includes(option?.receipt.method) ? 'לא מודפסת בקבלה באמצעי תשלום זה' : null}>
                <input className="input" dir="ltr" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} />
              </Field>
            </div>
            <p className="mt-1 text-xs text-charcoal-500">סכום התשלום שווה לסכום ההזמנה: {fmtMoney(total)}. לא נשמרים מספרי כרטיס או חשבון בנק.</p>
            </>)}
          </section>

          <section>
            <h4 className="mb-2 font-semibold">4. קבלה</h4>
            <div className="grid gap-3 sm:grid-cols-3">
              {!collecting && <Field label="תאריך הקבלה"><input className="input" type="date" max={today} value={receipt.date} onChange={(e) => setReceipt({ ...receipt, date: e.target.value })} /></Field>}
              <Field label="תיאור (לא חובה)"><input className="input" value={receipt.description} onChange={(e) => setReceipt({ ...receipt, description: e.target.value })} /></Field>
              <Field label="הערות בקבלה (לא חובה)"><input className="input" value={receipt.remarks} onChange={(e) => setReceipt({ ...receipt, remarks: e.target.value })} /></Field>
            </div>
            {!collecting && <label className="mt-3 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={receipt.sendEmail} disabled={!customerEmail} onChange={(e) => setReceipt({ ...receipt, sendEmail: e.target.checked })} />
              שליחת הקבלה ללקוח במייל{customerEmail ? <span className="text-charcoal-500" dir="ltr"> ({customerEmail})</span> : <span className="text-charcoal-400"> (אין מייל ללקוח)</span>}
            </label>}
          </section>

          {previewUrl && (
            <section>
              <h4 className="mb-2 font-semibold">תצוגה מקדימה (עדיין לא הופקה)</h4>
              <iframe title="תצוגה מקדימה של הקבלה" src={previewUrl} className="h-[480px] w-full rounded-xl border border-charcoal-200 bg-white" />
            </section>
          )}

          <ErrorNote error={error} />

          {collecting ? (
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary" onClick={requestPayment} disabled={!canSubmit || !!busy}>{busy === 'collect' ? <Spinner /> : <Send className="h-4 w-4" />} שלח בקשת תשלום</button>
              <button className="btn-ghost" onClick={close} disabled={!!busy}>ביטול</button>
            </div>
          ) : confirming ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">
              <p className="font-semibold text-amber-900">להפיק קבלה על {fmtMoney(total)} ל{customerLabel || 'לקוח'}?</p>
              <p className="mt-1 text-amber-900">קבלה היא מסמך חשבונאי: אי אפשר למחוק אותה אחרי ההפקה, רק לבטל אותה במסמך נוסף ב-Morning.{receipt.sendEmail ? ' הקבלה תישלח ללקוח במייל.' : ''}</p>
              <div className="mt-3 flex gap-2">
                <button className="btn-primary" onClick={issue} disabled={!!busy}>{busy === 'issue' ? <Spinner /> : <FileCheck2 className="h-4 w-4" />} כן, להפיק</button>
                <button className="btn-ghost" onClick={() => setConfirming(false)} disabled={!!busy}>ביטול</button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button className="btn-secondary" onClick={preview} disabled={!canSubmit || !!busy}>{busy === 'preview' ? <Spinner /> : <Eye className="h-4 w-4" />} תצוגה מקדימה</button>
              <button className="btn-primary" onClick={() => { setError(null); setConfirming(true); }} disabled={!canSubmit || !!busy}><FileCheck2 className="h-4 w-4" /> הפקת קבלה</button>
              <button className="btn-ghost" onClick={close} disabled={!!busy}>ביטול</button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
