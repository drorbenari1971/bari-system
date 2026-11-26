import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine,
} from 'recharts';
import {
  TrendingUp, TrendingDown, Wallet, Percent, Plus, Pencil, Trash2, Receipt, ExternalLink, Image as ImageIcon, MessageCircle, RotateCw, X,
} from 'lucide-react';
import { api } from '../api.js';
import { useStatus, useTheme } from '../App.jsx';
import { PRODUCTS } from '../constants.js';
import {
  summarize, fmtMoney, fmtMoneyCompact, fmtMonth, fmtDay, toDateInput, parseAmount, amountToInput,
} from '../financeSummary.js';
import { Card, DemoBadge, Empty, ErrorNote, Modal, Notice, Spinner, StatCard } from '../components/ui.jsx';

const EXPENSE_TYPES = ['חשמל', 'מים', 'מערכות טכנולוגיות', 'מנויים', 'חומרי גלם', 'שליחויות', 'אריזות', 'שכירות', 'שיווק ופרסום', 'שכר', 'אחר'];
const INCOME_TYPES = [...PRODUCTS.map((p) => p.label), 'אחר'];
const EXPENSE_CLASSES = ['הוצאה שוטפת', 'ציוד / רכוש קבוע', 'הוצאה חד-פעמית'];
const KIND_LABEL = { income: 'הכנסה', expense: 'הוצאה' };
const NEW_TYPE = '__new__';
const PAGE_SIZE = 50;

// Fixed for every palette and mode, so income and expenses always keep their color.
// Validated for colorblind separation and contrast on the light and dark surfaces.
const SERIES = { income: '#1f8042', expenses: '#b56ec9' };

const cssColor = (name) => {
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  return `rgb(${v.split(/\s+/).join(',')})`;
};

function periodRange(period, custom) {
  const now = new Date();
  const monthsBack = (n) => toDateInput(new Date(now.getFullYear(), now.getMonth() - n, 1));
  const endOfMonth = toDateInput(new Date(now.getFullYear(), now.getMonth() + 1, 0));
  switch (period) {
    case 'month': return { from: monthsBack(0), to: endOfMonth };
    case '3m': return { from: monthsBack(2), to: endOfMonth };
    case '6m': return { from: monthsBack(5), to: endOfMonth };
    case 'year': return { from: `${now.getFullYear()}-01-01`, to: endOfMonth };
    case 'custom': return { from: custom.from || null, to: custom.to || null };
    default: return { from: null, to: null };
  }
}

const PERIODS = [['month', 'החודש'], ['3m', '3 חודשים'], ['6m', '6 חודשים'], ['year', 'השנה'], ['all', 'הכל'], ['custom', 'טווח']];

