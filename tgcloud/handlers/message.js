/**
 * Telegram Update Handler: `message` (`tgcloud/handlers/message.js`)
 *
 * Handles:
 * 1. `message.successful_payment` -> Atomic key/asset claim & instant delivery via `fulfillPaidOrder`.
 * 2. Admin uploaded Documents / `.ipa` / Files -> Stored natively on Telegram servers (0 R2 usage)
 *    and indexed in KV for 1-tap selection inside Admin Product Creator.
 * 3. Slash Commands: `/start`, `/install`, `/sign`, `/generate` (`/gen`), `/orders`, `/help`.
 */

import { api, kv } from 'sdk';
import {
  sendGenerateMenu,
  sendInstallMenu,
  sendOrdersMenu,
  sendSignMenu,
} from '../lib/chat-menus.js';
import { KV_KEYS, getSetting, randomHex } from '../lib/config.js';
import { isAdminUser, upsertUser, userExists } from '../lib/db-helpers.js';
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

  // 2. Admin sends any File / Document / `.ipa` directly to bot -> host natively in Telegram Vault
  if (message.document && message.chat.type === 'private') {
    const admin = await isAdminUser(tgUser.id);
    if (admin) {
      const doc = message.document;
      const entry = {
        id: `TGFILE-${randomHex(3).toUpperCase()}`,
        fileId: String(doc.file_id),
        fileName: String(doc.file_name || 'attachment'),
        fileSize: Number(doc.file_size || 0),
        mimeType: String(doc.mime_type || 'application/octet-stream'),
        savedAt: Date.now(),
      };
      const kvKey = `admin_files:${Number(tgUser.id)}`;
      const existing = (await kv.get(kvKey)) || [];
      const next = [entry, ...(Array.isArray(existing) ? existing.filter((x) => x.fileId !== entry.fileId) : [])].slice(0, 15);
      await kv.set(kvKey, next);

      const miniAppUrl = await getSetting(KV_KEYS.MINI_APP_URL, null);
      const mb = entry.fileSize ? `${(entry.fileSize / (1024 * 1024)).toFixed(2)} MB` : 'Telegram File';
      await api.sendMessage({
        chat_id: chatId,
        parse_mode: 'HTML',
        text:
          `✅ <b>Saved to Telegram Product Vault</b>\n\n` +
          `📄 <b>File:</b> <code>${escapeHtml(entry.fileName)}</code> (${mb})\n` +
          `🆔 <b>Ref:</b> <code>${escapeHtml(entry.id)}</code>\n\n` +
          `Open <b>Admin → Products</b> to attach this file to any product (0 Cloudflare storage used).`,
        ...(miniAppUrl
          ? {
              reply_markup: {
                inline_keyboard: [
                  [
                    {
                      text: '🛡 Open Admin → Products',
                      web_app: { url: `${String(miniAppUrl).replace(/\/+$/, '')}?startapp=tab_admin` },
                    },
                  ],
                ],
              },
            }
          : {}),
      });
      return;
    }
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
          text: '✨ Open A7 Pass',
          web_app: { url: String(miniAppUrl) },
        },
      ]);
    }
    keyboard.push([
      { text: '📲 Install', callback_data: 'quick:install' },
      { text: '🔏 Sign', callback_data: 'quick:sign' },
    ]);
    keyboard.push([
      { text: '⚡ Generate', callback_data: 'quick:generate' },
      { text: '📦 Orders', callback_data: 'quick:orders' },
    ]);

    const greeting = escapeHtml(user.firstName || 'there');
    const udidLine = user.udid
      ? `📱 <b>UDID:</b> <code>${escapeHtml(user.udid.slice(0, 12))}...</code> (${escapeHtml(user.certStatus.toUpperCase())})`
      : '📱 <b>UDID:</b> Not linked yet — use /sign or open <b>iOS Signer</b>.';

    await api.sendMessage({
      chat_id: chatId,
      parse_mode: 'HTML',
      text:
        `👋 <b>Welcome to A7 Pass, ${greeting}!</b>\n\n` +
        `📲 <b>Install Apps:</b> Free (No PC) &amp; instant IPA / Digital Vault.\n` +
        `🔏 <b>Cloud Signer:</b> Sign &amp; generate direct OTA links.\n` +
        `${udidLine}\n\n` +
        `Use /install, /sign, /generate or tap below:`,
      reply_markup: { inline_keyboard: keyboard },
    });
    return;
  }

  if (cmd === '/install') {
    await upsertUser(tgUser);
    await sendInstallMenu(chatId);
    return;
  }

  if (cmd === '/sign') {
    await upsertUser(tgUser);
    await sendSignMenu(chatId, tgUser.id);
    return;
  }

  if (cmd === '/generate' || cmd === '/gen') {
    await upsertUser(tgUser);
    await sendGenerateMenu(chatId, tgUser.id);
    return;
  }

  if (cmd === '/orders') {
    await upsertUser(tgUser);
    await sendOrdersMenu(chatId, tgUser.id);
    return;
  }

  if (cmd === '/help') {
    await api.sendMessage({
      chat_id: chatId,
      parse_mode: 'HTML',
      text:
        `🛠 <b>A7 Pass Commands</b>\n\n` +
        `• <b>/start</b> — Open A7 Pass home menu\n` +
        `• <b>/install</b> — Install Free (No PC) &amp; store apps\n` +
        `• <b>/sign</b> — Check UDID, certificates &amp; Cloud OTA signer\n` +
        `• <b>/generate</b> — View ready OTA links &amp; generate builds\n` +
        `• <b>/orders</b> — View orders &amp; re-send files/keys in chat`,
    });
  }
}
