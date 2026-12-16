/**
 * Shared UDID Closed-Loop Sync Helper (`tgcloud/lib/udid-sync.js`)
 * Pure Modern JS + Telegram Serverless `sdk` ONLY.
 */

import { cache, fetch } from 'sdk';
import { KV_KEYS, getSetting, signHmacSha256 } from './config.js';
import { saveUserDeviceUdid } from './db-helpers.js';
import { resolveAppleDeviceModel } from './ios-models.js';
import { qualifyReferralOnUniqueUdid } from './referrals.js';

/**
 * Consume the latest pending verified UDID claim for `telegramId` from Cloudflare Edge Worker
 * (`POST /internal/udid/consume-latest`) and persist it into SQLite `users`.
 *
 * @param {number} telegramId
 * @returns {Promise<{ synced: boolean, userRow: object | null }>}
 */
export async function consumeLatestUdidForUser(telegramId) {
  const edgeUrl = await getSetting(KV_KEYS.EDGE_WORKER_URL, null);
  const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);
  if (!edgeUrl || !hmacSecret) {
    return { synced: false, userRow: null };
  }

  const bodyText = JSON.stringify({ telegramId: Number(telegramId) });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signHmacSha256(hmacSecret, `${timestamp}.${bodyText}`);

  const res = await fetch(
    `${String(edgeUrl).replace(/\/+$/, '')}/internal/udid/consume-latest`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-A7-Timestamp': timestamp,
        'X-A7-Signature': signature,
      },
      body: bodyText,
    }
  );

  if (!res.ok) {
    return { synced: false, userRow: null };
  }

  const data = await res.json();
  if (!data?.found || !data?.claim?.udid) {
    return { synced: false, userRow: null };
  }

  const claim = data.claim;
  if (Number(claim.telegramId) !== Number(telegramId)) {
    return { synced: false, userRow: null };
  }

  const friendlyModel = resolveAppleDeviceModel(claim.deviceModel || claim.product);
  const iosVersion = claim.iosVersion
    ? `iOS ${String(claim.iosVersion).replace(/^iOS\s*/i, '')}`
    : null;

  const updated = await saveUserDeviceUdid({
    telegramId: Number(telegramId),
    udid: claim.udid,
    deviceModel: friendlyModel,
    iosVersion,
  });

  if (updated) {
    await qualifyReferralOnUniqueUdid({
      telegramId: Number(telegramId),
      udid: claim.udid,
    }).catch((err) => {
      console.warn('consumeLatestUdidForUser: referral qualification skipped', {
        err: err?.message,
      });
    });
  }

  return { synced: Boolean(updated), userRow: updated };
}

/**
 * Redeem a specific nonce-keyed UDID claim from Cloudflare Edge Worker
 * (`GET /internal/udid/claim/:nonce`), falling back to `consumeLatestUdidForUser`.
 *
 * @param {number} telegramId
 * @param {string | null | undefined} rawNonce
 * @returns {Promise<{ synced: boolean, userRow: object | null }>}
 */
export async function syncUdidWithOptionalNonce(telegramId, rawNonce) {
  const nonce = typeof rawNonce === 'string' ? rawNonce.trim().replace(/^udid_/, '') : '';

  if (/^[0-9a-f]{16,64}$/i.test(nonce)) {
    const edgeUrl = await getSetting(KV_KEYS.EDGE_WORKER_URL, null);
    const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);

    if (edgeUrl && hmacSecret) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const sig = await signHmacSha256(hmacSecret, `${timestamp}.claim:${nonce}`);
      const res = await fetch(
        `${String(edgeUrl).replace(/\/+$/, '')}/internal/udid/claim/${encodeURIComponent(nonce)}`,
        {
          method: 'GET',
          headers: {
            'X-A7-Timestamp': timestamp,
            'X-A7-Signature': sig,
          },
        }
      );

      if (res.ok) {
        const claim = await res.json();
        if (Number(claim.telegramId) === Number(telegramId) && claim.udid) {
          const friendlyModel = resolveAppleDeviceModel(claim.deviceModel || claim.product);
          const iosVersion = claim.iosVersion
            ? `iOS ${String(claim.iosVersion).replace(/^iOS\s*/i, '')}`
            : null;
          const updated = await saveUserDeviceUdid({
            telegramId: Number(telegramId),
            udid: claim.udid,
            deviceModel: friendlyModel,
            iosVersion,
          });
          if (updated) {
            await qualifyReferralOnUniqueUdid({
              telegramId: Number(telegramId),
              udid: claim.udid,
            }).catch((err) => {
              console.warn('syncUdidWithOptionalNonce: referral qualification skipped', {
                err: err?.message,
              });
            });
          }
          await cache.delete(`udid_nonce:${nonce}`);
          // Also clear udid-latest best-effort so it isn't double-consumed
          await consumeLatestUdidForUser(telegramId).catch(() => {});
          return { synced: Boolean(updated), userRow: updated };
        }
      }
    }
  }

  return consumeLatestUdidForUser(telegramId);
}
