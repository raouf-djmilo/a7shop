/**
 * POST /api/adminManagePromos
 * Strictly server-side verified ADMIN endpoint to manage promo codes, adjust the
 * Invite & Earn referral voucher threshold, and monitor top referrers + anti-abuse telemetry.
 *
 * Actions: `list` | `create` | `toggle` | `delete` | `setThreshold`
 */

import { db, kv, EndpointError } from 'sdk';
import { desc, eq, sql } from 'sdk/db';
import { promoCodes } from '../schema.js';
import { KV_KEYS } from '../lib/config.js';
import { getReferralThreshold } from '../lib/referrals.js';
import { requireAdminUser, toIso } from '../lib/serializers.js';

const VALID_CATEGORIES = new Set(['ios_cert', 'gaming', 'software', 'subscription', 'gift_card']);

function serializePromo(row) {
  return {
    id: Number(row.id),
    code: String(row.code),
    discountType: row.discountType,
    discountValue: Number(row.discountValue),
    maxUses: row.maxUses !== null && row.maxUses !== undefined ? Number(row.maxUses) : null,
    usesCount: Number(row.usesCount || 0),
    minStars: Number(row.minStars || 0),
    applicableCategory: row.applicableCategory ?? null,
    expiresAt: toIso(row.expiresAt),
    isActive: Boolean(row.isActive),
    createdAt: toIso(row.createdAt),
  };
}

async function fetchPromoDashboard() {
  const [promos, referralThreshold, topReferrersRes, summaryRow] = await Promise.all([
    db.select().from(promoCodes).orderBy(desc(promoCodes.id)).all(),
    getReferralThreshold(),
    db.all(sql`
      SELECT
        u.telegram_id AS telegram_id,
        u.username AS username,
        u.first_name AS first_name,
        u.referral_points AS referral_points,
        u.free_cert_vouchers AS free_cert_vouchers,
        COUNT(CASE WHEN r.status = 'qualified' THEN 1 END) AS qualified_count,
        COUNT(CASE WHEN r.status = 'pending' THEN 1 END) AS pending_count,
        COUNT(CASE WHEN r.status = 'rejected_abuse' THEN 1 END) AS rejected_count
      FROM referrals r
      JOIN users u ON u.telegram_id = r.referrer_id
      GROUP BY r.referrer_id
      ORDER BY qualified_count DESC, u.referral_points DESC
      LIMIT 15
    `),
    db.get(sql`
      SELECT
        COUNT(CASE WHEN status = 'qualified' THEN 1 END) AS total_qualified,
        COUNT(CASE WHEN status = 'pending' THEN 1 END) AS total_pending,
        COUNT(CASE WHEN status = 'rejected_abuse' THEN 1 END) AS total_rejected
      FROM referrals
    `),
  ]);

  const topReferrers = (topReferrersRes || []).map((r) => ({
    telegramId: Number(r.telegram_id),
    username: r.username ?? null,
    firstName: String(r.first_name || 'User'),
    referralPoints: Number(r.referral_points || 0),
    freeCertVouchers: Number(r.free_cert_vouchers || 0),
    qualifiedCount: Number(r.qualified_count || 0),
    pendingCount: Number(r.pending_count || 0),
    rejectedCount: Number(r.rejected_count || 0),
  }));

  return {
    promos: promos.map(serializePromo),
    referralThreshold,
    topReferrers,
    referralSummary: {
      totalQualified: Number(summaryRow?.total_qualified || 0),
      totalPending: Number(summaryRow?.total_pending || 0),
      totalRejected: Number(summaryRow?.total_rejected || 0),
    },
  };
}

