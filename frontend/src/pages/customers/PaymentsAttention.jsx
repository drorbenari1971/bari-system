// Payment requests that need the owner: waiting for payment, or paid with something to check
// (a different amount, paid after cancel, a receipt not linked yet).
import { useCallback, useEffect, useState } from 'react';
import { Wallet } from 'lucide-react';
import { api } from '../../api.js';
import PaymentRequestStatus from './PaymentRequestStatus.jsx';

export default function PaymentsAttention({ refreshKey, onChanged }) {
  const [items, setItems] = useState([]);
  const load = useCallback(() => api.get('/accounting/payment-requests?attention=1').then(setItems).catch(() => setItems([])), []);
  useEffect(() => { load(); }, [load, refreshKey]);
  const changed = useCallback(() => { load(); onChanged(); }, [load, onChanged]);

  if (!items.length) return null;
  return (
    <div className="rounded-xl border border-charcoal-100 p-4">
      <div className="mb-3 flex items-center gap-2 font-semibold"><Wallet className="h-4 w-4 text-sage-500" /> בקשות תשלום פתוחות ({items.length})</div>
      <ul className="divide-y divide-charcoal-100">
        {items.map((p) => (
          <li key={p.id} className="py-3 first:pt-0 last:pb-0">
            <div className="mb-1 text-xs text-charcoal-500" dir="auto">{p.customerName}</div>
            <PaymentRequestStatus payment={p} compact onChanged={changed} />
          </li>
        ))}
      </ul>
    </div>
  );
}
