/**
 * A7SHOP — Pure-JS Database Helpers (`tgcloud/lib/db-helpers.js`)
 *
 * 100% Pure Modern JavaScript + `sdk/db` + Web Standard APIs. Zero npm imports.
 * Highlights:
 * - Atomic SQLite single-statement FIFO inventory claiming (prevents double-selling
 *   under concurrent `successful_payment` webhooks without needing explicit locks).
 * - Application-level referential integrity helpers (required since SQLite FKs are
 *   disabled in Telegram Serverless).
 * - Server-side admin authorization check against KV whitelist + DB role.
 */

import { db, cache } from 'sdk';
import { eq, and, lte, desc, asc, sql } from 'sdk/db';
import { users, products, inventory, orders, signingJobs } from '../schema.js';
import {
  CACHE_KEYS,
  getAdminTelegramIds,
  sha256Hex,
  generateOrderCode,
  generateUuid,
  invalidateCatalogCache,
} from './config.js';

// ===========================================================================
// USERS & AUTHORIZATION
// ===========================================================================

/**
 * Server-side Admin verification.
 * Checks KV `config:admin_ids` whitelist AND `users.role === 'admin'`.
 * Never trust client-supplied role flags.
 *
 * @param {number} telegramId
 * @returns {Promise<boolean>}
 */
export async function isAdminUser(telegramId) {
  const numericId = Number(telegramId);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) return false;

  const adminIds = await getAdminTelegramIds();
  if (adminIds.includes(numericId)) return true;

  const row = await db
    .select({ role: users.role, isBanned: users.isBanned })
    .from(users)
    .where(eq(users.telegramId, numericId))
    .get();

  return Boolean(row && row.role === 'admin' && !row.isBanned);
}

/**
 * Check whether a Telegram user already has a row in `users`.
 * Used before `upsertUser` to enforce anti-abuse "brand-new users only" referral capture.
 *
 * @param {number} telegramId
 * @returns {Promise<boolean>}
 */
export async function userExists(telegramId) {
  const numericId = Number(telegramId);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) return false;
  const row = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.telegramId, numericId))
    .get();
  return Boolean(row);
}

/**
 * Create or update a Telegram user record safely.
 *
 * @param {{ id: number, username?: string, first_name?: string, last_name?: string, language_code?: string }} tgUser
 * @returns {Promise<object>}
 */
