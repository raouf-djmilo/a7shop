/**
 * A7 Pass — Interactive Telegram Chat Menus (`tgcloud/lib/chat-menus.js`)
 * Shared helpers for `/install`, `/sign`, `/generate`, `/orders`, and callback actions.
 */

import { api, db } from 'sdk';
import { desc, eq } from 'sdk/db';
import { products, signingJobs, users } from '../schema.js';
import { KV_KEYS, getSetting } from './config.js';
import { getUserOrders } from './db-helpers.js';
import { escapeHtml } from './payments/fulfillment.js';

function cleanBaseUrl(url) {
  return url ? String(url).replace(/\/+$/, '') : '';
}

function webAppButton(text, miniAppUrl, startParam = '') {
  const base = cleanBaseUrl(miniAppUrl);
  if (!base) return null;
  const target = startParam ? `${base}?startapp=${encodeURIComponent(startParam)}` : base;
  return { text, web_app: { url: target } };
}

/**
 * `/install` & `quick:install` — Install free apps & browse 0-Star/IPA products in chat.
 */
export async function sendInstallMenu(chatId) {
  const [miniAppUrl, freeApps] = await Promise.all([
    getSetting(KV_KEYS.MINI_APP_URL, null),
    db
      .select({ id: products.id, title: products.title, priceStars: products.priceStars })
      .from(products)
      .where(eq(products.isActive, true))
      .orderBy(desc(products.id))
      .limit(5)
      .all(),
  ]);

  const freeList = freeApps
    .filter((p) => Number(p.priceStars) === 0)
    .slice(0, 4)
    .map((p) => `• <b>${escapeHtml(p.title)}</b> — FREE (0⭐️)`)
    .join('\n');

  const keyboard = [];
  const freeBtn = webAppButton('📲 Open Free (No PC) Installer', miniAppUrl, 'tab_signer_free');
  const storeBtn = webAppButton('🛍 Open Store & IPA Apps', miniAppUrl, 'tab_store');
  if (freeBtn) keyboard.push([freeBtn]);
  if (storeBtn) keyboard.push([storeBtn]);
  keyboard.push([
    { text: '🔏 Sign IPA', callback_data: 'quick:sign' },
    { text: '⚡ Generate OTA', callback_data: 'quick:generate' },
  ]);

  await api.sendMessage({
    chat_id: chatId,
    parse_mode: 'HTML',
    text:
      `📲 <b>Install iOS Apps (No PC)</b>\n\n` +
      `• <b>Included Stores:</b> Feather, SideStore, AltStore, LiveContainer, StikDebug + Custom <code>.ipa</code> Upload.\n` +
      (freeList ? `\n<b>Free Store Releases:</b>\n${freeList}\n` : '') +
      `\nTap below to pick an app or upload your <code>.ipa</code> directly inside <b>A7 Pass</b>.`,
    reply_markup: { inline_keyboard: keyboard },
  });
}

/**
 * `/sign` & `quick:sign` — Cloud OTA iOS signing & UDID status directly in chat.
 */
export async function sendSignMenu(chatId, telegramId) {
  const [miniAppUrl, edgeUrl, userRow] = await Promise.all([
    getSetting(KV_KEYS.MINI_APP_URL, null),
    getSetting(KV_KEYS.EDGE_WORKER_URL, null),
    db
      .select({
        udid: users.udid,
        deviceModel: users.deviceModel,
        certStatus: users.certStatus,
        activeCertTier: users.activeCertTier,
      })
      .from(users)
      .where(eq(users.telegramId, Number(telegramId)))
      .get(),
  ]);

  const udidText = userRow?.udid
    ? `✅ <b>Device Linked:</b> ${escapeHtml(userRow.deviceModel || 'iPhone')} (<code>${escapeHtml(userRow.udid.slice(0, 12))}...</code>)`
    : `⚠️ <b>UDID Not Linked:</b> Tap <i>Verify UDID</i> below once to link your iPhone.`;
  const certText =
    userRow?.certStatus === 'active'
      ? `🛡 <b>Cert Status:</b> Active (${escapeHtml(String(userRow.activeCertTier || '1-Year').toUpperCase())})`
      : `🔑 <b>Cert Status:</b> Bring your own <code>.p12</code> (Personal Vault) or use Free (No PC).`;

  const keyboard = [];
  const signBtn = webAppButton('🔏 Open Cloud iOS Signer', miniAppUrl, 'tab_signer_cloud');
  if (signBtn) keyboard.push([signBtn]);
  if (!userRow?.udid && edgeUrl) {
    const cleanEdge = cleanBaseUrl(edgeUrl);
    keyboard.push([
      {
        text: '📱 Verify iPhone UDID (Safari)',
        url: `${cleanEdge}/udid/profile?tgId=${encodeURIComponent(String(telegramId))}`,
      },
    ]);
  }
  keyboard.push([
    { text: '📲 Install Free Apps', callback_data: 'quick:install' },
    { text: '⚡ My OTA Builds', callback_data: 'quick:generate' },
  ]);

  await api.sendMessage({
    chat_id: chatId,
    parse_mode: 'HTML',
    text:
      `🔏 <b>A7 Pass iOS Cloud Signer</b>\n\n` +
      `${udidText}\n` +
      `${certText}\n\n` +
      `Upload any <code>.ipa</code>, customize Name / Bundle ID, and generate a direct OTA install link.`,
    reply_markup: { inline_keyboard: keyboard },
  });
}

