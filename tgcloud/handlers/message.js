/**
 * Telegram Update Handler: `message` (`tgcloud/handlers/message.js`)
 *
 * Handles:
 * 1. `message.successful_payment` -> Atomic key claim & instant delivery via `fulfillPaidOrder`.
 * 2. `/start` -> Upserts user and presents the A7SHOP Liquid Glass Mini App launcher.
 * 3. `/orders` & `/help` -> Quick chat shortcuts.
 */

import { api } from 'sdk';
import { KV_KEYS, getSetting } from '../lib/config.js';
import { getUserOrders, upsertUser, userExists } from '../lib/db-helpers.js';
import { escapeHtml, fulfillPaidOrder } from '../lib/payments/fulfillment.js';
import { parseReferrerParam, recordPendingReferral } from '../lib/referrals.js';

export default async function (message, _ctx) {
  if (!message || !message.chat || !message.from) return;

  const chatId = message.chat.id;
  const tgUser = message.from;

  // 1. Telegram Stars (`XTR`) successful_payment arrives inside `update.message`
  if (message.successful_payment) {
    const sp = message.successful_payment;
    await fulfillPaidOrder({
      invoicePayload: String(sp.invoice_payload || ''),
      providerPaymentId: String(sp.telegram_payment_charge_id || ''),
      telegramId: Number(tgUser.id),
      chatId,
      paymentProvider: 'telegram_stars',
      totalAmount: Number(sp.total_amount || 0),
    });
    return;
  }

  const text = String(message.text || '').trim();
  if (!text.startsWith('/')) return;

  const parts = text.split(/\s+/);
  const rawCmd = parts[0];
  const cmdArg = parts[1] || '';
  const cmd = rawCmd.toLowerCase().split('@')[0];

  if (cmd === '/start') {
    const referrerId = parseReferrerParam(cmdArg);
    const existedBefore = referrerId ? await userExists(tgUser.id) : true;
    const user = await upsertUser(tgUser);

    if (referrerId && !existedBefore) {
      await recordPendingReferral({
        referrerId,
        referredId: Number(tgUser.id),
        isNewUser: true,
      }).catch((err) => {
        console.warn('message /start: recordPendingReferral skipped', { err: err?.message });
      });
    }

    const miniAppUrl = await getSetting(KV_KEYS.MINI_APP_URL, null);

    const keyboard = [];
    if (miniAppUrl) {
      keyboard.push([
        {
          text: '✨ Open A7SHOP — iOS Signer & Store',
          web_app: { url: String(miniAppUrl) },
        },
      ]);
    }
    keyboard.push([
      { text: '📦 My Orders', callback_data: 'quick:orders' },
      { text: '📱 UDID & Help', callback_data: 'quick:help' },
    ]);

    const greeting = escapeHtml(user.firstName || 'there');
    const udidLine = user.udid
      ? `📱 <b>UDID:</b> <code>${escapeHtml(user.udid.slice(0, 12))}...</code> (${escapeHtml(user.certStatus.toUpperCase())})`
      : '📱 <b>UDID:</b> Not linked yet — tap <i>iOS Signer</i> inside the app.';

    await api.sendMessage({
      chat_id: chatId,
      parse_mode: 'HTML',
      text:
        `👋 <b>Welcome to A7SHOP, ${greeting}!</b>\n\n` +
        `⚡️ <b>iOS Cloud IPA Signer:</b> Sign &amp; install any <code>.ipa</code> Over-The-Air with custom Name, Bundle ID, and tweak injection.\n` +
        `🔑 <b>Instant Digital Vault:</b> Developer certificates, software licenses &amp; gaming keys delivered atomically via Telegram Stars.\n\n` +
        `${udidLine}`,
      reply_markup: { inline_keyboard: keyboard },
    });
    return;
  }

  if (cmd === '/orders') {
    await upsertUser(tgUser);
    const recent = await getUserOrders(tgUser.id, 5);
    if (recent.length === 0) {
      await api.sendMessage({
        chat_id: chatId,
        text: 'You have no orders yet. Open A7SHOP to explore certificates & instant digital keys.',
      });
      return;
    }

    const lines = recent.map(
      (o) =>
        `• <b>${escapeHtml(o.orderCode)}</b> — ${escapeHtml(o.productTitle)} (${o.amount} ${o.currency}) [${escapeHtml(o.status)}]`
    );
    await api.sendMessage({
      chat_id: chatId,
      parse_mode: 'HTML',
      text: `📦 <b>Recent Orders</b>\n\n${lines.join('\n')}\n\nOpen the Mini App → <b>Orders</b> tab to copy your keys anytime.`,
    });
    return;
  }

  if (cmd === '/help') {
    await api.sendMessage({
      chat_id: chatId,
      parse_mode: 'HTML',
      text:
        `🛠 <b>A7SHOP Help</b>\n\n` +
        `• <b>/start</b> — Launch the A7SHOP Mini App\n` +
        `• <b>/orders</b> — View your 5 most recent orders\n` +
        `• <b>Payments:</b> Powered natively by Telegram Stars (XTR) with instant atomic key delivery.\n` +
        `• <b>iOS Signing:</b> Signed IPAs stay live for 24 hours before automatic R2 cleanup.`,
    });
  }
}
