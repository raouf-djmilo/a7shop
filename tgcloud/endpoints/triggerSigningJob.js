/**
 * POST /api/triggerSigningJob
 * Invokes the Rust Signing Engine (`POST /v1/sign`) with HMAC-SHA256 authentication
 * once `.ipa` upload finishes (or immediately for Direct URL / Repo Cloud Sign),
 * passing mandatory `expectedUdid`, decrypted Vault password, and customization flags.
 */

import { db, fetch, EndpointError } from 'sdk';
import { and, eq } from 'sdk/db';
import { signingJobs, userCertificates, users } from '../schema.js';
import { KV_KEYS, getSetting, signHmacSha256 } from '../lib/config.js';
import { decryptVaultSecret } from '../lib/vault-crypto.js';
import { requireTgUser, serializeSigningJob } from '../lib/serializers.js';

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const telegramId = Number(tgUser.id);
  const jobUuid = String(input?.jobUuid || '').trim();

  if (!jobUuid) {
    throw new EndpointError('Missing jobUuid.', { code: 'INVALID_JOB' });
  }

  const job = await db
    .select()
    .from(signingJobs)
    .where(and(eq(signingJobs.jobUuid, jobUuid), eq(signingJobs.telegramId, telegramId)))
    .get();

  if (!job) {
    throw new EndpointError('Signing job not found.', { code: 'JOB_NOT_FOUND' });
  }

  const signingUrl = await getSetting(KV_KEYS.SIGNING_ENGINE_URL, null);
  const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);
  if (!signingUrl || !hmacSecret) {
    throw new EndpointError(
      'Signing engine is not configured yet. Deploy signing-engine/ and set signingEngineUrl in KV.',
      { code: 'SIGNING_ENGINE_NOT_CONFIGURED' }
    );
  }

  const userRow = await db
    .select({ udid: users.udid })
    .from(users)
    .where(eq(users.telegramId, telegramId))
    .get();

  let p12Password = typeof input?.p12Password === 'string' ? input.p12Password : '';
  let purgeCertAfterSign = job.certSource === 'byoc';

  if (job.certSource === 'vault' && job.certP12Key) {
    const vaultRow = await db
      .select()
      .from(userCertificates)
      .where(
        and(
          eq(userCertificates.telegramId, telegramId),
          eq(userCertificates.p12R2Key, job.certP12Key)
        )
      )
      .get();

    if (vaultRow) {
      p12Password = await decryptVaultSecret(vaultRow.encryptedP12Password);
      purgeCertAfterSign = false;
    }
  }

  if (!job.certP12Key || !job.mobileprovisionKey) {
    throw new EndpointError(
      'Signing certificate files are missing for this job. Save a Vault cert or use BYOC.',
      { code: 'MISSING_CERT_FILES' }
    );
  }

  const [signingRow] = await db
    .update(signingJobs)
    .set({ status: 'signing', errorMessage: null })
    .where(eq(signingJobs.id, job.id))
    .returning();

  const enginePayload = {
    jobUuid: job.jobUuid,
    ...(job.sourceIpaUrl
      ? { sourceIpaUrl: job.sourceIpaUrl }
      : { inputIpaKey: job.inputIpaKey }),
    certP12Key: job.certP12Key,
    mobileprovisionKey: job.mobileprovisionKey,
    p12Password,
    expectedUdid: userRow?.udid ?? null,
    customAppName: job.customAppName,
    customBundleId: job.customBundleId,
    tweakKeys: Array.isArray(job.tweakKeys) ? job.tweakKeys : [],
    purgeCertAfterSign,
  };

  const bodyText = JSON.stringify(enginePayload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signHmacSha256(hmacSecret, `${timestamp}.${bodyText}`);

  const res = await fetch(`${String(signingUrl).replace(/\/+$/, '')}/v1/sign`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-A7-Timestamp': timestamp,
      'X-A7-Signature': signature,
    },
    body: bodyText,
  });

  if (!res.ok) {
    let errMsg = `Signing failed (HTTP ${res.status})`;
    try {
      const errJson = await res.json();
      if (errJson?.error) errMsg = String(errJson.error);
    } catch {
      // keep default message
    }

    await db
      .update(signingJobs)
      .set({ status: 'failed', errorMessage: errMsg, completedAt: new Date() })
      .where(eq(signingJobs.id, job.id))
      .run();

    throw new EndpointError(errMsg, { code: 'SIGNING_FAILED', status: res.status });
  }

  const signed = await res.json();

  // Async 202 Accepted mode (Render Free 0.1 vCPU protection): engine writes final status to R2
  if (res.status === 202 || signed?.accepted === true || signed?.status === 'signing') {
    return {
      job: serializeSigningJob(signingRow),
      async: true,
    };
  }

  const [updated] = await db
    .update(signingJobs)
    .set({
      status: 'ready',
      signedIpaKey: String(signed.signedIpaKey || ''),
      manifestKey: String(signed.manifestKey || ''),
      otaInstallUrl: String(signed.otaInstallUrl || ''),
      errorMessage: null,
      completedAt: new Date(),
    })
    .where(eq(signingJobs.id, job.id))
    .returning();

  return {
    job: serializeSigningJob(updated),
    async: false,
  };
}
