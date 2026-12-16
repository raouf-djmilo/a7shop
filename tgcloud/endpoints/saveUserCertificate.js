/**
 * POST /api/saveUserCertificate
 * Saves a BYOC certificate entry into the user's encrypted Personal Cert Vault
 * (password encrypted at rest with AES-256-GCM) and returns presigned R2 PUT URLs
 * for `.p12` and `.mobileprovision`.
 */

import { db, fetch, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { userCertificates } from '../schema.js';
import { KV_KEYS, generateUuid, getSetting, signHmacSha256 } from '../lib/config.js';
import { encryptVaultSecret } from '../lib/vault-crypto.js';
import { requireTgUser, serializeVaultCertificate } from '../lib/serializers.js';

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const telegramId = Number(tgUser.id);

  const label = String(input?.label || 'Personal Certificate').trim().slice(0, 64);
  const p12Password = String(input?.p12Password ?? '');
  const commonName = String(input?.commonName || label).trim().slice(0, 128);
  const teamId = String(input?.teamId || 'PENDING').trim().slice(0, 32);

  const edgeUrl = await getSetting(KV_KEYS.EDGE_WORKER_URL, null);
  const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);
  if (!edgeUrl || !hmacSecret) {
    throw new EndpointError(
      'Personal Cert Vault requires the Cloudflare R2 edge worker configured first.',
      { code: 'EDGE_NOT_CONFIGURED' }
    );
  }

  const certUuid = generateUuid();
  const p12R2Key = `jobs/vault/${telegramId}/${certUuid}/cert.p12`;
  const mobileprovisionR2Key = `jobs/vault/${telegramId}/${certUuid}/profile.mobileprovision`;
  const encryptedP12Password = await encryptVaultSecret(p12Password);

  // Clear previous default flag if this one is marked default
  if (input?.isDefault !== false) {
    await db
      .update(userCertificates)
      .set({ isDefault: false })
      .where(eq(userCertificates.telegramId, telegramId))
      .run();
  }

  const [created] = await db
    .insert(userCertificates)
    .values({
      certUuid,
      telegramId,
      label,
      commonName,
      teamId,
      p12R2Key,
      mobileprovisionR2Key,
      encryptedP12Password,
      entitlements: Array.isArray(input?.entitlements) ? input.entitlements : [],
      ocspStatus: 'unknown',
      isDefault: input?.isDefault !== false,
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
    throw new EndpointError('Could not generate Vault upload URLs.', { code: 'PRESIGN_FAILED' });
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
