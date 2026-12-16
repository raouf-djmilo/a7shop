/**
 * POST /api/getUdidProfileUrl
 * Generates a short-lived HMAC-signed nonce tied strictly to `telegram_id` (10 min TTL)
 * pointing to the Cloudflare Edge Worker's `.mobileconfig` generator for external iOS Safari.
 */

import { cache, EndpointError } from 'sdk';
import { KV_KEYS, getSetting, randomHex, signHmacSha256 } from '../lib/config.js';
import { requireTgUser } from '../lib/serializers.js';

const EXPIRES_IN_SEC = 600; // 10 minutes

export default async function (_input, ctx) {
  const tgUser = requireTgUser(ctx);

  const edgeUrl = await getSetting(KV_KEYS.EDGE_WORKER_URL, null);
  const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);

  if (!edgeUrl || !hmacSecret) {
    throw new EndpointError(
      'Device verification edge service is not configured yet. Set edgeWorkerUrl & hmacSecret in KV.',
      { code: 'EDGE_NOT_CONFIGURED' }
    );
  }

  const uid = String(tgUser.id);
  const nonce = randomHex(12);
  const exp = String(Math.floor(Date.now() / 1000) + EXPIRES_IN_SEC);

  // Bind nonce to caller in short-lived cache for replay protection
  await cache.set(`udid_nonce:${nonce}`, { telegramId: Number(tgUser.id) }, { ttl: EXPIRES_IN_SEC });

  const sig = await signHmacSha256(hmacSecret, `udid:${uid}:${nonce}:${exp}`);
  const base = String(edgeUrl).replace(/\/+$/, '');
  const profileUrl =
    `${base}/udid/profile` +
    `?uid=${encodeURIComponent(uid)}` +
    `&nonce=${encodeURIComponent(nonce)}` +
    `&exp=${encodeURIComponent(exp)}` +
    `&sig=${encodeURIComponent(sig)}`;

  return {
    profileUrl,
    nonce,
    expiresInSec: EXPIRES_IN_SEC,
  };
}
