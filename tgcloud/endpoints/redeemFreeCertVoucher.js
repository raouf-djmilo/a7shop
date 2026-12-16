/**
 * POST /api/redeemFreeCertVoucher
 * Atomically redeems 1 earned Invite & Earn Free Certificate Voucher (`users.free_cert_vouchers`)
 * for an active `ios_cert` product, creates a delivered order record, and immediately submits
 * the certificate order to the Multi-Vendor Wholesale Provisioning Router.
 */

import { api, db, EndpointError } from 'sdk';
import { eq, sql } from 'sdk/db';
import { certOrders, orders, products, users } from '../schema.js';
import { KV_KEYS, generateOrderCode, generateUuid, getSetting } from '../lib/config.js';
import { submitCertOrderWithFailover } from '../lib/certs/provider.js';
import { isAdminUser, upsertUser } from '../lib/db-helpers.js';
import { escapeHtml } from '../lib/payments/fulfillment.js';
import { requireTgUser, serializeOrder } from '../lib/serializers.js';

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

  const user = await upsertUser(tgUser);
  if (user.isBanned) {
    throw new EndpointError('Account is restricted from redeeming vouchers.', {
      code: 'ACCOUNT_RESTRICTED',
    });
  }

  if (!user.udid) {
    throw new EndpointError(
      'Please verify your iPhone UDID first before redeeming your free certificate voucher.',
      { code: 'UDID_REQUIRED' }
    );
  }

  const product = await db
    .select()
    .from(products)
    .where(eq(products.id, productId))
    .get();

  if (!product || !product.isActive) {
    throw new EndpointError('Certificate product not found or unavailable.', {
      code: 'PRODUCT_NOT_FOUND',
    });
  }

  if (product.category !== 'ios_cert') {
    throw new EndpointError('Free Certificate Vouchers can only be redeemed on iOS Certificate tiers.', {
      code: 'CATEGORY_NOT_ELIGIBLE',
    });
  }

  const nowSec = Math.floor(Date.now() / 1000);

  // Atomic voucher claim: prevents double-spending even under concurrent taps
  const claimRes = await db.run(sql`
    UPDATE users
    SET
      free_cert_vouchers = free_cert_vouchers - 1,
      updated_at = ${nowSec}
    WHERE telegram_id = ${telegramId}
      AND free_cert_vouchers >= 1
    RETURNING free_cert_vouchers
  `);

  if (!claimRes.rows?.[0]) {
    throw new EndpointError('You do not have an available Free Certificate Voucher.', {
      code: 'NO_VOUCHER',
    });
  }

  const remainingVouchers = Number(claimRes.rows[0].free_cert_vouchers ?? 0);
  const now = new Date();
  const orderCode = generateOrderCode();
  const invoicePayload = `voucher:${orderCode}:${generateUuid()}`;
  const isVip = product.slug.includes('vip') || Boolean(product.metadata?.revokeProtection);
  const warrantyDays = Number(product.metadata?.warrantyDays || (isVip ? 365 : 180));
  const expiresAt = new Date(Date.now() + warrantyDays * 86400 * 1000);

  let createdOrder = null;
  try {
    const deliveredPayload = {
      keys: [`VOUCHER-REDEEMED (${user.udid})`],
      instructions:
        'Redeemed with your Invite & Earn Free Certificate Voucher. Your iPhone UDID has been queued for provisioning.',
    };

    const [insertedOrder] = await db
      .insert(orders)
      .values({
        orderCode,
        telegramId,
        productId: product.id,
        productTitle: product.title,
        quantity: 1,
        paymentProvider: 'telegram_stars',
        currency: 'XTR',
        // Keep amount > 0 per SQLite CHECK constraint; discountStars === amount indicates 100% free voucher
        amount: Number(product.priceStars),
        promoCode: 'FREE_CERT_VOUCHER',
        discountStars: Number(product.priceStars),
        status: 'delivered',
        invoicePayload,
        providerPaymentId: `voucher_${orderCode}`,
        deliveredPayload,
        notes: 'Redeemed via Invite & Earn Free Certificate Voucher (0 Stars charged)',
        createdAt: now,
        paidAt: now,
        deliveredAt: now,
      })
      .returning();

    createdOrder = insertedOrder;

    const [createdCertOrder] = await db
      .insert(certOrders)
      .values({
        orderId: createdOrder.id,
        orderCode: createdOrder.orderCode,
        telegramId,
        udid: user.udid,
        deviceModel: user.deviceModel,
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
  } catch (err) {
    // Rollback voucher atomically if order creation failed before persisting
    if (!createdOrder) {
      await db.run(sql`
        UPDATE users
        SET free_cert_vouchers = free_cert_vouchers + 1
        WHERE telegram_id = ${telegramId}
      `);
    }
    throw new EndpointError(err?.message || 'Voucher redemption failed. Please try again.', {
      code: 'VOUCHER_REDEMPTION_FAILED',
    });
  }

  const miniAppUrl = await getSetting(KV_KEYS.MINI_APP_URL, null);
  await api
    .sendMessage({
      chat_id: telegramId,
      parse_mode: 'HTML',
      text:
        `🎁 <b>Free Certificate Voucher Redeemed — ${escapeHtml(createdOrder.orderCode)}</b>\n` +
        `🛍 <b>${escapeHtml(product.title)}</b> (0 ⭐️ Charged)\n` +
        `📱 <b>UDID:</b> <code>${escapeHtml(user.udid)}</code>\n\n` +
        `Your certificate request is now in the provisioning queue. You will be notified the moment it is active in your Personal Vault.`,
      ...(miniAppUrl
        ? {
            reply_markup: {
              inline_keyboard: [[{ text: '📦 Open A7SHOP', web_app: { url: String(miniAppUrl) } }]],
            },
          }
        : {}),
    })
    .catch(() => {});

  return {
    ok: true,
    order: serializeOrder(createdOrder),
    remainingVouchers,
  };
}
