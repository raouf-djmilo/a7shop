/**
 * Telegram Update Handler: `callback_query` (`tgcloud/handlers/callback_query.js`)
 * Handles inline quick-action buttons from bot welcome messages.
 */

import { api } from 'sdk';
import { getUserOrders } from '../lib/db-helpers.js';
import { escapeHtml } from '../lib/payments/fulfillment.js';

export default async function (callbackQuery, _ctx) {
  if (!callbackQuery || !callbackQuery.id) return;

  const data = String(callbackQuery.data || '');
  const chatId = callbackQuery.message?.chat?.id;
  const userId = callbackQuery.from?.id;

  await api.answerCallbackQuery({ callback_query_id: callbackQuery.id });
  if (!chatId || !userId) return;

  if (data === 'quick:orders') {
    const recent = await getUserOrders(userId, 5);
    if (recent.length === 0) {
      await api.sendMessage({
        chat_id: chatId,
        text: 'No orders yet. Open the A7SHOP Mini App to browse available keys and iOS certificates.',
      });
      return;
    }

    const lines = recent.map(
      (o) => `• <b>${escapeHtml(o.orderCode)}</b> — ${escapeHtml(o.productTitle)} (${escapeHtml(o.status)})`
    );
    await api.sendMessage({
      chat_id: chatId,
      parse_mode: 'HTML',
      text: `📦 <b>Your Recent Orders</b>\n\n${lines.join('\n')}`,
    });
    return;
  }

  if (data === 'quick:help') {
    await api.sendMessage({
      chat_id: chatId,
      parse_mode: 'HTML',
      text:
        `📱 <b>How to Capture UDID &amp; Sign IPAs</b>\n\n` +
        `1. Open the <b>A7SHOP Mini App</b> and switch to <b>iOS Signer</b>.\n` +
        `2. Tap <b>Get UDID</b> to install the signed Apple profile via Safari.\n` +
        `3. Drop any <code>.ipa</code> file, customize Name/Bundle ID, and tap <b>Sign &amp; Generate OTA Install</b>.`,
    });
  }
}