/**
 * `/generate` & `quick:generate` — View ready OTA links & generate signing / install actions.
 */
export async function sendGenerateMenu(chatId, telegramId) {
  const [miniAppUrl, jobs] = await Promise.all([
    getSetting(KV_KEYS.MINI_APP_URL, null),
    db
      .select()
      .from(signingJobs)
      .where(eq(signingJobs.telegramId, Number(telegramId)))
      .orderBy(desc(signingJobs.createdAt))
      .limit(4)
      .all(),
  ]);

  const lines = jobs.map((j) => {
    const label = escapeHtml(j.customAppName || j.originalFilename || 'App');
    const st = escapeHtml(String(j.status).toUpperCase());
    return `• <b>${label}</b> — <code>${st}</code>`;
  });

  const keyboard = [];
  for (const job of jobs) {
    if (job.status === 'ready' && job.otaInstallUrl && String(job.otaInstallUrl).startsWith('https://')) {
      const label = job.customAppName || job.originalFilename || 'Signed App';
      keyboard.push([{ text: `⬇️ Install OTA: ${label.slice(0, 26)}`, url: String(job.otaInstallUrl) }]);
    }
  }
  const genBtn = webAppButton('⚡ Generate New OTA Build', miniAppUrl, 'tab_signer_cloud');
  if (genBtn) keyboard.push([genBtn]);
  keyboard.push([
    { text: '📲 Install Free', callback_data: 'quick:install' },
    { text: '📦 Orders & Files', callback_data: 'quick:orders' },
  ]);

  await api.sendMessage({
    chat_id: chatId,
    parse_mode: 'HTML',
    text:
      `⚡ <b>Generate &amp; Manage OTA Builds</b>\n\n` +
      (lines.length > 0
        ? `<b>Recent Builds:</b>\n${lines.join('\n')}\n\nReady builds can be installed directly below.`
        : `No signed builds yet. Open <b>A7 Pass</b> to sign an <code>.ipa</code> or generate a link.`),
    reply_markup: { inline_keyboard: keyboard },
  });
}

/**
 * `/orders` & `quick:orders` — Recent delivered orders with 1-tap resend button in chat.
 */
export async function sendOrdersMenu(chatId, telegramId) {
  const [miniAppUrl, recent] = await Promise.all([
    getSetting(KV_KEYS.MINI_APP_URL, null),
    getUserOrders(telegramId, 5),
  ]);

  if (recent.length === 0) {
    const storeBtn = webAppButton('🛍 Browse Store', miniAppUrl, 'tab_store');
    await api.sendMessage({
      chat_id: chatId,
      text: 'You have no orders yet. Open A7 Pass to explore free & paid products.',
      ...(storeBtn ? { reply_markup: { inline_keyboard: [[storeBtn]] } } : {}),
    });
    return;
  }

  const lines = recent.map(
    (o) =>
      `• <b>${escapeHtml(o.orderCode)}</b> — ${escapeHtml(o.productTitle)} (${o.amount === 0 ? 'FREE' : `${o.amount} ${o.currency}`})`
  );

  const keyboard = recent
    .filter((o) => o.status === 'delivered')
    .slice(0, 3)
    .map((o) => [
      {
        text: `📥 Re-send ${o.orderCode}`,
        callback_data: `quick:resend:${o.id}`,
      },
    ]);

  const ordersBtn = webAppButton('📦 Open Orders in Mini App', miniAppUrl, 'tab_orders');
  if (ordersBtn) keyboard.push([ordersBtn]);

  await api.sendMessage({
    chat_id: chatId,
    parse_mode: 'HTML',
    text: `📦 <b>Your Recent Orders</b>\n\n${lines.join('\n')}`,
    reply_markup: { inline_keyboard: keyboard },
  });
}
