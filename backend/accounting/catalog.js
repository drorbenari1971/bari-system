// @ts-check
// The product catalog (Morning "items"): read by the order form, managed from the settings screen.
// Morning is the only copy: every change is made there first, and the short cache is dropped, so the
// order form sees it at once. Prices are agorot here and shekels at the provider.
import './schema.js'; // tables must exist before statements are prepared
import { getConnection } from './connections.js';
import { getProvider } from './providers/index.js';
import { AccountingError } from './errors.js';
import * as audit from './audit.js';

/**
 * @typedef {{ id: string, name: string, description: string, price: number, currency: string }} CatalogItem  price in agorot
 * @typedef {{ name?: unknown, description?: unknown, price?: unknown }} CatalogItemInput
 */

const CATALOG_TTL_MS = 5 * 60_000;
const MAX_PRICE_AGOROT = 10_000_000; // 100,000 ₪
const MAX_NAME = 100;
const MAX_DESCRIPTION = 500;
const ITEM_ID_RE = /^[A-Za-z0-9-]{1,64}$/;

// Injectable provider dependencies (fetch, sleep), for tests.
/** @type {object} */
let providerDeps = {};
export const setCatalogDeps = (deps = {}) => { providerDeps = deps; };

/** @type {Map<number, { at: number, items: CatalogItem[] }>} */
const cache = new Map();
export const clearCatalogCache = () => cache.clear();

const invalid = (message) => new AccountingError(message, { code: 'validation' });
const log = (message) => console.log(`[catalog] ${message}`);

function requireCatalog(connectionId) {
  const conn = getConnection(connectionId);
  if (!conn) throw new AccountingError('החיבור לא נמצא', { code: 'not_found', status: 404 });
  if (!conn.enabled) throw new AccountingError('החיבור מושבת. הפעילו אותו כדי לעבוד עם המוצרים.', { code: 'conflict', status: 409 });
  const provider = getProvider(conn.provider);
  if (typeof provider.listItems !== 'function') throw invalid('הספק לא תומך בקטלוג מוצרים');
  return { conn, provider };
}

function requireManagement(provider) {
  if (!provider.capabilities.managesCatalog) throw invalid('הספק לא מאפשר לערוך מוצרים');
}

/** @param {unknown} id */
function itemId(id) {
  const s = String(id ?? '');
  if (!ITEM_ID_RE.test(s)) throw invalid('מזהה מוצר לא תקין');
  return s;
}

/**
 * Validates a product from the screen. On update only the given fields are checked and returned.
 * @param {CatalogItemInput} input
 * @param {{ partial?: boolean }} [options]
 * @returns {{ name?: string, description?: string, price?: number }}
 */
export function normalizeItem(input = {}, { partial = false } = {}) {
  /** @type {{ name?: string, description?: string, price?: number }} */
  const out = {};
  if (!partial || input.name !== undefined) {
    const name = String(input.name ?? '').trim().replace(/\s+/g, ' ');
    if (!name) throw invalid('חסר שם מוצר');
    if (name.length > MAX_NAME) throw invalid(`שם המוצר: עד ${MAX_NAME} תווים`);
    out.name = name;
  }
  if (!partial || input.description !== undefined) {
    const description = String(input.description ?? '').trim();
    if (description.length > MAX_DESCRIPTION) throw invalid(`תיאור: עד ${MAX_DESCRIPTION} תווים`);
    out.description = description;
  }
  if (!partial || input.price !== undefined) {
    const price = Number(input.price);
    if (!Number.isInteger(price) || price < 0 || price > MAX_PRICE_AGOROT) throw invalid('מחיר לא תקין');
    out.price = price;
  }
  if (partial && !Object.keys(out).length) throw invalid('אין שינוי לשמור');
  return out;
}

/**
 * The catalog, from a short cache (the order form opens often).
 * @param {number} connectionId
 * @param {{ fresh?: boolean }} [options]  fresh: read from the provider now (the settings screen)
 * @returns {Promise<CatalogItem[]>}
 */
export async function listCatalog(connectionId, { fresh = false } = {}) {
  const { conn, provider } = requireCatalog(connectionId);
  const hit = cache.get(conn.id);
  if (!fresh && hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.items;
  const items = await provider.listItems(conn, providerDeps);
  cache.set(conn.id, { at: Date.now(), items });
  return items;
}

/**
 * Adds a product at the provider. Never retried after a network or server failure: the error says to
 * check the list before adding again.
 * @returns {Promise<CatalogItem>}
 */
export async function addItem(connectionId, input) {
  const { conn, provider } = requireCatalog(connectionId);
  requireManagement(provider);
  const item = /** @type {{ name: string, description: string, price: number }} */ (normalizeItem(input));
  let created;
  try {
    created = await provider.createItem(conn, item, providerDeps);
  } catch (err) {
    if (err instanceof AccountingError && err.uncertain) {
      cache.delete(conn.id);
      throw new AccountingError(`לא ידוע אם המוצר נוסף ב-Morning (${err.message}). רעננו את הרשימה לפני שמוסיפים שוב.`, { code: err.code, status: 502 });
    }
    throw err;
  }
  cache.delete(conn.id);
  audit.record({ action: 'catalog.item_created', source: 'manual', entityType: 'catalog_item', entityId: created.id, externalId: created.id, after: item });
  log(`item ${created.id} added (${item.price} agorot)`);
  return created;
}

/**
 * Changes a product's name, description or price at the provider. Documents already issued keep the
 * old details: they are copies.
 * @returns {Promise<CatalogItem>}
 */
export async function updateItem(connectionId, id, input) {
  const { conn, provider } = requireCatalog(connectionId);
  requireManagement(provider);
  const ext = itemId(id);
  const patch = normalizeItem(input, { partial: true });
  const before = (await listCatalog(conn.id)).find((i) => i.id === ext) ?? null;
  const updated = await provider.updateItem(conn, ext, patch, providerDeps);
  cache.delete(conn.id);
  audit.record({
    action: 'catalog.item_updated', source: 'manual', entityType: 'catalog_item', entityId: ext, externalId: ext,
    before: before ? { name: before.name, description: before.description, price: before.price } : null, after: patch,
  });
  log(`item ${ext} updated (${Object.keys(patch).join(', ')})`);
  return updated;
}

/** Deletes a product at the provider. Documents already issued are not affected. */
export async function removeItem(connectionId, id) {
  const { conn, provider } = requireCatalog(connectionId);
  requireManagement(provider);
  const ext = itemId(id);
  const before = (await listCatalog(conn.id)).find((i) => i.id === ext) ?? null;
  await provider.deleteItem(conn, ext, providerDeps);
  cache.delete(conn.id);
  audit.record({ action: 'catalog.item_deleted', source: 'manual', entityType: 'catalog_item', entityId: ext, externalId: ext, before: before ? { name: before.name, price: before.price } : null });
  log(`item ${ext} deleted`);
  return { ok: true };
}
