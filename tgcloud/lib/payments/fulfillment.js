/**
 * A7SHOP — Atomic Order Fulfillment & Instant Bot Delivery (`tgcloud/lib/payments/fulfillment.js`)
 *
 * Handles post-payment atomic inventory claiming, user cert tier activation,
 * idempotency protection, automatic safety refund if stock vanished, and instant
 * Telegram Bot message delivery.
 */

import { api, db } from 'sdk';
import { eq } from 'sdk/db';
import { certOrders, orders, products, users } from '../../schema.js';
import { KV_KEYS, getSetting } from '../config.js';
import { submitCertOrderWithFailover } from '../certs/provider.js';
import {
  getOrderByInvoicePayload,
  markOrderDelivered,
  releaseClaimedKey,
} from '../db-helpers.js';
import { recordPromoRedemption } from '../promos.js';
import { qualifyReferralOnPurchase } from '../referrals.js';
import { getSupplierAdapter } from '../suppliers/adapter.js';
import { TelegramStarsAdapter } from './adapter.js';

/**
 * Safely escape HTML special characters for Telegram `parse_mode: 'HTML'`.
 * @param {string} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Idempotently fulfill a verified paid order.
 *
 * @param {{
 *   invoicePayload: string,
 *   providerPaymentId: string,
 *   telegramId: number,
 *   chatId: number,
 *   paymentProvider: 'telegram_stars' | 'paypal',
 *   totalAmount: number
 * }} params
 */