export async function upsertUser(tgUser) {
  if (!tgUser || !Number.isSafeInteger(Number(tgUser.id))) {
    throw new Error('Invalid Telegram user object');
  }

  const telegramId = Number(tgUser.id);
  const adminIds = await getAdminTelegramIds();
  const isWhitelistedAdmin = adminIds.includes(telegramId);
  const now = new Date();

  const existing = await db
    .select()
    .from(users)
    .where(eq(users.telegramId, telegramId))
    .get();

  if (existing) {
    const nextRole = isWhitelistedAdmin ? 'admin' : existing.role;
    const [updated] = await db
      .update(users)
      .set({
        username: tgUser.username ?? null,
        firstName: tgUser.first_name || existing.firstName || 'User',
        lastName: tgUser.last_name ?? null,
        languageCode: tgUser.language_code || existing.languageCode || 'en',
        role: nextRole,
        updatedAt: now,
      })
      .where(eq(users.telegramId, telegramId))
      .returning();

    return updated;
  }

  const [created] = await db
    .insert(users)
    .values({
      telegramId,
      username: tgUser.username ?? null,
      firstName: tgUser.first_name || 'User',
      lastName: tgUser.last_name ?? null,
      languageCode: tgUser.language_code || 'en',
      role: isWhitelistedAdmin ? 'admin' : 'customer',
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return created;
}

/**
 * Save captured iPhone UDID and device metadata from `.mobileconfig` callback.
 *
 * @param {{ telegramId: number, udid: string, deviceModel?: string, iosVersion?: string }} params
 * @returns {Promise<object|null>}
 */
export async function saveUserDeviceUdid({ telegramId, udid, deviceModel = null, iosVersion = null }) {
  const cleanUdid = String(udid || '').trim();
  if (!cleanUdid || cleanUdid.length < 20 || cleanUdid.length > 64) {
    throw new Error('Invalid iOS UDID format');
  }

  const [updated] = await db
    .update(users)
    .set({
      udid: cleanUdid,
      deviceModel: deviceModel ? String(deviceModel).slice(0, 64) : null,
      iosVersion: iosVersion ? String(iosVersion).slice(0, 32) : null,
      updatedAt: new Date(),
    })
    .where(eq(users.telegramId, Number(telegramId)))
    .returning();

  return updated ?? null;
}

// ===========================================================================
// PRODUCTS & HOT-CACHED CATALOG
// ===========================================================================

/**
 * Count available keys for a single product using the partial FIFO index.
 *
 * @param {number} productId
 * @returns {Promise<number>}
 */
export async function getAvailableStockCount(productId) {
  return db.$count(
    inventory,
    and(eq(inventory.productId, Number(productId)), eq(inventory.status, 'available'))
  );
}

/**
 * Fetch active catalog products joined with real-time available stock counts.
 * Uses `cache` with 60s TTL; automatically invalidated on product/stock writes.
 *
 * @param {{ category?: string, includeInactive?: boolean, bypassCache?: boolean }} [opts]
 * @returns {Promise<Array<object>>}
 */
export async function getCatalogWithStock(opts = {}) {
  const { category = null, includeInactive = false, bypassCache = false } = opts;
  const canUseCache = !includeInactive && !category && !bypassCache;

  if (canUseCache) {
    const hit = await cache.get(CACHE_KEYS.CATALOG_ACTIVE);
    if (Array.isArray(hit)) return hit;
  }

  const conditions = [];
  if (!includeInactive) conditions.push(eq(products.isActive, true));
  if (category) conditions.push(eq(products.category, category));

  const productRows = conditions.length
    ? await db
        .select()
        .from(products)
        .where(...conditions)
        .orderBy(asc(products.sortOrder), desc(products.id))
        .all()
    : await db
        .select()
        .from(products)
        .orderBy(asc(products.sortOrder), desc(products.id))
        .all();

  // Single aggregate query over the partial index for all available inventory
  const stockRows = await db.all(sql`
    SELECT product_id, COUNT(*) AS stock_count
    FROM inventory
    WHERE status = 'available'
    GROUP BY product_id
  `);

  const stockMap = new Map();
  for (const row of stockRows) {
    stockMap.set(Number(row.product_id), Number(row.stock_count));
  }

  const catalog = productRows.map((p) => {
    const localStock = stockMap.get(p.id) ?? 0;
    const isUnlimited = p.fulfillmentType !== 'local_stock';
    return {
      ...p,
      availableStock: isUnlimited ? 999 : localStock,
      inStock: isUnlimited || localStock > 0,
    };
  });

  if (canUseCache && JSON.stringify(catalog).length < 55_000) {
    await cache.set(CACHE_KEYS.CATALOG_ACTIVE, catalog, { ttl: 60 }).catch(() => {});
  }

  return catalog;
}

/**
 * Application-level safe product deletion (no DB foreign keys in tgcloud).
 * Refuses hard delete if historical orders exist — archives (`isActive = false`) instead.
 *
 * @param {number} productId
 * @returns {Promise<{ action: 'deleted' | 'archived' }>}
 */
export async function deleteOrArchiveProduct(productId) {
  const id = Number(productId);
  const existingOrders = await db.$count(orders, eq(orders.productId, id));

  if (existingOrders > 0) {
    await db
      .update(products)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(products.id, id))
      .run();
    await invalidateCatalogCache();
    return { action: 'archived' };
  }

  // Delete unsold children before parent to keep DB orphan-free
  await db.delete(inventory).where(eq(inventory.productId, id)).run();
  await db.delete(products).where(eq(products.id, id)).run();
  await invalidateCatalogCache();
  return { action: 'deleted' };
}

// ===========================================================================
// INVENTORY — ATOMIC CONCURRENCY-SAFE KEY CLAIMING & BULK IMPORT
// ===========================================================================

/**
 * Atomically claim ONE available digital key for a product under high concurrency.
 *
 * Concurrency guarantee:
 * Executes as a single SQLite `UPDATE ... WHERE id = (SELECT ... LIMIT 1) AND status = 'available' RETURNING ...`
 * statement. SQLite acquires an exclusive write lock for the statement, making it
 * impossible for two simultaneous `successful_payment` webhooks to claim the same key.
 *
 * @param {{ productId: number, orderId: number, telegramId: number }} params
 * @returns {Promise<{ id: number, productId: number, keyValue: string, supplierSource: string, batchId: string | null, claimedAt: Date } | null>}
 */
export async function claimAvailableKeyAtomically({ productId, orderId, telegramId }) {
  const pid = Number(productId);
  const oid = Number(orderId);
  const tgId = Number(telegramId);

  if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(oid) || !Number.isSafeInteger(tgId)) {
    throw new Error('claimAvailableKeyAtomically requires valid integer productId, orderId, and telegramId');
  }

  const nowSec = Math.floor(Date.now() / 1000);

  const result = await db.run(sql`
    UPDATE inventory
    SET
      status = 'sold',
      order_id = ${oid},
      claimed_by_telegram_id = ${tgId},
      claimed_at = ${nowSec}
    WHERE id = (
      SELECT id
      FROM inventory
      WHERE product_id = ${pid}
        AND status = 'available'
      ORDER BY id ASC
      LIMIT 1
    )
    AND status = 'available'
    RETURNING
      id,
      product_id,
      key_value,
      supplier_source,
      batch_id,
      claimed_at
  `);

  const claimed = result.rows?.[0];
  if (!claimed) {
    return null;
  }

  // Keep catalog stock count fresh
  await invalidateCatalogCache();

  return {
    id: Number(claimed.id),
    productId: Number(claimed.product_id),
    keyValue: String(claimed.key_value),
    supplierSource: String(claimed.supplier_source),
    batchId: claimed.batch_id ?? null,
    claimedAt: new Date(Number(claimed.claimed_at) * 1000),
  };
}

