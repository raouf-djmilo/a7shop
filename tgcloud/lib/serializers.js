/**
 * A7SHOP — JSON Response Serializers & Auth Guards (`tgcloud/lib/serializers.js`)
 * Ensures every `tgcloud/endpoints/*.js` response matches `client/src/types/domain.ts` strictly.
 */

import { EndpointError } from 'sdk';
import { isAdminUser } from './db-helpers.js';

/**
 * Convert Date / timestamp / string safely to ISO string or null.
 * @param {Date | number | string | null | undefined} val
 * @returns {string | null}
 */
export function toIso(val) {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'number') {
    const ms = val > 1e12 ? val : val * 1000;
    return new Date(ms).toISOString();
  }
  return String(val);
}

/**
 * Require verified Telegram user from `ctx.initData.user`.
 * @param {object} ctx
 */
export function requireTgUser(ctx) {
  const tgUser = ctx?.initData?.user;
  if (!tgUser || !Number.isSafeInteger(Number(tgUser.id))) {
    throw new EndpointError('Telegram authentication required.', {
      code: 'UNAUTHORIZED',
    });
  }
  return tgUser;
}

/**
 * Strictly enforce server-side Admin authorization against KV whitelist + DB role.
 * @param {object} ctx
 */
export async function requireAdminUser(ctx) {
  const tgUser = requireTgUser(ctx);
  const allowed = await isAdminUser(tgUser.id);
  if (!allowed) {
    throw new EndpointError('Admin privileges required.', {
      code: 'FORBIDDEN',
    });
  }
  return tgUser;
}

/**
 * @param {object} row
 * @param {boolean} isAdmin
 */
export function serializeUser(row, isAdmin) {
  return {
    telegramId: Number(row.telegramId),
    username: row.username ?? null,
    firstName: String(row.firstName || 'User'),
    lastName: row.lastName ?? null,
    role: isAdmin ? 'admin' : 'customer',
    isAdmin: Boolean(isAdmin),
    udid: row.udid ?? null,
    deviceModel: row.deviceModel ?? null,
    iosVersion: row.iosVersion ?? null,
    activeCertTier: row.activeCertTier ?? null,
    certStatus: row.certStatus || 'none',
    certExpiresAt: toIso(row.certExpiresAt),
    totalSpentStars: Number(row.totalSpentStars || 0),
    referredBy: row.referredBy ? Number(row.referredBy) : null,
    referralPoints: Number(row.referralPoints || 0),
    freeCertVouchers: Number(row.freeCertVouchers || 0),
  };
}

/** @param {object} p */
export function serializeProduct(p) {
  return {
    id: Number(p.id),
    slug: String(p.slug),
    title: String(p.title),
    subtitle: p.subtitle ?? null,
    description: String(p.description),
    category: p.category,
    badge: p.badge ?? null,
    iconUrl: p.iconUrl ?? null,
    priceStars: Number(p.priceStars),
    priceUsdCents: Number(p.priceUsdCents || 0),
    fulfillmentType: p.fulfillmentType,
    metadata: p.metadata ?? null,
    availableStock: Number(p.availableStock ?? 0),
    inStock: Boolean(p.inStock),
    isActive: Boolean(p.isActive),
  };
}

/** @param {object} o */
export function serializeOrder(o) {
  return {
    id: Number(o.id),
    orderCode: String(o.orderCode),
    productId: Number(o.productId),
    productTitle: String(o.productTitle),
    quantity: Number(o.quantity || 1),
    paymentProvider: o.paymentProvider,
    currency: o.currency,
    amount: Number(o.amount),
    promoCode: o.promoCode ?? null,
    discountStars: Number(o.discountStars || 0),
    status: o.status,
    deliveredPayload: o.deliveredPayload ?? null,
    createdAt: toIso(o.createdAt) || new Date().toISOString(),
    deliveredAt: toIso(o.deliveredAt),
  };
}

/** @param {object} j */
export function serializeSigningJob(j) {
  return {
    id: Number(j.id),
    jobUuid: String(j.jobUuid),
    certSource: j.certSource,
    status: j.status,
    originalFilename: String(j.originalFilename),
    sourceIpaUrl: j.sourceIpaUrl ?? null,
    fileSizeBytes: Number(j.fileSizeBytes || 0),
    customAppName: j.customAppName ?? null,
    customBundleId: j.customBundleId ?? null,
    otaInstallUrl: j.otaInstallUrl ?? null,
    errorMessage: j.errorMessage ?? null,
    expiresAt: toIso(j.expiresAt) || new Date().toISOString(),
    createdAt: toIso(j.createdAt) || new Date().toISOString(),
    completedAt: toIso(j.completedAt),
  };
}

/** @param {object} c */
export function serializeVaultCertificate(c) {
  return {
    id: Number(c.id),
    certUuid: String(c.certUuid),
    label: String(c.label),
    commonName: String(c.commonName),
    teamId: String(c.teamId),
    sha1Fingerprint: c.sha1Fingerprint ?? null,
    entitlements: Array.isArray(c.entitlements) ? c.entitlements : [],
    provisionedUdidCount: Number(c.provisionedUdidCount || 0),
    udidMatched: Boolean(c.udidMatched),
    ocspStatus: c.ocspStatus || 'unknown',
    expiresAt: toIso(c.expiresAt),
    lastCheckedAt: toIso(c.lastCheckedAt),
    isDefault: Boolean(c.isDefault),
    createdAt: toIso(c.createdAt) || new Date().toISOString(),
  };
}
