/**
 * A7SHOP — Promo Code Validation & Atomic Redemption (`tgcloud/lib/promos.js`)
 * Pure Modern JS + `sdk/db`.
 */

import { db } from 'sdk';
import { and, eq, sql } from 'sdk/db';
import { promoCodes, promoRedemptions } from '../schema.js';

/**
 * Validate a promo code against product, quantity, expiry, max uses, and per-user uniqueness.
 * Respects Telegram Stars minimum of 1 XTR for paid invoices.
 *
 * @param {{ rawCode: string, telegramId: number, product: object, quantity?: number }} params
 */
export async function evaluatePromoCode({ rawCode, telegramId, product, quantity = 1 }) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code || !/^[A-Z0-9_-]{2,32}$/.test(code)) {
    return { valid: false, error: 'Invalid promo code format.' };
  }

  const promo = await db
    .select()
    .from(promoCodes)
    .where(eq(promoCodes.code, code))
    .get();

  if (!promo || !promo.isActive) {
    return { valid: false, error: 'Promo code not found or inactive.' };
  }

  if (promo.expiresAt && new Date(promo.expiresAt).getTime() <= Date.now()) {
    return { valid: false, error: 'This promo code has expired.' };
  }

  if (promo.maxUses !== null && promo.maxUses !== undefined && promo.usesCount >= promo.maxUses) {
    return { valid: false, error: 'This promo code has reached its redemption limit.' };
  }

  if (promo.applicableCategory && promo.applicableCategory !== product.category) {
    return {
      valid: false,
      error: `This code only applies to ${promo.applicableCategory.replace('_', ' ')} products.`,
    };
  }

  const subtotalStars = Number(product.priceStars) * Math.max(1, Number(quantity));
  if (promo.minStars > 0 && subtotalStars < promo.minStars) {
    return {
      valid: false,
      error: `Minimum order of ${promo.minStars} Stars required for this code.`,
    };
  }

  const alreadyUsed = await db
    .select({ id: promoRedemptions.id })
    .from(promoRedemptions)
    .where(
      and(
        eq(promoRedemptions.promoCode, code),
        eq(promoRedemptions.telegramId, Number(telegramId))
      )
    )
    .get();

  if (alreadyUsed) {
    return { valid: false, error: 'You have already redeemed this promo code.' };
  }

  let discountStars = 0;
  if (promo.discountType === 'percent') {
    const pct = Math.min(99, Math.max(1, Number(promo.discountValue)));
    discountStars = Math.floor((subtotalStars * pct) / 100);
  } else {
    discountStars = Math.max(1, Number(promo.discountValue));
  }

  // Telegram Stars (`XTR`) invoices require at least 1 Star
  const maxAllowedDiscount = Math.max(0, subtotalStars - 1);
  discountStars = Math.min(discountStars, maxAllowedDiscount);
  const finalStars = Math.max(1, subtotalStars - discountStars);

  return {
    valid: true,
    code,
    discountType: promo.discountType,
    discountValue: Number(promo.discountValue),
    subtotalStars,
    discountStars,
    finalStars,
  };
}

/**
 * Record promo redemption & atomically increment `uses_count` after payment succeeds.
 *
 * @param {{ promoCode: string, telegramId: number, orderId: number, discountStars: number }} params
 */
export async function recordPromoRedemption({ promoCode, telegramId, orderId, discountStars }) {
  const code = String(promoCode || '').trim().toUpperCase();
  if (!code) return;

  const ins = await db
    .insert(promoRedemptions)
    .values({
      promoCode: code,
      telegramId: Number(telegramId),
      orderId: Number(orderId),
      discountAppliedStars: Math.max(0, Number(discountStars || 0)),
    })
    .onConflictDoNothing()
    .run();

  if (ins.rowsAffected > 0) {
    await db.run(sql`
      UPDATE promo_codes
      SET uses_count = uses_count + 1
      WHERE code = ${code}
    `);
  }
}
