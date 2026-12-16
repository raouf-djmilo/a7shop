/**
 * POST /api/adminAssignCertificate
 * Strictly server-side verified ADMIN endpoint to assign a `.p12` + `.mobileprovision`
 * certificate directly to any Telegram user's Personal Vault & active cert tier
 * (ideal for live Cloud Run testing or manual BaridiMob / local orders).
 */

import { db, fetch, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { userCertificates, users } from '../schema.js';
import { KV_KEYS, generateUuid, getSetting, signHmacSha256 } from '../lib/config.js';
import { encryptVaultSecret } from '../lib/vault-crypto.js';
import { requireAdminUser, serializeVaultCertificate } from '../lib/serializers.js';

export default async function (input, ctx) {
  await requireAdminUser(ctx);

  const targetTelegramId = Number(input?.targetTelegramId);
  if (!Number.isSafeInteger(targetTelegramId) || targetTelegramId <= 0) {
    throw new EndpointError('Enter a valid target Telegram ID.', { code: 'INVALID_USER_ID' });
  }

  const label = String(input?.label || 'A7SHOP 1-Year Developer Cert').trim().slice(0, 64);
  const p12Password = String(input?.p12Password ?? '');
  const tier = input?.tier === 'basic' ? 'basic' : 'vip';
  const warrantyDays = Math.max(1, Math.min(730, Number(input?.warrantyDays || 365)));

  const edgeUrl = await getSetting(KV_KEYS.EDGE_WORKER_URL, null);
  const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);
  if (!edgeUrl || !hmacSecret) {
    throw new EndpointError('Edge R2 storage service is not configured.', {
      code: 'EDGE_NOT_CONFIGURED',
    });
  }

  // Ensure target user record exists (create placeholder if they haven't launched yet)
  const existingUser = await db
    .select()
    .from(users)
    .where(eq(users.telegramId, targetTelegramId))
    .get();

  const expiresAt = new Date(Date.now() + warrantyDays * 86400 * 1000);
  const now = new Date();

  if (existingUser) {
    await db
      .update(users)
      .set({
        activeCertTier: tier,
        certStatus: 'active',
        certExpiresAt: expiresAt,
        updatedAt: now,
      })
      .where(eq(users.telegramId, targetTelegramId))
      .run();
  } else {
    await db
      .insert(users)
      .values({
        telegramId: targetTelegramId,
        firstName: `User ${targetTelegramId}`,
        role: 'customer',
        activeCertTier: tier,
        certStatus: 'active',
        certExpiresAt: expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  const certUuid = generateUuid();
  const p12R2Key = `jobs/vault/${targetTelegramId}/${certUuid}/cert.p12`;
  const mobileprovisionR2Key = `jobs/vault/${targetTelegramId}/${certUuid}/profile.mobileprovision`;
  const encryptedP12Password = await encryptVaultSecret(p12Password);

  await db
    .update(userCertificates)
    .set({ isDefault: false })
    .where(eq(userCertificates.telegramId, targetTelegramId))
    .run();

  const [created] = await db
    .insert(userCertificates)
    .values({
      certUuid,
      telegramId: targetTelegramId,
      label,
      commonName: label,
      teamId: tier === 'vip' ? 'A7-VIP' : 'A7-BASIC',
      p12R2Key,
      mobileprovisionR2Key,
      encryptedP12Password,
      entitlements: ['Push Notifications', 'App Groups'],
      provisionedUdidCount: 1,
      udidMatched: true,
      ocspStatus: 'valid',
      expiresAt,
      lastCheckedAt: now,
      isDefault: true,
    })
    .returning();

  const bodyText = JSON.stringify({
    jobUuid: certUuid,
    keys: {
      p12: p12R2Key,
      mobileprovision: mobileprovisionR2Key,
    },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signHmacSha256(hmacSecret, `${timestamp}.${bodyText}`);

  const res = await fetch(`${String(edgeUrl).replace(/\/+$/, '')}/internal/r2/presign-upload`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-A7-Timestamp': timestamp,
      'X-A7-Signature': signature,
    },
    body: bodyText,
  });

  if (!res.ok) {
    throw new EndpointError('Could not generate R2 upload URLs for certificate.', {
      code: 'PRESIGN_FAILED',
    });
  }

  const signed = await res.json();

  return {
    certificate: serializeVaultCertificate(created),
    uploadUrls: {
      p12UploadUrl: String(signed.urls.p12),
      mobileprovisionUploadUrl: String(signed.urls.mobileprovision),
    },
  };
}
