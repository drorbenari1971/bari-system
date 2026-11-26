// "מוצרים ומחירים": the Morning catalog (items) — add, edit name / description / price, delete.
// Every change is made in Morning; the order form's product list follows at once.
import { useCallback, useEffect, useState } from 'react';
import { Package, Plus, Pencil, Trash2, Check, X, RefreshCw } from 'lucide-react';
import { api } from '../../api.js';
import { Card, Empty, ErrorNote, Spinner } from '../../components/ui.jsx';
import { parseAmount, amountToInput } from '../../financeSummary.js';
import { fmtMoney } from './customerFormat.js';

const EMPTY = { name: '', description: '', price: '' };

/** Name, description and price fields, shared by "add" and "edit". */
function ItemFields({ value, onChange, autoFocus = false }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  return (
    <>
      <input className="input" placeholder="שם המוצר" maxLength={100} value={value.name} onChange={set('name')} autoFocus={autoFocus} aria-label="שם המוצר" />
      <input className="input" placeholder="תיאור (לא חובה)" maxLength={500} value={value.description} onChange={set('description')} aria-label="תיאור" />
      <input className="input text-left" dir="ltr" inputMode="decimal" placeholder="מחיר ₪" value={value.price} onChange={set('price')} aria-label="מחיר בשקלים" />
    </>
  );
}

/** The screen's fields as the API expects them, or a Hebrew error. */
function toItem(v) {
  const price = String(v.price).trim() === '0' ? 0 : parseAmount(v.price);
  if (!v.name.trim()) return { error: 'חסר שם מוצר' };
  if (price === null) return { error: 'מחיר לא תקין: למשל 80 או 45.50' };
  return { item: { name: v.name, description: v.description, price } };
}

export default function CatalogCard({ connection }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [adding, setAdding] = useState(null);
  const [editing, setEditing] = useState(null); // { id, name, description, price }

  const load = useCallback(async () => {
    setBusy('load');
    try { setItems(await api.get(`/accounting/catalog?connectionId=${connection.id}`)); setError(null); } catch (e) { setError(e.message); } finally { setBusy(null); }
  }, [connection.id]);
  useEffect(() => { load(); }, [load]);

  const run = async (key, fn) => {
    setBusy(key); setError(null);
    try { await fn(); await load(); return true; } catch (e) { setError(e.message); return false; } finally { setBusy(null); }
  };

  const add = async () => {
    const { item, error: invalid } = toItem(adding);
    if (invalid) { setError(invalid); return; }
    if (await run('add', () => api.post('/accounting/catalog', { connectionId: connection.id, item }))) setAdding(null);
  };
  const save = async () => {
    const { item, error: invalid } = toItem(editing);
    if (invalid) { setError(invalid); return; }
    if (await run(editing.id, () => api.put(`/accounting/catalog/${encodeURIComponent(editing.id)}`, { connectionId: connection.id, item }))) setEditing(null);
  };
  const remove = (i) => {
    if (!confirm(`למחוק את "${i.name}" מהמוצרים ב-Morning? קבלות שכבר הופקו לא ישתנו.`)) return;
    run(i.id, () => api.del(`/accounting/catalog/${encodeURIComponent(i.id)}?connectionId=${connection.id}`));
  };

  return (
    <Card
      title={<span className="flex items-center gap-2"><Package className="h-4 w-4 text-sage-500" /> מוצרים ומחירים (Morning)</span>}
      action={(
        <div className="flex gap-1">
          <button className="btn-ghost px-2 py-1" onClick={load} disabled={!!busy} aria-label="רענון הרשימה" title="רענון מ-Morning">{busy === 'load' ? <Spinner /> : <RefreshCw className="h-4 w-4" />}</button>
          {!adding && <button className="btn-secondary px-3 py-1.5" onClick={() => { setAdding(EMPTY); setEditing(null); }}><Plus className="h-4 w-4" /> מוצר חדש</button>}
        </div>
      )}
      bodyClass=""
    >
      {adding && (
        <div className="grid gap-2 border-b border-charcoal-100 p-4 sm:grid-cols-[1fr_1.4fr_7rem_auto]">
          <ItemFields value={adding} onChange={setAdding} autoFocus />
          <div className="flex gap-1">
            <button className="btn-primary px-3" onClick={add} disabled={!!busy}>{busy === 'add' ? <Spinner /> : <Check className="h-4 w-4" />} הוספה</button>
            <button className="btn-ghost px-2" onClick={() => { setAdding(null); setError(null); }} aria-label="ביטול"><X className="h-4 w-4" /></button>
          </div>
        </div>
      )}
      {error && <div className="p-4 pb-0"><ErrorNote error={error} /></div>}
      {!items ? (
        <div className="grid h-24 place-items-center">{busy === 'load' && <Spinner className="h-5 w-5 text-sage-500" />}</div>
      ) : items.length ? (
        <ul className="divide-y divide-charcoal-100">
          {items.map((i) => (editing?.id === i.id ? (
            <li key={i.id} className="grid gap-2 p-4 sm:grid-cols-[1fr_1.4fr_7rem_auto]">
              <ItemFields value={editing} onChange={setEditing} autoFocus />
              <div className="flex gap-1">
                <button className="btn-primary px-3" onClick={save} disabled={!!busy}>{busy === i.id ? <Spinner /> : <Check className="h-4 w-4" />} שמירה</button>
                <button className="btn-ghost px-2" onClick={() => { setEditing(null); setError(null); }} aria-label="ביטול"><X className="h-4 w-4" /></button>
              </div>
            </li>
          ) : (
            <li key={i.id} className="flex items-center gap-3 px-5 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-charcoal-800" dir="auto">{i.name}</div>
                {i.description && i.description !== i.name && <div className="truncate text-xs text-charcoal-500" dir="auto">{i.description}</div>}
              </div>
              <div className="whitespace-nowrap font-semibold">{fmtMoney(i.price)}</div>
              <button className="btn-ghost p-1.5" onClick={() => { setEditing({ id: i.id, name: i.name, description: i.description === i.name ? '' : i.description, price: amountToInput(i.price) }); setAdding(null); setError(null); }} disabled={!!busy} aria-label={`עריכת ${i.name}`}><Pencil className="h-4 w-4" /></button>
              <button className="btn-ghost p-1.5 hover:text-red-600" onClick={() => remove(i)} disabled={!!busy} aria-label={`מחיקת ${i.name}`}>{busy === i.id ? <Spinner /> : <Trash2 className="h-4 w-4" />}</button>
            </li>
          )))}
        </ul>
      ) : (
        <Empty icon={Package} title="אין עדיין מוצרים ב-Morning">לחצו "מוצר חדש" כדי להוסיף</Empty>
      )}
      <p className="border-t border-charcoal-100 px-5 py-3 text-xs text-charcoal-500">
        השינויים נשמרים ב-Morning ומופיעים מיד בטופס "הזמנה חדשה". קבלות שכבר הופקו נשארות כמו שהן.
      </p>
    </Card>
  );
}
