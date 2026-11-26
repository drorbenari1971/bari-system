// @ts-check
// Payment methods: one list, kept as data, used by every screen (the order form today, the customer
// form later). Adding or removing a method is a change to this list only.
//
// channel 'provider': collected online through the provider's payment page (Morning). `providerGroup`
//   is a neutral name; each provider maps it to its own code and declares which groups it supports.
// channel 'manual': money arrives outside the system (PayBox, bank transfer, cash...). The owner
//   records it and the receipt is issued as today. If Morning adds one of these one day, the method
//   gets a providerGroup and moves to channel 'provider'.
// `receipt` is how the payment is written on a receipt (method + app), as the receipt mapper expects.
import { AccountingError } from './errors.js';

/**
 * @typedef {'card'|'bit'|'google_pay'|'apple_pay'|'paypal'} ProviderGroup
 * @typedef {{ method: 'card'|'app'|'bank_transfer'|'cash'|'paypal'|'other', app?: string }} ReceiptPayment
 * @typedef {Object} PaymentMethod
 * @property {string} id
 * @property {string} label            Hebrew, shown to the owner (and later to customers)
 * @property {'provider'|'manual'} channel
 * @property {ProviderGroup} [providerGroup]  channel 'provider' only
 * @property {ReceiptPayment} receipt
 *
 * @typedef {PaymentMethod & { available: boolean, enabled: boolean }} PaymentMethodView
 */

/** @type {ReadonlyArray<Readonly<PaymentMethod>>} */
export const PAYMENT_METHODS = Object.freeze([
  { id: 'card', label: 'כרטיס אשראי', channel: 'provider', providerGroup: 'card', receipt: { method: 'card' } },
  { id: 'bit', label: 'Bit', channel: 'provider', providerGroup: 'bit', receipt: { method: 'app', app: 'Bit' } },
  { id: 'apple_pay', label: 'Apple Pay', channel: 'provider', providerGroup: 'apple_pay', receipt: { method: 'app', app: 'Apple Pay' } },
  { id: 'google_pay', label: 'Google Pay', channel: 'provider', providerGroup: 'google_pay', receipt: { method: 'app', app: 'Google Pay' } },
  { id: 'paypal', label: 'PayPal', channel: 'provider', providerGroup: 'paypal', receipt: { method: 'paypal' } },
  { id: 'paybox', label: 'PayBox', channel: 'manual', receipt: { method: 'app', app: 'PayBox' } },
  { id: 'bank_transfer', label: 'העברה בנקאית', channel: 'manual', receipt: { method: 'bank_transfer' } },
  { id: 'cash', label: 'מזומן', channel: 'manual', receipt: { method: 'cash' } },
  { id: 'other', label: 'אחר', channel: 'manual', receipt: { method: 'other' } },
].map((m) => Object.freeze(m)));

/** Methods turned on when the owner has not chosen yet: everything except PayPal (rare in Israel). */
const DEFAULT_ENABLED = PAYMENT_METHODS.filter((m) => m.id !== 'paypal').map((m) => m.id);

/** @param {string} id */
export const getMethod = (id) => PAYMENT_METHODS.find((m) => m.id === id) ?? null;

/**
 * Every method with whether this provider can collect it (`available`) and whether the owner turned it
 * on (`enabled`, from the connection's `paymentMethods` setting).
 * @param {{ capabilities: { paymentGroups?: string[] } }} provider
 * @param {{ paymentMethods?: string[] }} [settings]
 * @returns {PaymentMethodView[]}
 */
export function methodsFor(provider, settings = {}) {
  const groups = provider.capabilities.paymentGroups ?? [];
  const chosen = Array.isArray(settings.paymentMethods) ? settings.paymentMethods : DEFAULT_ENABLED;
  return PAYMENT_METHODS.map((m) => {
    const available = m.channel === 'manual' || groups.includes(/** @type {string} */ (m.providerGroup));
    return { ...m, available, enabled: available && chosen.includes(m.id) };
  });
}

/**
 * A method that can be collected online now, or a Hebrew error explaining why not.
 * @param {{ capabilities: { paymentGroups?: string[] } }} provider
 * @param {{ paymentMethods?: string[] }} settings
 * @param {string} id
 * @returns {PaymentMethodView}
 */
export function requireOnlineMethod(provider, settings, id) {
  const m = methodsFor(provider, settings).find((x) => x.id === id);
  if (!m) throw new AccountingError('אמצעי תשלום לא מוכר', { code: 'validation' });
  if (m.channel !== 'provider') throw new AccountingError(`${m.label} לא נגבה דרך Morning: רשמו את התשלום והפיקו קבלה.`, { code: 'validation' });
  if (!m.available) throw new AccountingError(`Morning לא תומכת בגבייה ב-${m.label}`, { code: 'validation' });
  if (!m.enabled) throw new AccountingError(`${m.label} כבוי בהגדרות הגבייה`, { code: 'validation' });
  return m;
}

/**
 * Validates the owner's choice for the `paymentMethods` connection setting.
 * @param {unknown} value
 * @returns {string[]}
 */
export function validateEnabledMethods(value) {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || !getMethod(id))) {
    throw new AccountingError('רשימת אמצעי תשלום לא תקינה', { code: 'validation' });
  }
  return [...new Set(value)];
}