/**
 * Atomically claim N keys (with automatic rollback if fewer than N keys remain).
 *
 * @param {{ productId: number, orderId: number, telegramId: number, quantity: number }} params
 * @returns {Promise<Array<{ id: number, productId: number, keyValue: string, supplierSource: string, batchId: string | null, claimedAt: Date }> | null>}
 */
export async function claimMultipleKeysAtomically({ productId, orderId, telegramId, quantity = 1 }) {
  const qty = Math.max(1, Math.floor(Number(quantity)));
  if (qty === 1) {
    const single = await claimAvailableKeyAtomically({ productId, orderId, telegramId });
    return single ? [single] : null;
  }

  const claimed = [];
  for (let i = 0; i < qty; i++) {
    const key = await claimAvailableKeyAtomically({ productId, orderId, telegramId });
    if (!key) {
      // Shortfall detected: atomically release any keys already claimed in this attempt
      for (const prev of claimed) {
        await releaseClaimedKey(prev.id, orderId);
      }
      return null;
    }
    claimed.push(key);
  }
  return claimed;
}

/**
 * Rollback a claimed key back to `available` if downstream order finalization fails.
 * Scoped by `orderId` so it can never revert a key belonging to another order.
 *
 * @param {number} inventoryId
 * @param {number} orderId
 * @returns {Promise<boolean>}
 */
export async function releaseClaimedKey(inventoryId, orderId) {
  const res = await db.run(sql`
    UPDATE inventory
    SET
      status = 'available',
      order_id = NULL,
      claimed_by_telegram_id = NULL,
      claimed_at = NULL
    WHERE id = ${Number(inventoryId)}
      AND order_id = ${Number(orderId)}
      AND status = 'sold'
  `);
  if (res.rowsAffected > 0) {
    await invalidateCatalogCache();
    return true;
  }
  return false;
}

/**
 * Bulk-import digital keys into inventory with SHA-256 deduplication.
 *
 * @param {{
 *   productId: number,
 *   rawKeys: string[],
 *   supplierSource?: string,
 *   batchId?: string,
 *   costUsdCents?: number | null
 * }} params
 * @returns {Promise<{ batchId: string, inserted: number, duplicates: number, invalid: number }>}
 */
