/**
 * POST /api/deleteUserCertificate
 * Removes a saved certificate from the caller's Personal Cert Vault and purges its R2 files.
 */

import { db, fetch, EndpointError } from 'sdk';
import { and, eq } from 'sdk/db';
import { userCertificates } from '../schema.js';
import { KV_KEYS, getSetting, signHmacSha256 } from '../lib/config.js';
import { requireTgUser } from '../lib/serializers.js';

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const certId = Number(input?.certId);
  if (!Number.isSafeInteger(certId) || certId <= 0) {
    throw new EndpointError('Invalid certificate ID.', { code: 'INVALID_CERT_ID' });
  }

  const existing = await db
    .select()
    .from(userCertificates)
    .where(and(eq(userCertificates.id, certId), eq(userCertificates.telegramId, Number(tgUser.id))))
    .get();

  if (!existing) {
    throw new EndpointError('Certificate not found.', { code: 'NOT_FOUND' });
  }

  await db.delete(userCertificates).where(eq(userCertificates.id, existing.id)).run();

  const edgeUrl = await getSetting(KV_KEYS.EDGE_WORKER_URL, null);
  const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);
  if (edgeUrl && hmacSecret) {
    const bodyText = JSON.stringify({
      keys: [existing.p12R2Key, existing.mobileprovisionR2Key],
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = await signHmacSha256(hmacSecret, `${timestamp}.${bodyText}`);

    await fetch(`${String(edgeUrl).replace(/\/+$/, '')}/internal/r2/delete-batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-A7-Timestamp': timestamp,
        'X-A7-Signature': signature,
      },
      body: bodyText,
    }).catch(() => {});
  }

  return { deleted: true, certId };
}
