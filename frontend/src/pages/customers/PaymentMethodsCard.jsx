// "גבייה דרך Morning" settings: which payment methods are offered. The list itself comes from the
// server (paymentMethods.js), so a new method appears here without a change to this screen.
import { useCallback, useEffect, useState } from 'react';
import { Wallet } from 'lucide-react';
import { api } from '../../api.js';
import { Card, ErrorNote, Notice } from '../../components/ui.jsx';

export default function PaymentMethodsCard({ connection }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => api.get(`/accounting/payment-methods?connectionId=${connection.id}`).then(setData).catch((e) => setError(e.message)), [connection.id]);
  useEffect(() => { load(); }, [load]);
  if (!data) return error ? <ErrorNote error={error} /> : null;

  const toggle = async (id) => {
    const enabled = data.methods.filter((m) => m.enabled).map((m) => m.id);
    const next = enabled.includes(id) ? enabled.filter((x) => x !== id) : [...enabled, id];
    setSaving(true); setError(null);
    try { await api.put(`/accounting/connections/${connection.id}`, { settings: { paymentMethods: next } }); await load(); } catch (e) { setError(e.message); } finally { setSaving(false); }
  };
  const group = (channel) => data.methods.filter((m) => m.channel === channel && m.available);

  return (
    <Card title={<span className="flex items-center gap-2"><Wallet className="h-4 w-4 text-sage-500" /> אמצעי תשלום</span>}>
      <div className="space-y-4 text-sm">
        {!data.collectionEnabled && <Notice>הגבייה דרך Morning כבויה. מפעילים אותה במתג "גבייה דרך Morning (בקשות תשלום)" למטה.</Notice>}
        {[['provider', 'נגבים דרך דף התשלום של Morning'], ['manual', 'נרשמים ידנית (התשלום מגיע מחוץ למערכת, והקבלה מופקת כרגיל)']].map(([channel, title]) => (
          <div key={channel}>
            <div className="mb-2 font-medium text-charcoal-700">{title}</div>
            <div className="flex flex-wrap gap-2">
              {group(channel).map((m) => (
                <label key={m.id} className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 ${m.enabled ? 'border-sage-300 bg-sage-50' : 'border-charcoal-200'}`}>
                  <input type="checkbox" checked={m.enabled} disabled={saving} onChange={() => toggle(m.id)} /> {m.label}
                </label>
              ))}
            </div>
          </div>
        ))}
        <p className="text-xs text-charcoal-500">
          כדי לגבות דרך Morning צריך מסוף סליקה פעיל ב-Morning (הגדרות ← סליקה ותשלומים), שתומך באמצעים שסימנתם.
          כדי שהסטטוס יתעדכן לבד, סמנו ב-Morning, ב-Webhook של המערכת, גם את האירוע payment/received.
        </p>
        <ErrorNote error={error} />
      </div>
    </Card>
  );
}
