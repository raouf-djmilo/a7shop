/**
 * POST /api/claimFreeProduct
 * Atomically claims a 0-Star free product (or 100%-discounted promo order),
 * locks local inventory if needed, delivers digital assets/IPAs to Telegram chat,
 * and archives the order under Orders.
 */

import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { products } from '../schema.js';
import { KV_KEYS, generateUuid, getSetting } from '../lib/config.js';
import {
  createPendingOrder,
  getAvailableStockCount,
  isAdminUser,
  markOrderDelivered,
  releaseClaimedKey,
  upsertUser,
} from '../lib/db-helpers.js';
import { deliverOrderMessageToChat } from '../lib/payments/fulfillment.js';
import { evaluatePromoCode, recordPromoRedemption } from '../lib/promos.js';
import { requireTgUser, serializeOrder } from '../lib/serializers.js';
import { getSupplierAdapter } from '../lib/suppliers/adapter.js';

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
  if (!Number.isSafeInteger(productId) || productId <= 0) {
    throw new EndpointError('Invalid product ID.', { code: 'INVALID_PRODUCT' });
  }
  const quantity = Math.max(1, Math.min(10, Math.floor(Number(input?.quantity ?? 1))));

  const user = await upsertUser(tgUser);
  if (user.isBanned) {
    throw new EndpointError('Account is restricted.', { code: 'ACCOUNT_RESTRICTED' });
  }

  const product = await db
    .select()
    .from(products)
    .where(eq(products.id, productId))
    .get();

  if (!product || !product.isActive) {
    throw new EndpointError('Product not found or unavailable.', { code: 'PRODUCT_NOT_FOUND' });
  }

  const effectiveQty = product.fulfillmentType === 'local_stock' ? quantity : 1;
  let finalStars = Number(product.priceStars) * effectiveQty;
  let appliedPromoCode = null;
  let discountStars = 0;

  const rawPromoCode = typeof input?.promoCode === 'string' ? input.promoCode.trim() : '';
  if (rawPromoCode) {
    const promoRes = await evaluatePromoCode({
      rawCode: rawPromoCode,
      telegramId,
      product,
      quantity: effectiveQty,
    });
    if (!promoRes.valid) {
      throw new EndpointError(promoRes.error || 'Invalid promo code.', {
        code: 'INVALID_PROMO_CODE',
      });
    }
    appliedPromoCode = promoRes.code;
    discountStars = promoRes.discountStars;
    finalStars = promoRes.finalStars;
  }

  if (finalStars > 0) {
    throw new EndpointError('This product requires Telegram Stars checkout.', {
      code: 'PAYMENT_REQUIRED',
    });
  }

  if (product.fulfillmentType === 'local_stock') {
    const stock = await getAvailableStockCount(product.id);
    if (stock < effectiveQty) {
      throw new EndpointError(
        stock === 0 ? 'Out of stock.' : `Only ${stock} key(s) remaining in stock.`,
        { code: 'OUT_OF_STOCK' }
      );
    }
  }

  const order = await createPendingOrder({
    telegramId,
    product,
    quantity: effectiveQty,
    paymentProvider: 'free_claim',
    currency: 'XTR',
    amount: 0,
    promoCode: appliedPromoCode,
    discountStars,
  });

  const supplier = getSupplierAdapter(product.fulfillmentType);
  const result = await supplier.fulfill({ product, order });
  if (!result.ok) {
    await db
      .update(products)
      .set({ updatedAt: new Date() })
      .where(eq(products.id, product.id))
      .run()
      .catch(() => {});
    throw new EndpointError(
      result.reason === 'OUT_OF_STOCK' ? 'Out of stock.' : 'Could not deliver free item.',
      { code: result.reason || 'FULFILLMENT_FAILED' }
    );
  }

  const meta = product.metadata && typeof product.metadata === 'object' ? product.metadata : {};
  const isInstallOnly =
    (result.sourceType || meta.sourceType) === 'ipa_app' &&
    (result.ipaDeliveryMode || meta.ipaDeliveryMode || 'install_only') === 'install_only';

  const deliveredPayload = {
    keys: result.keys || [],
    instructions: result.instructions || '',
    ...(result.sourceType || meta.sourceType ? { sourceType: result.sourceType || meta.sourceType } : {}),
    ...(result.ipaDeliveryMode || meta.ipaDeliveryMode
      ? { ipaDeliveryMode: result.ipaDeliveryMode || meta.ipaDeliveryMode }
      : {}),
    ...(result.assetUuid || meta.assetUuid ? { assetUuid: result.assetUuid || meta.assetUuid } : {}),
    ...(result.hasPrivateIpa ? { hasPrivateIpa: true } : {}),
    ...(result.documentText || meta.documentText
      ? { documentText: result.documentText || meta.documentText }
      : {}),
    ...(!isInstallOnly && (result.telegramFileId || meta.telegramFileId)
      ? { telegramFileId: result.telegramFileId || meta.telegramFileId }
      : {}),
    ...(result.fileName || meta.fileName ? { fileName: result.fileName || meta.fileName } : {}),
    ...(!isInstallOnly && (result.ipaUrl || meta.ipaUrl)
      ? { ipaUrl: result.ipaUrl || meta.ipaUrl }
      : {}),
    ...(result.bundleId || meta.bundleId ? { bundleId: result.bundleId || meta.bundleId } : {}),
    ...(result.version || meta.version ? { version: result.version || meta.version } : {}),
  };

  const finalized = await markOrderDelivered({
    orderId: order.id,
    providerPaymentId: `free_${order.orderCode}_${generateUuid().slice(0, 6)}`,
    inventoryId: result.primaryInventoryId ?? null,
    deliveredPayload,
    starsSpent: 0,
  });

  if (!finalized) {
    if (result.primaryInventoryId) {
      await releaseClaimedKey(result.primaryInventoryId, order.id);
    }
    throw new EndpointError('Order already processed.', { code: 'ALREADY_DELIVERED' });
  }

  if (appliedPromoCode) {
    await recordPromoRedemption({
      promoCode: appliedPromoCode,
      telegramId,
      orderId: finalized.id,
      discountStars,
    }).catch(() => {});
  }

  await deliverOrderMessageToChat({
    chatId: telegramId,
    order: finalized,
    deliveredPayload,
  }).catch((err) => {
    console.warn('claimFreeProduct: chat delivery failed', { err: err?.message });
  });

  return {
    ok: true,
    order: serializeOrder(finalized),
  };
}