export async function bulkImportInventory({
  productId,
  rawKeys,
  supplierSource = 'manual',
  batchId = null,
  costUsdCents = null,
}) {
  const pid = Number(productId);
  const product = await db.select({ id: products.id }).from(products).where(eq(products.id, pid)).get();
  if (!product) {
    throw new Error(`Product ${pid} not found`);
  }

  const resolvedBatchId = batchId || `batch_${Date.now()}_${generateUuid().slice(0, 8)}`;
  const seenHashes = new Set();
  const rowsToInsert = [];
  let duplicates = 0;
  let invalid = 0;

  for (const raw of rawKeys) {
    const keyValue = String(raw ?? '').trim();
    if (!keyValue || keyValue.length > 2048) {
      invalid++;
      continue;
    }

    const keyHash = await sha256Hex(`${pid}:${keyValue}`);
    if (seenHashes.has(keyHash)) {
      duplicates++;
      continue;
    }
    seenHashes.add(keyHash);

    rowsToInsert.push({
      productId: pid,
      keyValue,
      keyHash,
      supplierSource,
      batchId: resolvedBatchId,
      costUsdCents: costUsdCents === null ? null : Number(costUsdCents),
      status: 'available',
    });
  }

  let inserted = 0;
  // Chunk inserts to stay well within SQLite variable limits
  const CHUNK_SIZE = 50;
  for (let i = 0; i < rowsToInsert.length; i += CHUNK_SIZE) {
    const chunk = rowsToInsert.slice(i, i + CHUNK_SIZE);
    const res = await db
      .insert(inventory)
      .values(chunk)
      .onConflictDoNothing({ target: inventory.keyHash })
      .run();

    inserted += res.rowsAffected;
    duplicates += chunk.length - res.rowsAffected;
  }

  if (inserted > 0) {
    await invalidateCatalogCache();
  }

  return { batchId: resolvedBatchId, inserted, duplicates, invalid };
}

// ===========================================================================
// ORDERS — CHECKOUT LEDGER & IDEMPOTENT FULFILLMENT
// ===========================================================================

/**
 * Create a pending order before opening a Telegram Stars or PayPal checkout.
 *
 * @param {{
 *   telegramId: number,
 *   product: object,
 *   quantity?: number,
 *   paymentProvider: 'telegram_stars' | 'paypal',
 *   currency: 'XTR' | 'USD',
 *   amount: number
 * }} params
 * @returns {Promise<object>}
 */
export async function createPendingOrder({
  telegramId,
  product,
  quantity = 1,
  paymentProvider,
  currency,
  amount,
  promoCode = null,
  discountStars = 0,
}) {
  const orderCode = generateOrderCode();
  const invoicePayload = `ord:${orderCode}:${generateUuid().slice(0, 8)}`;

  const [created] = await db
    .insert(orders)
    .values({
      orderCode,
      telegramId: Number(telegramId),
      productId: Number(product.id),
      productTitle: String(product.title),
      quantity: Number(quantity),
      paymentProvider,
      currency,
      amount: Number(amount),
      promoCode: promoCode ? String(promoCode).toUpperCase() : null,
      discountStars: Math.max(0, Math.floor(Number(discountStars || 0))),
      status: 'pending',
      invoicePayload,
    })
    .returning();

  return created;
}

/**
 * Look up a pending/existing order by its unique `invoicePayload`.
 *
 * @param {string} invoicePayload
 * @returns {Promise<object|null>}
 */
export async function getOrderByInvoicePayload(invoicePayload) {
  return db
    .select()
    .from(orders)
    .where(eq(orders.invoicePayload, String(invoicePayload)))
    .get();
}

/**
 * Idempotently finalize an order as `delivered`, archiving the claimed key(s)
 * and incrementing user spend telemetry.
 *
 * @param {{
 *   orderId: number,
 *   providerPaymentId: string,
 *   inventoryId?: number | null,
 *   deliveredPayload: object,
 *   starsSpent?: number
 * }} params
 * @returns {Promise<object|null>}
 */
