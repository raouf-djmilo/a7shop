/**
 * POST /api/createStarsInvoice
 * Validates stock, creates a pending order in SQLite, and generates a native
 * Telegram Stars (`XTR`) invoice link via `TelegramStarsAdapter`.
 */

import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { products } from '../schema.js';
import { KV_KEYS, getSetting } from '../lib/config.js';
import {
  createPendingOrder,
  getAvailableStockCount,
  isAdminUser,
  upsertUser,
} from '../lib/db-helpers.js';
import { getPaymentAdapter } from '../lib/payments/adapter.js';
import { evaluatePromoCode } from '../lib/promos.js';
import { requireTgUser } from '../lib/serializers.js';

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const telegramId = Number(tgUser.id);

  const maintenanceMode = await getSetting(KV_KEYS.MAINTENANCE_MODE, false);
  if (maintenanceMode && !(await isAdminUser(telegramId))) {
    throw new EndpointError('Store is temporarily in maintenance mode.', {
      code: 'MAINTENANCE_MODE',
    });
  }

  const productId = Number(input?.productId);
  const quantity = Math.max(1, Math.min(10, Math.floor(Number(input?.quantity ?? 1))));

  if (!Number.isSafeInteger(productId) || productId <= 0) {
    throw new EndpointError('Invalid product ID.', { code: 'INVALID_PRODUCT' });
  }

  const user = await upsertUser(tgUser);
  if (user.isBanned) {
    throw new EndpointError('Account is restricted from purchasing.', {
      code: 'ACCOUNT_RESTRICTED',
    });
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

  if (product.fulfillmentType === 'local_stock') {
    const stock = await getAvailableStockCount(product.id);
    if (stock < quantity) {
      throw new EndpointError(
        stock === 0 ? 'Out of stock.' : `Only ${stock} key(s) remaining in stock.`,
        { code: 'OUT_OF_STOCK', availableStock: stock }
      );
    }
  }

  const subtotalStars = Number(product.priceStars) * quantity;
  let totalStars = subtotalStars;
  let appliedPromoCode = null;
  let discountStars = 0;

  const rawPromoCode = typeof input?.promoCode === 'string' ? input.promoCode.trim() : '';
  if (rawPromoCode) {
    const promoResult = await evaluatePromoCode({
      rawCode: rawPromoCode,
      telegramId,
      product,
      quantity,
    });
    if (!promoResult.valid) {
      throw new EndpointError(promoResult.error || 'Invalid promo code.', {
        code: 'INVALID_PROMO_CODE',
      });
    }
    appliedPromoCode = promoResult.code;
    discountStars = promoResult.discountStars;
    totalStars = Math.max(0, Number(promoResult.finalStars || 0));
  }

  if (totalStars <= 0) {
    throw new EndpointError('This product is free — tap Get Free instead.', {
      code: 'USE_FREE_CLAIM',
    });
  }

  const order = await createPendingOrder({
    telegramId,
    product,
    quantity,
    paymentProvider: 'telegram_stars',
    currency: 'XTR',
    amount: totalStars,
    promoCode: appliedPromoCode,
    discountStars,
  });

  const adapter = getPaymentAdapter('telegram_stars');
  const checkout = await adapter.createCheckout({
    order,
    product,
    telegramId,
  });

  return {
    orderId: Number(order.id),
    orderCode: order.orderCode,
    invoiceUrl: checkout.invoiceUrl,
    amountStars: totalStars,
    promoCode: appliedPromoCode,
    discountStars,
  };
}
