/**
 * Telegram Update Handler: `callback_query` (`tgcloud/handlers/callback_query.js`)
 * Handles inline quick-action buttons from bot chat commands (`/start`, `/install`, `/sign`, `/generate`, `/orders`).
 */

import { api, db } from 'sdk';
import { and, eq } from 'sdk/db';
import { orders } from '../schema.js';
import {
  sendGenerateMenu,
  sendInstallMenu,
  sendOrdersMenu,
  sendSignMenu,
} from '../lib/chat-menus.js';
import { deliverOrderMessageToChat } from '../lib/payments/fulfillment.js';

export default async function (callbackQuery, _ctx) {
  if (!callbackQuery || !callbackQuery.id) return;

  const data = String(callbackQuery.data || '');
  const chatId = callbackQuery.message?.chat?.id;
  const userId = callbackQuery.from?.id;

  await api.answerCallbackQuery({ callback_query_id: callbackQuery.id });
  if (!chatId || !userId) return;

  if (data === 'quick:install') {
    await sendInstallMenu(chatId);
    return;
  }

  if (data === 'quick:sign') {
    await sendSignMenu(chatId, userId);
    return;
  }

  if (data === 'quick:generate') {
    await sendGenerateMenu(chatId, userId);
    return;
  }

  if (data === 'quick:orders') {
    await sendOrdersMenu(chatId, userId);
    return;
  }

  if (data.startsWith('quick:resend:')) {
    const orderId = Number(data.slice('quick:resend:'.length));
    if (!Number.isSafeInteger(orderId) || orderId <= 0) return;
    const order = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.telegramId, Number(userId))))
      .get();
    if (!order || order.status !== 'delivered') {
      await api.sendMessage({ chat_id: chatId, text: 'Order not found or not delivered yet.' });
      return;
    }
    await deliverOrderMessageToChat({
      chatId,
      order,
      deliveredPayload: order.deliveredPayload || {},
    });
    return;
  }

  if (data === 'quick:help') {
    await api.sendMessage({
      chat_id: chatId,
      parse_mode: 'HTML',
      text:
        `🛠 <b>A7 Pass Help</b>\n\n` +
        `• Use <b>/install</b> for Free (No PC) &amp; Store apps\n` +
        `• Use <b>/sign</b> for UDID &amp; Cloud OTA signing\n` +
        `• Use <b>/generate</b> for ready OTA install links`,
    });
  }
}