export async function markOrderDelivered({
  orderId,
  providerPaymentId,
  inventoryId = null,
  deliveredPayload,
  starsSpent = 0,
}) {
  const now = new Date();
  const [updated] = await db
    .update(orders)
    .set({
      status: 'delivered',
      providerPaymentId: String(providerPaymentId),
      inventoryId: inventoryId ? Number(inventoryId) : null,
      deliveredPayload,
      paidAt: now,
      deliveredAt: now,
    })
    .where(and(eq(orders.id, Number(orderId)), eq(orders.status, 'pending')))
    .returning();

  if (updated && starsSpent > 0) {
    await db.run(sql`
      UPDATE users
      SET total_spent_stars = total_spent_stars + ${Number(starsSpent)},
          updated_at = ${Math.floor(now.getTime() / 1000)}
      WHERE telegram_id = ${updated.telegramId}
    `);
  }

  return updated ?? null;
}

/**
 * Retrieve a user's order history for the Mini App "Orders" tab.
 *
 * @param {number} telegramId
 * @param {number} [limit=50]
 * @returns {Promise<Array<object>>}
 */
export async function getUserOrders(telegramId, limit = 50) {
  return db
    .select()
    .from(orders)
    .where(eq(orders.telegramId, Number(telegramId)))
    .orderBy(desc(orders.createdAt))
    .limit(Math.min(100, Math.max(1, Number(limit))))
    .all();
}

// ===========================================================================
// SIGNING JOBS — iOS OTA IPA SIGNER STATE
// ===========================================================================

/**
 * Create a new iOS IPA signing job with an automatic 24-hour expiration TTL.
 *
 * @param {{
 *   telegramId: number,
 *   certSource: 'byoc' | 'managed_basic' | 'managed_vip',
 *   originalFilename: string,
 *   fileSizeBytes?: number,
 *   customAppName?: string | null,
 *   customBundleId?: string | null,
 *   inputIpaKey: string,
 *   certP12Key?: string | null,
 *   mobileprovisionKey?: string | null,
 *   customIconKey?: string | null,
 *   tweakKeys?: string[] | null,
 *   ttlHours?: number
 * }} params
 * @returns {Promise<object>}
 */
export async function createSigningJob({
  telegramId,
  certSource = 'byoc',
  originalFilename,
  sourceIpaUrl = null,
  fileSizeBytes = 0,
  customAppName = null,
  customBundleId = null,
  inputIpaKey,
  certP12Key = null,
  mobileprovisionKey = null,
  customIconKey = null,
  tweakKeys = null,
  ttlHours = 24,
}) {
  const jobUuid = generateUuid();
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000);

  const [created] = await db
    .insert(signingJobs)
    .values({
      jobUuid,
      telegramId: Number(telegramId),
      certSource,
      status: sourceIpaUrl ? 'queued' : 'uploading',
      originalFilename: String(originalFilename).slice(0, 255),
      sourceIpaUrl: sourceIpaUrl ? String(sourceIpaUrl).slice(0, 1024) : null,
      fileSizeBytes: Number(fileSizeBytes) || 0,
      customAppName: customAppName ? String(customAppName).slice(0, 128) : null,
      customBundleId: customBundleId ? String(customBundleId).slice(0, 128) : null,
      inputIpaKey,
      certP12Key,
      mobileprovisionKey,
      customIconKey,
      tweakKeys: Array.isArray(tweakKeys) ? tweakKeys : null,
      expiresAt,
    })
    .returning();

  return created;
}

/**
 * List expired signing jobs whose R2 objects must be purged by the scheduled task.
 *
 * @param {number} [limit=50]
 * @returns {Promise<Array<object>>}
 */
export async function listExpiredSigningJobs(limit = 50) {
  const now = new Date();
  return db
    .select()
    .from(signingJobs)
    .where(and(lte(signingJobs.expiresAt, now), sql`${signingJobs.status} != 'expired'`))
    .orderBy(asc(signingJobs.expiresAt))
    .limit(limit)
    .all();
}