export default function Finance() {
  const { refreshStatus } = useStatus();
  const [period, setPeriod] = useState('6m');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(null);
  const [kindFilter, setKindFilter] = useState('all');
  const [visible, setVisible] = useState(PAGE_SIZE);

  const { from, to } = useMemo(() => periodRange(period, custom), [period, custom]);

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    try {
      setRows(await api.get(`/finance/transactions?${q}`));
    } catch (e) { setError(e.message); }
  }, [from, to]);
  useEffect(() => { load(); }, [load]);

  const summary = useMemo(() => summarize(rows ?? [], from, to), [rows, from, to]);
  const hasDemo = rows?.some((r) => r.is_demo);
  const shown = useMemo(() => (rows ?? []).filter((r) => kindFilter === 'all' || r.kind === kindFilter), [rows, kindFilter]);

  useTheme(); // re-render on theme or palette change, so the chart colors below are re-read
  const ct = {
    line: cssColor('charcoal-700'),
    grid: cssColor('charcoal-100'),
    tick: cssColor('charcoal-500'),
    zero: cssColor('charcoal-300'),
    tooltip: {
      borderRadius: 12, fontFamily: 'Heebo', direction: 'rtl', fontSize: 12,
      border: `1px solid ${cssColor('charcoal-200')}`,
      background: cssColor('surface'),
      color: cssColor('charcoal-900'),
    },
  };
  const chartData = summary.months.map((m) => ({ ...m, label: fmtMonth(m.month) }));

  const remove = async (row) => {
    if (!confirm(`למחוק את הרשומה "${row.category}" על סך ${fmtMoney(row.amount_agorot)}?`)) return;
    setError(null);
    try { await api.del(`/finance/transactions/${row.id}`); await load(); } catch (e) { setError(e.message); }
  };

  const clearDemo = async () => {
    if (!confirm('למחוק את נתוני הדוגמה של הכספים? רשומות שהזנת בעצמך יישארו.')) return;
    setError(null);
    try { await api.del('/finance/demo'); await load(); refreshStatus(); } catch (e) { setError(e.message); }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="page-title">כספים ותזרים</h1>
        <p className="page-sub">הכנסות, הוצאות ורווחיות לפי תאריך: הקבלות מ-Morning נכנסות אוטומטית, והשאר מוזן כאן</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap rounded-xl border border-charcoal-200 bg-surface p-0.5 text-sm">
          {PERIODS.map(([id, label]) => (
            <button key={id} onClick={() => { setPeriod(id); setVisible(PAGE_SIZE); }} className={`rounded-lg px-3 py-1.5 ${period === id ? 'bg-sage-600 text-white' : 'text-charcoal-600'}`}>{label}</button>
          ))}
        </div>
        {period === 'custom' && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-charcoal-600">
            <label className="flex items-center gap-1.5">מתאריך
              <input type="date" className="input w-auto" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            </label>
            <label className="flex items-center gap-1.5">עד
              <input type="date" className="input w-auto" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
            </label>
          </div>
        )}
      </div>

      <ErrorNote error={error} />
      {hasDemo && (
        <Notice>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>המספרים כאן כוללים נתוני דוגמה. מחקו אותם לפני שמזינים נתונים אמיתיים, כדי שלא יתערבבו בסיכומים.</span>
            <button className="btn-secondary px-3 py-1" onClick={clearDemo}><Trash2 className="h-3.5 w-3.5" /> מחק נתוני דוגמה</button>
          </div>
        </Notice>
      )}

      {!rows && !error ? (
        <div className="grid h-40 place-items-center"><Spinner className="h-6 w-6 text-sage-500" /></div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard icon={TrendingUp} label="הכנסות" value={<Money value={summary.income} />} />
            <StatCard icon={TrendingDown} label="הוצאות" value={<Money value={summary.expenses} />} tone="honey" />
            <StatCard icon={Wallet} label={summary.net < 0 ? 'הפסד' : 'רווח'} value={<Money value={summary.net} />} sub="הכנסות פחות הוצאות" tone="charcoal" />
            <StatCard icon={Percent} label="רווחיות" value={summary.margin === null ? '—' : `${(summary.margin * 100).toFixed(1)}%`} sub="הרווח מתוך ההכנסות" tone="sky" />
          </div>

          <div className="grid gap-6 xl:grid-cols-2">
            <Card title="הכנסות מול הוצאות לפי חודש">
              {summary.months.length ? (
                <div dir="ltr" className="h-[300px]">
                  <ResponsiveContainer>
                    <BarChart data={chartData} barGap={2} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                      <CartesianGrid stroke={ct.grid} vertical={false} />
                      <XAxis dataKey="label" reversed tick={{ fontSize: 11, fill: ct.tick }} />
                      <YAxis orientation="right" width={60} tickFormatter={fmtMoneyCompact} tick={{ fontSize: 11, fill: ct.tick }} />
                      <Tooltip contentStyle={ct.tooltip} cursor={{ fill: ct.grid }} formatter={(v) => fmtMoney(v)} />
                      <Legend wrapperStyle={{ fontFamily: 'Heebo', fontSize: 12 }} />
                      <Bar dataKey="income" name="הכנסות" fill={SERIES.income} radius={[4, 4, 0, 0]} />
                      <Bar dataKey="expenses" name="הוצאות" fill={SERIES.expenses} radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : <Empty icon={Receipt} title="אין נתונים בתקופה הזו" />}
            </Card>

            <Card title="יתרה מצטברת בתקופה">
              {summary.months.length ? (
                <>
                  <div dir="ltr" className="h-[272px]">
                    <ResponsiveContainer>
                      <LineChart data={chartData} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                        <CartesianGrid stroke={ct.grid} vertical={false} />
                        <XAxis dataKey="label" reversed tick={{ fontSize: 11, fill: ct.tick }} />
                        <YAxis orientation="right" width={60} tickFormatter={fmtMoneyCompact} tick={{ fontSize: 11, fill: ct.tick }} />
                        <Tooltip contentStyle={ct.tooltip} formatter={(v) => fmtMoney(v)} />
                        <ReferenceLine y={0} stroke={ct.zero} />
                        <Line type="monotone" dataKey="cumulative" name="יתרה מצטברת" stroke={ct.line} strokeWidth={2} dot={{ r: 4 }} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                  <p className="mt-2 text-xs text-charcoal-400">מתחיל מ-0 בתחילת התקופה שנבחרה, ולא כולל את היתרה בבנק.</p>
                </>
              ) : <Empty icon={Wallet} title="אין נתונים בתקופה הזו" />}
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="הכנסות לפי מוצר או סיווג"><Breakdown items={summary.byIncome} /></Card>
            <Card title="הוצאות לפי סוג"><Breakdown items={summary.byExpense} /></Card>
          </div>

          <Card title="תזרים חודשי" bodyClass="overflow-x-auto">
            {summary.months.length ? (
              <table className="w-full min-w-[560px] text-sm">
                <thead className="bg-sage-50/60 text-xs text-charcoal-500">
                  <tr>
                    {['חודש', 'הכנסות', 'הוצאות', 'רווח / הפסד', 'יתרה מצטברת'].map((h) => <th key={h} className="px-4 py-2.5 text-right font-medium">{h}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-charcoal-100">
                  {[...summary.months].reverse().map((m) => (
                    <tr key={m.month} className="hover:bg-sage-50/40">
                      <td className="px-4 py-2.5 font-medium">{fmtMonth(m.month)}</td>
                      <td className="px-4 py-2.5"><Money value={m.income} /></td>
                      <td className="px-4 py-2.5"><Money value={m.expenses} /></td>
                      <td className="px-4 py-2.5 font-medium"><Money value={m.net} /></td>
                      <td className="px-4 py-2.5"><Money value={m.cumulative} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <Empty icon={Receipt} title="אין נתונים בתקופה הזו" />}
          </Card>
        </>
      )}

      <WhatsappInbox onChanged={load} />

      <Card title="הוספת רשומה">
        <TransactionForm key="new" onSaved={load} />
      </Card>

      <SharesCard onChanged={load} />

      <Card
        bodyClass="overflow-x-auto"
        title="רשומות"
        action={(
          <div className="flex gap-1">
            {[['all', 'הכל'], ['income', 'הכנסות'], ['expense', 'הוצאות']].map(([id, label]) => (
              <button key={id} onClick={() => setKindFilter(id)} className={`rounded-lg px-2.5 py-1 text-xs font-medium ${kindFilter === id ? 'bg-sage-600 text-white' : 'text-charcoal-500 hover:bg-charcoal-50'}`}>{label}</button>
            ))}
          </div>
        )}
      >
        {shown.length ? (
          <table className="w-full min-w-[900px] text-sm">
            <thead className="bg-sage-50/60 text-xs text-charcoal-500">
              <tr>
                {['תאריך', 'סוג', 'מוצר / סוג הוצאה', 'ספק', 'סיווג', 'אמצעי תשלום', 'סכום', ''].map((h) => <th key={h} className="px-4 py-2.5 text-right font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-charcoal-100">
              {shown.slice(0, visible).map((r) => (
                <tr key={r.id} className={r.share ? 'bg-sky-500/10 hover:bg-sky-500/15' : 'hover:bg-sage-50/40'}>
                  <td className="whitespace-nowrap px-4 py-2.5 text-charcoal-500">{fmtDay(r.date)}</td>
                  <td className="px-4 py-2.5">{KIND_LABEL[r.kind]}</td>
                  <td className="px-4 py-2.5 font-medium">
                    {r.category} {r.is_demo && <DemoBadge />}
                    {r.source === 'morning' && <span className="chip mr-1 bg-sky-50 text-sky-700" title="נקרא מהקבלות ב-Morning. משנים אותו ב-Morning">מ-Morning</span>}
                    {r.source === 'whatsapp' && <span className="chip mr-1 bg-sage-50 text-sage-700" title="נקרא מחשבונית שנשלחה בווטסאפ">מווטסאפ</span>}
                    {r.share && <span className="chip mr-1 bg-sky-500/15 text-sky-700 dark:text-sky-300" title="הוצאה משותפת עם הבית: נרשם רק החלק העסקי">משותפת {r.share}</span>}
                    {r.needs_review && <span className="chip mr-1 bg-honey/15 text-honey" title="Claude לא היה בטוח בפרטים. פתחו את החשבונית, בדקו ושמרו">לבדיקה</span>}
                  </td>
                  <td className="px-4 py-2.5">{r.supplier || '—'}</td>
                  <td className="px-4 py-2.5 text-charcoal-500">{r.subcategory || '—'}</td>
                  <td className="px-4 py-2.5 text-charcoal-500">{r.payment_method || '—'}</td>
                  <td className={`whitespace-nowrap px-4 py-2.5 font-medium ${r.share ? 'text-sky-700 dark:text-sky-300' : ''}`}>
                    <Money value={r.kind === 'expense' ? -r.amount_agorot : r.amount_agorot} />
                    {r.share && <div className="text-xs font-normal text-sky-600 dark:text-sky-400" title="החלק העסקי מתוך סכום החשבונית">{r.share} מתוך <Money value={r.full_amount_agorot} /></div>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-left">
                    {r.source === 'morning' ? (
                      r.pdf_url && <a className="btn-ghost p-1.5" href={r.pdf_url} target="_blank" rel="noopener noreferrer" title="פתיחת המסמך ב-Morning" aria-label="פתיחת המסמך ב-Morning"><ExternalLink className="h-4 w-4" /></a>
                    ) : (
                      <>
                        {r.receipt_file && <a className="btn-ghost p-1.5" href={r.receipt_file} target="_blank" rel="noopener noreferrer" title={`החשבונית${r.invoice_number ? ` ${r.invoice_number}` : ''}`} aria-label="פתיחת החשבונית"><ImageIcon className="h-4 w-4" /></a>}
                        <button className="btn-ghost p-1.5" onClick={() => setEditing(r)} aria-label="עריכה"><Pencil className="h-4 w-4" /></button>
                        <button className="btn-ghost p-1.5" onClick={() => remove(r)} aria-label="מחיקה"><Trash2 className="h-4 w-4" /></button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <Empty icon={Receipt} title="אין רשומות להצגה">הוסיפו הכנסה או הוצאה בטופס שלמעלה</Empty>}
        {shown.length > visible && (
          <div className="p-3 text-center">
            <button className="btn-secondary" onClick={() => setVisible((v) => v + PAGE_SIZE)}>הצג עוד</button>
          </div>
        )}
      </Card>

      <Modal open={!!editing} onClose={() => setEditing(null)} title="עריכת רשומה">
        {editing && <TransactionForm key={editing.id} row={editing} onSaved={async () => { setEditing(null); await load(); }} />}
      </Modal>
    </div>
  );
}

// Keeps the shekel sign and minus sign together inside right-to-left text.
const Money = ({ value }) => <span dir="ltr">{fmtMoney(value)}</span>;

function Breakdown({ items }) {
  if (!items.length) return <Empty title="אין נתונים בתקופה הזו" />;
  return (
    <ul className="space-y-3">
      {items.map((it) => (
        <li key={it.category}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className="font-medium text-charcoal-800">{it.category}</span>
            <span className="whitespace-nowrap text-charcoal-600"><Money value={it.amount} /> · {(it.share * 100).toFixed(1)}%</span>
          </div>
          <div className="h-2 rounded-full bg-charcoal-50">
            <div className="h-2 rounded-full bg-sage-500" style={{ width: `${Math.max(it.share * 100, 1)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

// Invoices sent on WhatsApp (backend/services/whatsappExpenses.js): the connection, and the files
// that did not become an expense, with the picture, the reason, and "read again" / "dismiss".
const INTAKE_LABEL = {
  failed: 'לא נקרא', not_invoice: 'לא זוהה כחשבונית', pending: 'בקריאה', added: 'נוסף', review: 'נוסף, לבדיקה', duplicate: 'כבר רשום',
};

function WhatsappInbox({ onChanged }) {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [since, setSince] = useState(`${new Date().getFullYear()}-01-01`);
  const [upload, setUpload] = useState(null); // { uploadId, files, senders, from, to }
  const [sender, setSender] = useState('');

  const sendExport = async (file) => {
    if (!file) return;
    setBusy('upload'); setError(null); setUpload(null);
    try {
      const res = await fetch('/api/finance/whatsapp/export', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `שגיאה (${res.status})`);
      setUpload(data);
      setSender(data.senders[0]?.name ?? '');
    } catch (e) { setError(e.message); } finally { setBusy(null); }
  };

  const refresh = useCallback(() => api.get('/finance/whatsapp').then(setSt).catch(() => {}), []);
  const importing = !!st?.importJob?.running;
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, importing ? 4_000 : 30_000);
    return () => clearInterval(t);
  }, [refresh, importing]);
  // Show the new expenses once an import finishes
  const [wasImporting, setWasImporting] = useState(false);
  useEffect(() => {
    if (importing) setWasImporting(true);
    else if (wasImporting) { setWasImporting(false); onChanged(); }
  }, [importing, wasImporting, onChanged]);

  if (!st) return null;
  if (!st.configured) {
    return (
      <Card title="חשבוניות מווטסאפ">
        <p className="text-sm text-charcoal-500">
          כבוי. כדי שכל חשבונית שאתם שולחים בווטסאפ תיכנס לכאן אוטומטית, ממלאים ב-backend/.env את פרטי GREEN-API ואת המספר שאליו שולחים את החשבוניות (EXPENSES_WHATSAPP_PHONE), ומפעילים מחדש.
        </p>
      </Card>
    );
  }

  const act = async (id, fn) => {
    setBusy(id); setError(null);
    try { await fn(); await refresh(); await onChanged(); } catch (e) { setError(e.message); } finally { setBusy(null); }
  };
  const added = (st.counts.added ?? 0) + (st.counts.review ?? 0);
  const ok = st.account === 'authorized' && !st.lastError;

  return (
    <Card
      title="חשבוניות מווטסאפ"
      action={(
        <span className={`chip ${ok ? 'bg-sage-50 text-sage-700' : 'bg-honey/15 text-honey'}`}>
          <MessageCircle className="h-3.5 w-3.5" /> {ok ? `מאזין להודעות אל ${st.phone}` : 'לא מחובר'}
        </span>
      )}
    >
      <div className="space-y-3 text-sm">
        {[...st.warnings, ...(st.lastError ? [`שגיאת חיבור: ${st.lastError}`] : [])].map((w) => <Notice key={w}>{w}</Notice>)}
        <ErrorNote error={error} />
        <p className="text-charcoal-500">
          {added ? `${added} חשבוניות נוספו מווטסאפ עד עכשיו.` : 'עוד לא התקבלו חשבוניות.'} כל תמונה או PDF שנשלחים מהטלפון אל {st.phone} נקראים ונרשמים כהוצאה.
        </p>
        <div className="space-y-2 rounded-xl bg-sage-50/50 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-charcoal-600">חשבוניות ששלחתם לפני החיבור: ייצוא הצ'אט מהווטסאפ (ZIP עם מדיה)</span>
            <label className={`btn-secondary cursor-pointer px-3 py-1 ${importing || busy === 'upload' ? 'pointer-events-none opacity-60' : ''}`}>
              {busy === 'upload' ? <Spinner /> : <Plus className="h-3.5 w-3.5" />} העלאת קובץ ייצוא
              <input type="file" accept=".zip,application/zip" className="hidden" onChange={(e) => { sendExport(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          </div>
          {upload && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-charcoal-500">
                בקובץ {upload.files} תמונות ו-PDF{upload.from ? `, מ-${fmtDay(upload.from)} עד ${fmtDay(upload.to)}` : ''}. לייבא את מה ששלח
              </span>
              <select className="input w-auto py-1" value={sender} onChange={(e) => setSender(e.target.value)} disabled={importing}>
                {upload.senders.map((x) => <option key={x.name} value={x.name}>{x.name} ({x.files})</option>)}
              </select>
              <span className="text-xs text-charcoal-500">מתאריך</span>
              <input type="date" className="input w-auto py-1" value={since} max={toDateInput(new Date())} onChange={(e) => setSince(e.target.value)} disabled={importing} />
              <button className="btn-primary px-3 py-1" disabled={importing || busy === 'import'}
                onClick={() => act('import', () => api.post('/finance/whatsapp/export/import', { uploadId: upload.uploadId, sender, since }))}>
                {importing || busy === 'import' ? <Spinner /> : <RotateCw className="h-3.5 w-3.5" />} ייבוא
              </button>
            </div>
          )}
          {st.importJob && (
            <div className="text-xs text-charcoal-500">
              {st.importJob.running
                ? `קורא ${st.importJob.done} מתוך ${st.importJob.found}… (אפשר לסגור את הדף, הייבוא ממשיך)`
                : `ייבוא אחרון: ${st.importJob.found} קבצים. ${Object.entries(st.importJob.results).map(([k, n]) => `${n} ${k === 'ignored' ? 'כבר היו במערכת' : (INTAKE_LABEL[k] ?? k)}`).join(', ') || 'אין חדשים'}`}
              {st.importJob.error && ` (שגיאה: ${st.importJob.error})`}
            </div>
          )}
        </div>
        {st.attention.length > 0 && (
          <ul className="divide-y divide-charcoal-100 rounded-xl border border-charcoal-100">
            {st.attention.map((it) => (
              <li key={it.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                {it.file && /\.(jpg|png|webp)$/.test(it.file)
                  ? <a href={it.file} target="_blank" rel="noopener noreferrer"><img src={it.file} alt="החשבונית" className="h-12 w-12 rounded-lg object-cover" /></a>
                  : it.file && <a className="btn-ghost p-1.5" href={it.file} target="_blank" rel="noopener noreferrer" aria-label="פתיחת הקובץ"><Receipt className="h-5 w-5" /></a>}
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{INTAKE_LABEL[it.status] ?? it.status} · {fmtDay(it.received_at.slice(0, 10))}</div>
                  <div className="truncate text-xs text-charcoal-500">{it.error || it.caption || ''}</div>
                </div>
                {it.status !== 'pending' && (
                  <div className="flex gap-1">
                    {it.file && (
                      <button className="btn-secondary px-2.5 py-1 text-xs" disabled={busy === it.id} onClick={() => act(it.id, () => api.post(`/finance/whatsapp/intake/${it.id}/retry`))}>
                        {busy === it.id ? <Spinner /> : <RotateCw className="h-3.5 w-3.5" />} לקרוא שוב
                      </button>
                    )}
                    <button className="btn-ghost p-1.5" title="להסיר מהרשימה (למשל אחרי הזנה ידנית)" aria-label="הסרה מהרשימה" disabled={busy === it.id} onClick={() => act(it.id, () => api.del(`/finance/whatsapp/intake/${it.id}`))}>
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

// Expenses shared with the home: the business part per expense type (e.g. מים 1/6). Changing it
// recalculates the expenses of that type; the invoice total is always kept.
function SharesCard({ onChanged }) {
  const [shares, setShares] = useState([]);
  const [types, setTypes] = useState([]);
  const [form, setForm] = useState({ category: '', numerator: 1, denominator: 6 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    api.get('/finance/shares').then(setShares).catch(() => {});
    api.get('/finance/types?kind=expense').then(setTypes).catch(() => {});
  }, []);

  const save = async (body) => {
    setBusy(true); setError(null);
    try { const r = await api.put('/finance/shares', body); setShares(r.shares); await onChanged(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const options = [...new Set([...EXPENSE_TYPES, ...types])].filter((t) => !shares.some((x) => x.category === t));

  return (
    <Card title="הוצאות משותפות עם הבית">
      <div className="space-y-3 text-sm">
        <p className="text-charcoal-500">בסוגים האלה נרשם רק החלק העסקי מכל חשבונית, וסכום החשבונית המלא נשמר לידו.</p>
        <ErrorNote error={error} />
        <div className="flex flex-wrap gap-2">
          {shares.map((x) => (
            <span key={x.category} className="chip bg-sage-50 text-sage-700">
              {x.category}: {x.numerator}/{x.denominator}
              <button className="mr-1" disabled={busy} aria-label={`הסרת החלק העסקי של ${x.category}`} onClick={() => save({ category: x.category, numerator: 0, denominator: 0 })}><X className="h-3 w-3" /></button>
            </span>
          ))}
          {!shares.length && <span className="text-charcoal-400">אין עדיין</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select className="input w-auto py-1" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
            <option value="">סוג הוצאה</option>
            {options.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <input type="number" min={1} className="input w-16 py-1" value={form.numerator} onChange={(e) => setForm({ ...form, numerator: Number(e.target.value) })} aria-label="מונה" />
          <span>מתוך</span>
          <input type="number" min={1} className="input w-16 py-1" value={form.denominator} onChange={(e) => setForm({ ...form, denominator: Number(e.target.value) })} aria-label="מכנה" />
          <button className="btn-secondary px-3 py-1" disabled={busy || !form.category} onClick={() => save(form)}>{busy ? <Spinner /> : <Plus className="h-3.5 w-3.5" />} הוספה</button>
        </div>
      </div>
    </Card>
  );
}

// Expense type: the built-in list, types the owner added and types already used, plus
// "הוספת סוג הוצאה חדש", which saves a new type for next time too.
function ExpenseTypeField({ value, onChange }) {
  const [saved, setSaved] = useState([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => { api.get('/finance/types?kind=expense').then(setSaved).catch(() => {}); }, []);
  const options = [...new Set([...EXPENSE_TYPES.filter((t) => t !== 'אחר'), ...saved, ...(value ? [value] : []), 'אחר'])];

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api.post('/finance/types', { kind: 'expense', name });
      setSaved(r.types);
      onChange(r.name);
      setAdding(false); setName('');
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  if (adding) {
    return (
      <div className="space-y-1.5">
        <div className="flex gap-1.5">
          <input autoFocus maxLength={60} className="input" placeholder="שם סוג ההוצאה החדש" value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); if (name.trim()) save(); }
              if (e.key === 'Escape') { setAdding(false); setError(null); }
            }} />
          <button type="button" className="btn-primary px-3" onClick={save} disabled={busy || !name.trim()}>{busy ? <Spinner /> : 'שמירה'}</button>
          <button type="button" className="btn-ghost px-2" onClick={() => { setAdding(false); setError(null); }}>ביטול</button>
        </div>
        <ErrorNote error={error} />
      </div>
    );
  }
  return (
    <select required className="input" value={value} onChange={(e) => (e.target.value === NEW_TYPE ? setAdding(true) : onChange(e.target.value))}>
      <option value="" disabled>בחרו סוג הוצאה</option>
      {options.map((t) => <option key={t} value={t}>{t}</option>)}
      <option value={NEW_TYPE}>+ הוספת סוג הוצאה חדש…</option>
    </select>
  );
}

function TransactionForm({ row, onSaved }) {
  const blank = { kind: 'income', date: toDateInput(new Date()), category: '', subcategory: '', supplier: '', payment_method: '', invoice_number: '', amount: '' };
  const [form, setForm] = useState(row
    ? {
      kind: row.kind, date: row.date, category: row.category, subcategory: row.subcategory,
      amount: amountToInput(row.full_amount_agorot > 0 ? row.full_amount_agorot : row.amount_agorot),
      supplier: row.supplier ?? '', payment_method: row.payment_method ?? '', invoice_number: row.invoice_number ?? '',
    }
    : blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (field) => (e) => setForm({ ...form, [field]: e.target.value });
  const isExpense = form.kind === 'expense';
  const listId = `finance-types-${row?.id ?? 'new'}`;
  const [shares, setShares] = useState([]);
  useEffect(() => { api.get('/finance/shares').then(setShares).catch(() => {}); }, []);
  const share = isExpense ? shares.find((x) => x.category === form.category) : null;

  const submit = async (e) => {
    e.preventDefault();
    const amount = parseAmount(form.amount);
    if (amount === null) { setError('יש להזין סכום גדול מאפס, למשל 1250 או 1250.50'); return; }
    setBusy(true); setError(null);
    const body = {
      kind: form.kind, date: form.date, category: form.category, subcategory: form.subcategory, amount_agorot: amount, full_amount_agorot: amount,
      supplier: form.supplier, payment_method: form.payment_method, invoice_number: form.invoice_number,
    };
    try {
      if (row) await api.put(`/finance/transactions/${row.id}`, body);
      else await api.post('/finance/transactions', body);
      if (!row) setForm({ ...blank, kind: form.kind, date: form.date });
      await onSaved();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="flex w-fit rounded-xl border border-charcoal-200 bg-surface p-0.5 text-sm">
        {Object.entries(KIND_LABEL).map(([id, label]) => (
          <button key={id} type="button" onClick={() => setForm({ ...form, kind: id, category: '', subcategory: '', supplier: '', payment_method: '', invoice_number: '' })} className={`rounded-lg px-4 py-1.5 ${form.kind === id ? 'bg-sage-600 text-white' : 'text-charcoal-600'}`}>{label}</button>
        ))}
      </div>
      <div className={`grid gap-3 sm:grid-cols-2 ${isExpense ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
        <div>
          <label className="label">תאריך</label>
          <input type="date" required className="input" value={form.date} onChange={set('date')} />
        </div>
        <div>
          <label className="label">{isExpense ? 'סוג הוצאה' : 'מוצר או סיווג'}</label>
          {isExpense ? (
            <ExpenseTypeField value={form.category} onChange={(category) => setForm({ ...form, category })} />
          ) : (
            <>
              <input required maxLength={60} list={listId} className="input" placeholder="בחרו מהרשימה או הקלידו" value={form.category} onChange={set('category')} />
              <datalist id={listId}>
                {INCOME_TYPES.map((t) => <option key={t} value={t} />)}
              </datalist>
            </>
          )}
        </div>
        {isExpense && (
          <>
            <div>
              <label className="label">ספק (לא חובה)</label>
              <input maxLength={60} className="input" placeholder="שם הספק" value={form.supplier} onChange={set('supplier')} />
            </div>
            <div>
              <label className="label">סיווג (לא חובה)</label>
              <input maxLength={60} list={`${listId}-class`} className="input" placeholder="למשל: הוצאה שוטפת" value={form.subcategory} onChange={set('subcategory')} />
              <datalist id={`${listId}-class`}>
                {EXPENSE_CLASSES.map((t) => <option key={t} value={t} />)}
              </datalist>
            </div>
            <div>
              <label className="label">אמצעי תשלום (לא חובה)</label>
              <input maxLength={60} className="input" placeholder="למשל: ויזה 4417, העברה" value={form.payment_method} onChange={set('payment_method')} />
            </div>
            <div>
              <label className="label">מספר חשבונית (לא חובה)</label>
              <input maxLength={60} dir="ltr" className="input text-right" value={form.invoice_number} onChange={set('invoice_number')} />
            </div>
          </>
        )}
        <div>
          <label className="label">{isExpense ? (share ? `סכום החשבונית (₪), נרשם ${share.numerator}/${share.denominator}` : 'הוצאה (₪)') : 'הכנסה (₪)'}</label>
          <input required inputMode="decimal" dir="ltr" className="input text-right" placeholder="0" value={form.amount} onChange={set('amount')} />
        </div>
      </div>
      <ErrorNote error={error} />
      <button className="btn-primary" disabled={busy}>
        {busy ? <Spinner /> : <Plus className="h-4 w-4" />} {row ? 'שמור שינויים' : `הוסף ${KIND_LABEL[form.kind]}`}
      </button>
    </form>
  );
}