export async function fulfillPaidOrder({
  invoicePayload,
  providerPaymentId,
  telegramId,
  chatId,
  paymentProvider,
  totalAmount,
}) {
  const order = await getOrderByInvoicePayload(invoicePayload);
  if (!order) {
    console.error('fulfillPaidOrder: unknown invoicePayload', { invoicePayload });
    return { status: 'not_found' };
  }

  // Idempotency guard: never double-claim or double-deliver
  if (order.status === 'delivered' || order.providerPaymentId === providerPaymentId) {
    console.info('fulfillPaidOrder: already delivered (idempotent skip)', {
      orderCode: order.orderCode,
    });
    return { status: 'already_delivered', order };
  }

  const product = await db
    .select()
    .from(products)
    .where(eq(products.id, order.productId))
    .get();

  if (!product) {
    console.error('fulfillPaidOrder: product missing', { productId: order.productId });
    return { status: 'product_missing' };
  }

  // 1. Claim digital key(s) atomically via SupplierAdapter
  const supplier = getSupplierAdapter(product.fulfillmentType);
  const result = await supplier.fulfill({ product, order });

  if (!result.ok) {
    console.warn('fulfillPaidOrder: fulfillment failed, initiating safety refund', {
      orderCode: order.orderCode,
      reason: result.reason,
    });

    await db
      .update(orders)
      .set({
        status: 'refunded',
        providerPaymentId: String(providerPaymentId),
        notes: `Auto-refunded: ${result.reason}`,
      })
      .where(eq(orders.id, order.id))
      .run();

    if (paymentProvider === 'telegram_stars') {
      try {
        const stars = new TelegramStarsAdapter();
        await stars.refundPayment({
          telegramId,
          telegramPaymentChargeId: providerPaymentId,
        });
      } catch (refundErr) {
        console.error('Auto-refund Stars failed — requires manual review', refundErr);
      }
    }

    await api.sendMessage({
      chat_id: chatId,
      parse_mode: 'HTML',
      text:
        `⚠️ <b>Order ${escapeHtml(order.orderCode)} Refunded</b>\n\n` +
        `The last key for <b>${escapeHtml(product.title)}</b> was claimed milliseconds before your payment completed.\n` +
        `Your Stars have been automatically refunded.`,
    });

    return { status: 'refunded', reason: result.reason };
  }

  const deliveredPayload = {
    keys: result.keys || [],
    instructions: result.instructions || '',
    ...(result.supplierOrderId ? { supplierOrderId: result.supplierOrderId } : {}),
  };

  // 2. Finalize order atomically (guarded by `status = 'pending'`)
  const finalized = await markOrderDelivered({
    orderId: order.id,
    providerPaymentId,
    inventoryId: result.primaryInventoryId ?? null,
    deliveredPayload,
    starsSpent: paymentProvider === 'telegram_stars' ? totalAmount : 0,
  });

  if (!finalized) {
    // Another concurrent execution won finalization: rollback newly claimed key if local
    if (result.primaryInventoryId) {
      await releaseClaimedKey(result.primaryInventoryId, order.id);
    }
    return { status: 'already_delivered' };
  }

  // 2b. Record promo code redemption & qualify pending Invite & Earn referral
  if (finalized.promoCode) {
    await recordPromoRedemption({
      promoCode: finalized.promoCode,
      telegramId,
      orderId: finalized.id,
      discountStars: finalized.discountStars || 0,
    }).catch((err) => {
      console.warn('fulfillPaidOrder: recordPromoRedemption failed', { err: err?.message });
    });
  }

  await qualifyReferralOnPurchase({ telegramId }).catch((err) => {
    console.warn('fulfillPaidOrder: qualifyReferralOnPurchase skipped', { err: err?.message });
  });

  // 3. If this was an iOS Developer Certificate tier, create `cert_orders` & submit via Multi-Vendor Router
  if (product.category === 'ios_cert') {
    const isVip = product.slug.includes('vip') || Boolean(product.metadata?.revokeProtection);
    const warrantyDays = Number(product.metadata?.warrantyDays || (isVip ? 365 : 180));
    const expiresAt = new Date(Date.now() + warrantyDays * 86400 * 1000);

    const buyer = await db
      .select({ udid: users.udid, deviceModel: users.deviceModel })
      .from(users)
      .where(eq(users.telegramId, telegramId))
      .get();

    if (buyer?.udid) {
      const [createdCertOrder] = await db
        .insert(certOrders)
        .values({
          orderId: finalized.id,
          orderCode: finalized.orderCode,
          telegramId,
          udid: buyer.udid,
          deviceModel: buyer.deviceModel,
          tier: isVip ? 'vip' : 'basic',
          status: 'submitting',
          warrantyExpiresAt: expiresAt,
        })
        .returning();

      const submitRes = await submitCertOrderWithFailover(createdCertOrder);
      await db
        .update(users)
        .set({
          activeCertTier: isVip ? 'vip' : 'basic',
          certStatus: submitRes.status === 'issued' ? 'active' : 'pending_72h',
          certExpiresAt: expiresAt,
          updatedAt: new Date(),
        })
        .where(eq(users.telegramId, telegramId))
        .run();
    } else {
      await db
        .update(users)
        .set({
          activeCertTier: isVip ? 'vip' : 'basic',
          certStatus: 'pending_72h',
          certExpiresAt: expiresAt,
          updatedAt: new Date(),
        })
        .where(eq(users.telegramId, telegramId))
        .run();
    }
  }

  // 4. Instant delivery message to the user's Telegram chat
  const keyBlocks = deliveredPayload.keys
    .map((k) => `<pre>${escapeHtml(k)}</pre>`)
    .join('\n');

  const miniAppUrl = await getSetting(KV_KEYS.MINI_APP_URL, null);
  const replyMarkup = miniAppUrl
    ? {
        inline_keyboard: [
          [
            {
              text: '📦 Open My Orders in A7SHOP',
              web_app: { url: String(miniAppUrl) },
            },
          ],
        ],
      }
    : undefined;

  await api.sendMessage({
    chat_id: chatId,
    parse_mode: 'HTML',
    text:
      `✅ <b>Order Confirmed — ${escapeHtml(finalized.orderCode)}</b>\n` +
      `🛍 <b>${escapeHtml(finalized.productTitle)}</b>\n\n` +
      `🔑 <b>Your Delivery:</b>\n${keyBlocks}\n\n` +
      (deliveredPayload.instructions
        ? `ℹ️ <i>${escapeHtml(deliveredPayload.instructions)}</i>\n\n`
        : '') +
      `Archived safely inside <b>A7SHOP → Orders</b>.`,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });

  return { status: 'delivered', order: finalized };
}
