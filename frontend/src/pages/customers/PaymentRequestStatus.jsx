// One payment request ("שלח בקשת תשלום"): the link to send, its live status, and what Morning
// recorded once it is paid. Polls the server while the payment (or its receipt) is still on the way.
import { useEffect, useState } from 'react';
import { Copy, Check, MessageCircle, Mail, XCircle, CheckCircle2, Clock, AlertTriangle, ExternalLink } from 'lucide-react';
import { api } from '../../api.js';
import { fmtDateTime } from '../../constants.js';
import { ErrorNote, Spinner } from '../../components/ui.jsx';
import { fmtMoney, PAYMENT_STATUS, whatsappLink } from './customerFormat.js';

const POLL_MS = 5000;

/**
 * @param {{ payment: object, phone?: string, onChanged?: (payment: object) => void, compact?: boolean }} props
 */
export default function PaymentRequestStatus({ payment: initial, phone, onChanged, compact = false }) {
  const [p, setP] = useState(initial);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { setP(initial); }, [initial]);

  // Live status: until the payment arrives and Morning's receipt is linked.
  const waiting = p.status === 'pending' || (p.status === 'paid' && !p.documentNumber);
  useEffect(() => {
    if (!waiting) return undefined;
    const t = setInterval(() => {
      api.get(`/accounting/payment-requests/${p.id}`).then((next) => {
        setP(next);
        if (next.status !== p.status || next.documentNumber !== p.documentNumber) onChanged?.(next);
      }).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(t);
  }, [waiting, p.id, p.status, p.documentNumber, onChanged]);

  // Recorded on the server (log and history); a failure here never blocks sending.
  const markSent = (channel) => { api.post(`/accounting/payment-requests/${p.id}/sent`, { channel }).catch(() => {}); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(p.url); markSent('copy'); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setError('לא ניתן להעתיק. סמנו את הקישור והעתיקו ידנית.'); }
  };
  const cancel = async () => {
    if (!confirm('לבטל את בקשת התשלום? הקישור ב-Morning יישאר פתוח; אם הלקוח ישלם בכל זאת, התשלום יירשם עם הערה.')) return;
    setBusy(true); setError(null);
    try { const next = await api.post(`/accounting/payment-requests/${p.id}/cancel`); setP(next); onChanged?.(next); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const status = PAYMENT_STATUS[p.status] ?? PAYMENT_STATUS.pending;
  const message = `שלום ${p.customerName}, זה הקישור לתשלום על ההזמנה (${fmtMoney(p.amount).replace(/[⁦⁩]/g, '')}): ${p.url}`;

  return (
    <div className={`space-y-3 text-sm ${compact ? '' : 'rounded-xl border border-charcoal-100 p-4'}`}>
      <div className="flex flex-wrap items-center gap-2">
        {p.status === 'paid' ? <CheckCircle2 className="h-5 w-5 text-sage-600" /> : p.status === 'pending' ? <Clock className="h-5 w-5 text-amber-600" /> : <AlertTriangle className="h-5 w-5 text-charcoal-400" />}
        <span className="font-semibold">בקשת תשלום ב-{p.methodLabel} · {fmtMoney(p.amount)}</span>
        <span className={`chip ${status.cls}`}>{status.label}</span>
        {waiting && <Spinner className="h-3.5 w-3.5 text-charcoal-400" />}
      </div>

      {p.status === 'pending' && p.url && (
        <>
          <div className="flex items-center gap-2 rounded-lg bg-charcoal-50 px-3 py-2">
            <a href={p.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-sky-700 underline" dir="ltr">{p.url}</a>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary px-3 py-1.5" onClick={copy}>{copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? 'הועתק' : 'העתקת הקישור'}</button>
            <a className="btn-secondary px-3 py-1.5" href={whatsappLink(phone, message)} target="_blank" rel="noopener noreferrer" onClick={() => markSent('whatsapp')}><MessageCircle className="h-4 w-4" /> שליחה ב-WhatsApp</a>
            <button className="btn-ghost px-3 py-1.5" onClick={cancel} disabled={busy}>{busy ? <Spinner /> : <XCircle className="h-4 w-4" />} ביטול הבקשה</button>
          </div>
          {p.emailedTo && <p className="flex items-center gap-1.5 text-xs text-charcoal-500"><Mail className="h-3.5 w-3.5" /> Morning שלחה את הקישור גם למייל <span dir="ltr">{p.emailedTo}</span></p>}
          <p className="text-xs text-charcoal-500">הסטטוס מתעדכן לבד כשהתשלום מגיע. בתוקף עד {fmtDateTime(p.expiresAt)}.</p>
        </>
      )}

      {(p.status === 'paid' || p.status === 'refunded') && (
        <div className="space-y-1">
          <p>שולם {fmtMoney(p.paidAmount)} · {fmtDateTime(p.paidAt)}</p>
          {p.transactions.map((t) => (
            <p key={t.id} className="text-xs text-charcoal-500" dir="auto">עסקה {t.id}{t.gateway ? ` · ${t.gateway}` : ''}{t.gatewayTransactionId ? ` · אסמכתה ${t.gatewayTransactionId}` : ''}</p>
          ))}
          {p.documentNumber
            ? <p>קבלה מס' {p.documentNumber} הופקה ב-Morning {p.pdfUrl && <a className="mr-1 inline-flex items-center gap-1 text-sky-700 underline" href={p.pdfUrl} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-3.5 w-3.5" /> פתיחה</a>}</p>
            : <p className="text-charcoal-500">מחכים לקבלה ש-Morning מפיקה אחרי התשלום…</p>}
        </div>
      )}

      {p.status === 'failed' && p.error && <p className="text-red-700">{p.error}</p>}
      {p.status === 'cancelled' && <p className="text-charcoal-500">הבקשה בוטלה{p.note ? '' : '.'} אפשר לשלוח בקשה חדשה או להפיק קבלה.</p>}
      {p.note && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">{p.note}</p>}
      <ErrorNote error={error} />
    </div>
  );
}
