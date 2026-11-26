// The Morning (Green Invoice) provider.
import { MorningClient, ENVIRONMENTS } from './client.js';
import {
  toCanonicalCustomer, toCanonicalDocument, toMorningClientRequest, toMorningReceiptRequest, toCatalogItem,
  toMorningPaymentFormRequest, PAYMENT_GROUP_CODE, toMorningItemRequest,
} from './mapper.js';
import { AccountingError } from '../../errors.js';
import * as webhooks from './webhooks.js';

/** @param {import('../base.js').Connection} conn @param {object} [deps] */
export const clientFor = (conn, deps) => new MorningClient({
  environment: conn.environment,
  clientId: conn.credentials.clientId,
  clientSecret: conn.credentials.clientSecret,
}, deps);

/** Morning's answer to a create request identical to an existing record ("קיימת כבר בקשה עם נתונים זהים"). */
const EXISTING_CLIENT_CODE = 1010;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** @type {import('../base.js').AccountingProvider} */
const morning = {
  id: 'morning',
  label: 'Morning (חשבונית ירוקה)',
  environments: Object.fromEntries(Object.entries(ENVIRONMENTS).map(([k, v]) => [k, { label: v.label }])),
  credentialFields: [
    { key: 'clientId', label: 'Client ID', secret: false, placeholder: 'a1b2c3d4-e5f6-…' },
    { key: 'clientSecret', label: 'Client Secret', secret: true },
  ],
  // From the official spec: webhooks exist only for creation events; documents have no
  // "last updated" field or filter.
  capabilities: {
    issuesReceipts: true,
    managesCatalog: true, // items: add, update, delete
    collectsPayments: true, // the payment page (POST /payments/form); the receipt is issued by Morning
    paymentGroups: Object.keys(PAYMENT_GROUP_CODE),
    webhooks: true,
    lineItems: true,
    pdfLinks: true,
    updatedSinceFilter: false,
    documentUpdateEvents: false,
  },

  webhooks,

  /** Gets a token, then reads one document page to prove data access. */
  async testConnection(conn, deps) {
    const client = clientFor(conn, deps);
    await client.token({ force: true });
    const page = await client.request('POST', '/documents/search', { page: 1, pageSize: 1 });
    return { ok: true, details: `החיבור תקין. בחשבון ${Number(page?.total ?? 0).toLocaleString('he-IL')} מסמכים.` };
  },

  /** One page of clients. Morning cannot filter or sort by update date, so a sync reads all pages. */
  async listCustomers(conn, { page = 1, pageSize = 100 } = {}, deps) {
    const r = await clientFor(conn, deps).request('POST', '/clients/search', { page, pageSize });
    const items = (r?.items ?? []).map(toCanonicalCustomer);
    const pages = Number(r?.pages) || (items.length < pageSize ? page : page + 1);
    return { items, page, pageSize, total: Number(r?.total ?? items.length), pages };
  },

  /**
   * One page of documents, sorted by document date so the order stays stable between pages.
   * The search already includes item rows and payments, so no per-document request is needed.
   */
  async listDocuments(conn, { page = 1, pageSize = 100 } = {}, deps) {
    const r = await clientFor(conn, deps).request('POST', '/documents/search', { page, pageSize, sort: 'documentDate' });
    const items = (r?.items ?? []).map(toCanonicalDocument);
    const pages = Number(r?.pages) || (items.length < pageSize ? page : page + 1);
    return { items, page, pageSize, total: Number(r?.total ?? items.length), pages };
  },

  /** One document (includes linked documents), or null when Morning does not have it. */
  async getDocument(conn, externalId, deps) {
    try {
      return toCanonicalDocument(await clientFor(conn, deps).request('GET', `/documents/${encodeURIComponent(externalId)}`));
    } catch (err) {
      if (err.code === 'not_found') return null;
      throw err;
    }
  },

  // ---- Orders: creating clients and receipts (writes to Morning) ----

  /** The product catalog (Morning "items"), all pages. */
  async listItems(conn, deps) {
    const client = clientFor(conn, deps);
    const items = [];
    for (let page = 1; page <= 20; page++) {
      const r = await client.request('POST', '/items/search', { page, pageSize: 100 });
      items.push(...(r?.items ?? []).map(toCatalogItem));
      if (!r?.pages || page >= r.pages) break;
    }
    return items;
  },

  /** Adds a catalog item. Never retried after a network or server failure (err.uncertain). */
  async createItem(conn, item, deps) {
    return toCatalogItem(await clientFor(conn, deps).request('POST', '/items', toMorningItemRequest(item), { creates: true }));
  },

  /** Changes only the given fields of a catalog item (Morning applies a partial update). */
  async updateItem(conn, externalId, patch, deps) {
    return toCatalogItem(await clientFor(conn, deps).request('PUT', `/items/${encodeURIComponent(externalId)}`, toMorningItemRequest(patch, { partial: true })));
  },

  /** Deletes a catalog item. One that Morning no longer has counts as deleted. */
  async deleteItem(conn, externalId, deps) {
    try {
      await clientFor(conn, deps).request('DELETE', `/items/${encodeURIComponent(externalId)}`);
    } catch (err) {
      if (err.code !== 'not_found') throw err;
    }
  },

  /**
   * Creates a client card. Never retried after a network or server failure (err.uncertain).
   * Morning refuses a second card with the same details (error 1010) and names the existing card in the
   * message: that card is returned instead, so the order goes on with it.
   */
  async createCustomer(conn, customer, deps) {
    try {
      return toCanonicalCustomer(await clientFor(conn, deps).request('POST', '/clients', toMorningClientRequest(customer), { creates: true }));
    } catch (err) {
      const existingId = err.details?.errorCode === EXISTING_CLIENT_CODE ? String(err.details.errorMessage ?? '').match(UUID_RE)?.[0] : null;
      const existing = existingId ? await morning.getCustomer(conn, existingId, deps) : null;
      if (!existing) throw err;
      return existing;
    }
  },

  /** The receipt as a PDF (base64) without creating anything. */
  async previewReceipt(conn, order, deps) {
    const r = await clientFor(conn, deps).request('POST', '/documents/preview', toMorningReceiptRequest(order));
    return { pdfBase64: r?.file ?? '' };
  },

  /** Issues the receipt. Never retried after a network or server failure (err.uncertain). */
  async createReceipt(conn, order, deps) {
    const r = await clientFor(conn, deps).request('POST', '/documents', toMorningReceiptRequest(order), { creates: true });
    return { externalId: String(r?.id ?? ''), number: String(r?.number ?? ''), pdfUrl: r?.url?.he ?? r?.url?.origin ?? '' };
  },

  /**
   * A payment page for the order (Morning's default clearing terminal). Never retried after a network
   * or server failure (err.uncertain): a second page for the same order could be paid twice.
   * @returns {Promise<{ url: string }>}
   */
  async createPaymentForm(conn, order, { group, ref, emails }, deps) {
    const r = await clientFor(conn, deps).request('POST', '/payments/form', toMorningPaymentFormRequest(order, { group, ref, emails }), { creates: true });
    if (r?.success === false || !r?.url) {
      throw new AccountingError(`Morning לא יצרה דף תשלום${r?.errorDescription ? `: ${r.errorDescription}` : ''}${r?.errorCode ? ` (קוד ${r.errorCode})` : ''}.`, { code: 'payment_refused' });
    }
    return { url: String(r.url) };
  },

  /** Receipts of a client on a date, to check whether an uncertain issue went through. */
  async findReceipts(conn, { clientId, date }, deps) {
    const r = await clientFor(conn, deps).request('POST', '/documents/search', { page: 1, pageSize: 50, type: [400], clientId, fromDate: date, toDate: date });
    return (r?.items ?? []).map(toCanonicalDocument);
  },

  /**
   * Deletes a client card. Morning deletes only an inactive card with no documents, payment tokens or
   * recurring charges, so an active card is deactivated first and reactivated if the delete is refused.
   * @returns {Promise<'deleted' | 'not_found'>}
   */
  async deleteCustomer(conn, externalId, { active = true } = {}, deps) {
    const client = clientFor(conn, deps);
    const path = `/clients/${encodeURIComponent(externalId)}`;
    try {
      if (active) await client.request('PUT', path, { active: false });
      await client.request('DELETE', path);
      return 'deleted';
    } catch (err) {
      if (err.code === 'not_found') return 'not_found';
      if (active) await client.request('PUT', path, { active: true }).catch(() => {});
      throw err;
    }
  },

  /** One client, or null when Morning no longer has it. */
  async getCustomer(conn, externalId, deps) {
    try {
      return toCanonicalCustomer(await clientFor(conn, deps).request('GET', `/clients/${encodeURIComponent(externalId)}`));
    } catch (err) {
      if (err.code === 'not_found') return null;
      throw err;
    }
  },
};

export default morning;
