// Is this "new" customer already in the system? Used live by the "הזמנה חדשה" form while the owner
// types, and again when the order is submitted, so a duplicate customer is never created.
//
// Order of evidence (normalized like identity.js: phone digits only, email lower case, name trimmed):
//   1. phone, 2. email, 3. full name. A phone or email match is decisive when it points to one
//   customer. A name alone decides only when no phone or email was entered; a customer with the same
//   name but another phone is listed as a possibility, never picked automatically.
import './schema.js'; // tables must exist before statements are prepared
import { db } from '../db.js';
import { normalizePhone, normalizeEmail, normalizeName } from './model.js';
import { PURCHASE_KINDS } from './customersQuery.js';
import { AccountingError } from './errors.js';

const MAX_LISTED = 10;
const KINDS_SQL = `('${PURCHASE_KINDS.join("', '")}')`;

const byPhone = db.prepare(`
  SELECT customer_id AS id FROM customer_identities WHERE kind = 'phone' AND value = ?
  UNION SELECT id FROM customers WHERE phone_norm = ?
`);
const byEmail = db.prepare(`
  SELECT customer_id AS id FROM customer_identities WHERE kind = 'email' AND value = ?
  UNION SELECT id FROM customers WHERE lower(trim(email)) = ?
  UNION SELECT r.customer_id FROM acc_customer_records r, json_each(r.emails) e WHERE lower(trim(e.value)) = ?
`);
const byName = db.prepare(`
  SELECT customer_id AS id FROM customer_identities WHERE kind = 'name' AND value = ?
  UNION SELECT id FROM customers WHERE lower(trim(display_name)) = ?
`);
const customerView = db.prepare(`
  SELECT c.id, c.display_name AS name, c.phone, c.email,
    (SELECT COUNT(*) FROM acc_documents d WHERE d.customer_id = c.id AND d.kind IN ${KINDS_SQL}
      AND d.status NOT IN ('cancelled', 'cancelling')) AS purchases
  FROM customers c WHERE c.id = ?
`);

const view = (ids) => [...new Set(ids)].slice(0, MAX_LISTED).map((id) => ({ ...customerView.get(id) })).filter((c) => c.id);

/**
 * @param {{ name?: string, mobile?: string, email?: string }} input  what was typed in "לקוח חדש"
 * @returns {{ match: 'phone'|'email'|'name'|null, auto: boolean, customers: object[] }}
 *   auto: exactly one customer, found by phone or email (or by name when no phone or email was entered)
 */
export function findCustomerMatches({ name = '', mobile = '', email = '' } = {}) {
  const phone = normalizePhone(mobile);
  const mail = normalizeEmail(email);
  const fullName = normalizeName(name);

  if (phone) {
    const customers = view(byPhone.all(phone, phone).map((r) => r.id));
    if (customers.length) return { match: 'phone', auto: customers.length === 1, customers };
  }
  if (mail) {
    const customers = view(byEmail.all(mail, mail, mail).map((r) => r.id));
    if (customers.length) return { match: 'email', auto: customers.length === 1, customers };
  }
  if (fullName) {
    const customers = view(byName.all(fullName, fullName).map((r) => r.id));
    if (customers.length) return { match: 'name', auto: !phone && !mail && customers.length === 1, customers };
  }
  return { match: null, auto: false, customers: [] };
}

/**
 * The check at save time: throws (409, code 'duplicate_customer', details = the matches) when the new
 * customer already exists. A same-name customer is not a duplicate when a phone or email was entered
 * and matched nobody: that is another person with the same name.
 */
export function assertNewCustomer(customer) {
  const found = findCustomerMatches(customer);
  const hasContact = !!(normalizePhone(customer.mobile) || normalizeEmail(customer.email));
  if (!found.match || (found.match === 'name' && hasContact)) return;
  const message = found.customers.length === 1
    ? 'הלקוח כבר קיים במערכת ולכן לא נוצר לקוח חדש.'
    : `נמצאו ${found.customers.length} לקוחות תואמים במערכת ולכן לא נוצר לקוח חדש. בחרו את הלקוח המתאים.${found.match === 'name' ? ' אם זה לקוח אחר עם אותו שם, הוסיפו טלפון או מייל.' : ''}`;
  throw new AccountingError(message, { code: 'duplicate_customer', status: 409, details: found });
}
