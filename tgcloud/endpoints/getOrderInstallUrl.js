/**
 * POST /api/getOrderInstallUrl
 * Verifies buyer ownership of a delivered order and mints a short-lived HMAC-signed
 * URL on Edge Worker for either IPA installation or File download.
 * Enforces `ipaDeliveryMode === 'install_only'` by rejecting raw `download` requests.
 */

import { db, EndpointError } from 'sdk';
import { and, eq } from 'sdk/db';
import { orders } from '../schema.js';
import { KV_KEYS, getSetting, signHmacSha256 } from '../lib/config.js';
import { requireTgUser } from '../lib/serializers.js';

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const telegramId = Number(tgUser.id);
  const orderId = Number(input?.orderId);
  const action = String(input?.action || 'install').toLowerCase(); // 'install' | 'download'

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
    throw new EndpointError('Order is not delivered yet.', { code: 'NOT_DELIVERED' });
  }

  const payload = order.deliveredPayload && typeof order.deliveredPayload === 'object'
    ? order.deliveredPayload
    : {};

  const deliveryMode = String(payload.ipaDeliveryMode || 'install_and_file');
  if (action === 'download' && deliveryMode === 'install_only') {
    throw new EndpointError(
      'Install-Only product: direct .ipa file download is restricted by the seller.',
      { code: 'DOWNLOAD_DISABLED' }
    );
  }

  if (payload.assetUuid) {
    const [edgeUrl, hmacSecret] = await Promise.all([
      getSetting(KV_KEYS.EDGE_WORKER_URL, null),
      getSetting(KV_KEYS.HMAC_SECRET, null),
    ]);
    if (!edgeUrl || !hmacSecret) {
      throw new EndpointError('Edge delivery service is not configured.', {
        code: 'EDGE_NOT_CONFIGURED',
      });
    }

    const cleanEdge = String(edgeUrl).replace(/\/+$/, '');
    const assetUuid = String(payload.assetUuid);
    const exp = Math.floor(Date.now() / 1000) + 1200; // 20-minute tokenized session link
    const sig = await signHmacSha256(hmacSecret, `prodasset:${assetUuid}:${exp}`);

    if (payload.sourceType === 'ipa_app') {
      return {
        url: `${cleanEdge}/products/protected/${encodeURIComponent(assetUuid)}/app.ipa?exp=${exp}&sig=${encodeURIComponent(sig)}`,
        fileName: payload.fileName || `${order.productTitle}.ipa`,
        deliveryMode,
      };
    }

    const fileName = String(payload.fileName || 'attachment.bin')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 80);

    return {
      url: `${cleanEdge}/products/file/${encodeURIComponent(assetUuid)}/${encodeURIComponent(fileName)}?exp=${exp}&sig=${encodeURIComponent(sig)}&dl=1`,
      fileName,
      deliveryMode,
    };
  }

  if (typeof payload.ipaUrl === 'string' && payload.ipaUrl.startsWith('https://')) {
    return {
      url: payload.ipaUrl,
      fileName: payload.fileName || `${order.productTitle}.ipa`,
      deliveryMode,
    };
  }

  throw new EndpointError('No downloadable or installable asset found for this order.', {
    code: 'NO_ASSET',
  });
}
