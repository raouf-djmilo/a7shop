/**
 * POST /api/resendOrderAsset
 * Allows the buyer to re-deliver an archived order's Telegram file / document / keys
 * straight into their Telegram chat with the bot.
 */

import { db, EndpointError } from 'sdk';
import { and, eq } from 'sdk/db';
import { orders } from '../schema.js';
import { deliverOrderMessageToChat } from '../lib/payments/fulfillment.js';
import { requireTgUser } from '../lib/serializers.js';

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const telegramId = Number(tgUser.id);
  const orderId = Number(input?.orderId);

  if (!Number.isSafeInteger(orderId) || orderId <= 0) {
    throw new EndpointError('Invalid order ID.', { code: 'INVALID_ORDER' });
  }

  const order = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.telegramId, telegramId)))
    .get();

  if (!order) {
    throw new EndpointError('Order not found.', { code: 'ORDER_NOT_FOUND' });
  }
  if (order.status !== 'delivered') {
    throw new EndpointError('Order has not been delivered yet.', { code: 'NOT_DELIVERED' });
  }

  await deliverOrderMessageToChat({
    chatId: telegramId,
    order,
    deliveredPayload: order.deliveredPayload || {},
  });

  return { ok: true, orderId: Number(order.id) };
}
