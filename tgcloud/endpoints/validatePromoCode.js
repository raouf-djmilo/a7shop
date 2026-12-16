/**
 * POST /api/validatePromoCode
 * Validates a promo code against a specific product & quantity for the authenticated
 * Telegram caller and returns exact Stars discount breakdown (respecting 1 XTR minimum).
 */

import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { products } from '../schema.js';
import { evaluatePromoCode } from '../lib/promos.js';
import { requireTgUser } from '../lib/serializers.js';

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const telegramId = Number(tgUser.id);

  const productId = Number(input?.productId);
  const quantity = Math.max(1, Math.min(10, Math.floor(Number(input?.quantity ?? 1))));
  const rawCode = String(input?.code || '').trim();

  if (!Number.isSafeInteger(productId) || productId <= 0) {
    throw new EndpointError('Invalid product ID.', { code: 'INVALID_PRODUCT' });
  }
  if (!rawCode) {
    throw new EndpointError('Please enter a promo code.', { code: 'EMPTY_CODE' });
  }

  const product = await db
    .select()
    .from(products)
    .where(eq(products.id, productId))
    .get();

  if (!product || !product.isActive) {
    throw new EndpointError('Product not found or unavailable.', {
      code: 'PRODUCT_NOT_FOUND',
    });
  }

  const result = await evaluatePromoCode({
    rawCode,
    telegramId,
    product,
    quantity,
  });

  if (!result.valid) {
    throw new EndpointError(result.error || 'Promo code is not valid.', {
      code: 'INVALID_PROMO_CODE',
    });
  }

  return {
    valid: true,
    code: result.code,
    discountType: result.discountType,
    discountValue: result.discountValue,
    subtotalStars: result.subtotalStars,
    discountStars: result.discountStars,
    finalStars: result.finalStars,
  };
}