export default async function (input, ctx) {
  await requireAdminUser(ctx);

  const action = String(input?.action || 'list').trim();

  if (action === 'list') {
    return fetchPromoDashboard();
  }

  if (action === 'setThreshold') {
    const threshold = Math.floor(Number(input?.threshold));
    if (!Number.isFinite(threshold) || threshold < 1 || threshold > 500) {
      throw new EndpointError('Referral threshold must be between 1 and 500.', {
        code: 'INVALID_THRESHOLD',
      });
    }
    await kv.set(KV_KEYS.REFERRAL_THRESHOLD, threshold);
    return fetchPromoDashboard();
  }

  if (action === 'create') {
    const code = String(input?.code || '').trim().toUpperCase();
    const discountType = input?.discountType === 'fixed_stars' ? 'fixed_stars' : 'percent';
    const discountValue = Math.floor(Number(input?.discountValue));
    const maxUsesRaw =
      input?.maxUses === null || input?.maxUses === undefined || input?.maxUses === ''
        ? null
        : Math.floor(Number(input.maxUses));
    const minStars = Math.max(0, Math.floor(Number(input?.minStars || 0)));
    const rawCat = String(input?.applicableCategory || '').trim();
    const applicableCategory = rawCat && VALID_CATEGORIES.has(rawCat) ? rawCat : null;
    const expiresInDays =
      input?.expiresInDays === null || input?.expiresInDays === undefined || input?.expiresInDays === ''
        ? null
        : Math.floor(Number(input.expiresInDays));

    if (!/^[A-Z0-9_-]{2,32}$/.test(code)) {
      throw new EndpointError('Promo code must be 2–32 uppercase letters, digits, _ or -.', {
        code: 'INVALID_CODE',
      });
    }
    if (discountType === 'percent' && (!Number.isFinite(discountValue) || discountValue < 1 || discountValue > 99)) {
      throw new EndpointError('Percentage discount must be between 1% and 99%.', {
        code: 'INVALID_VALUE',
      });
    }
    if (discountType === 'fixed_stars' && (!Number.isFinite(discountValue) || discountValue < 1 || discountValue > 50000)) {
      throw new EndpointError('Fixed Stars discount must be at least 1 Star.', {
        code: 'INVALID_VALUE',
      });
    }
    if (maxUsesRaw !== null && (!Number.isFinite(maxUsesRaw) || maxUsesRaw < 1)) {
      throw new EndpointError('Max uses must be a positive number or blank for unlimited.', {
        code: 'INVALID_MAX_USES',
      });
    }

    const existing = await db
      .select({ id: promoCodes.id })
      .from(promoCodes)
      .where(eq(promoCodes.code, code))
      .get();
    if (existing) {
      throw new EndpointError(`Promo code "${code}" already exists.`, {
        code: 'DUPLICATE_CODE',
      });
    }

    const expiresAt =
      expiresInDays && expiresInDays > 0
        ? new Date(Date.now() + expiresInDays * 86400 * 1000)
        : null;

    await db.insert(promoCodes).values({
      code,
      discountType,
      discountValue,
      maxUses: maxUsesRaw,
      usesCount: 0,
      minStars,
      applicableCategory,
      expiresAt,
      isActive: true,
    });

    return fetchPromoDashboard();
  }

  if (action === 'toggle') {
    const id = Number(input?.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new EndpointError('Invalid promo ID.', { code: 'INVALID_ID' });
    }
    const row = await db.select().from(promoCodes).where(eq(promoCodes.id, id)).get();
    if (!row) {
      throw new EndpointError('Promo code not found.', { code: 'NOT_FOUND' });
    }
    await db
      .update(promoCodes)
      .set({ isActive: !row.isActive })
      .where(eq(promoCodes.id, id))
      .run();
    return fetchPromoDashboard();
  }

  if (action === 'delete') {
    const id = Number(input?.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new EndpointError('Invalid promo ID.', { code: 'INVALID_ID' });
    }
    await db.delete(promoCodes).where(eq(promoCodes.id, id)).run();
    return fetchPromoDashboard();
  }

  throw new EndpointError(`Unsupported action: ${action}`, { code: 'INVALID_ACTION' });
}
