/**
 * POST /api/checkCertificateOcsp
 * Real Apple OCSP + Provisioning Profile Inspector bridge.
 * Supports:
 * 1. Inspecting a saved Personal Cert Vault entry (`vaultCertId`), decrypting password server-side.
 * 2. Inspecting uploaded `.p12` (base64) + password + optional `.mobileprovision` (base64)
 *    forwarded securely via HMAC to the Rust Signing Engine `/v1/ocsp/check`.
 */

import { db, fetch, EndpointError } from 'sdk';
import { and, eq } from 'sdk/db';
import { userCertificates, users } from '../schema.js';
import { KV_KEYS, getSetting, signHmacSha256 } from '../lib/config.js';
import { decryptVaultSecret } from '../lib/vault-crypto.js';
import { requireTgUser } from '../lib/serializers.js';

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const telegramId = Number(tgUser.id);

  const signingUrl = await getSetting(KV_KEYS.SIGNING_ENGINE_URL, null);
  const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);

  const userRow = await db
    .select({ udid: users.udid })
    .from(users)
    .where(eq(users.telegramId, telegramId))
    .get();

  const payload = {
    telegramId,
    expectedUdid: userRow?.udid ?? null,
    p12Base64: null,
    mobileprovisionBase64: null,
    p12R2Key: null,
    mobileprovisionR2Key: null,
    p12Password: '',
  };

  let vaultCert = null;
  if (input?.vaultCertId) {
    const certId = Number(input.vaultCertId);
    vaultCert = await db
      .select()
      .from(userCertificates)
      .where(and(eq(userCertificates.id, certId), eq(userCertificates.telegramId, telegramId)))
      .get();

    if (!vaultCert) {
      throw new EndpointError('Vault certificate not found.', { code: 'VAULT_CERT_NOT_FOUND' });
    }
    payload.p12R2Key = vaultCert.p12R2Key;
    payload.mobileprovisionR2Key = vaultCert.mobileprovisionR2Key;
    payload.p12Password = await decryptVaultSecret(vaultCert.encryptedP12Password);
  } else {
    const p12Base64 = typeof input?.p12Base64 === 'string' ? input.p12Base64.trim() : '';
    if (!p12Base64) {
      throw new EndpointError('Upload a .p12 certificate or choose one from your Vault.', {
        code: 'P12_REQUIRED',
      });
    }
    if (p12Base64.length > 260_000) {
      throw new EndpointError('.p12 file is too large (max ~180 KB).', { code: 'FILE_TOO_LARGE' });
    }
    payload.p12Base64 = p12Base64;
    payload.p12Password = String(input?.p12Password ?? '');
    if (typeof input?.mobileprovisionBase64 === 'string' && input.mobileprovisionBase64.trim()) {
      payload.mobileprovisionBase64 = input.mobileprovisionBase64.trim();
    }
  }

  if (!signingUrl || !hmacSecret) {
    throw new EndpointError(
      'Live Apple OCSP inspection requires the Rust Signing Engine configured in KV (signingEngineUrl).',
      { code: 'SIGNING_ENGINE_NOT_CONFIGURED' }
    );
  }

  const bodyText = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signHmacSha256(hmacSecret, `${timestamp}.${bodyText}`);

  const res = await fetch(`${String(signingUrl).replace(/\/+$/, '')}/v1/ocsp/check`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-A7-Timestamp': timestamp,
      'X-A7-Signature': signature,
    },
    body: bodyText,
  });

  if (!res.ok) {
    let errText = 'Certificate inspection failed. Check your .p12 password.';
    try {
      const errJson = await res.json();
      if (errJson?.error) errText = String(errJson.error);
    } catch {
      // ignore non-JSON body
    }
    throw new EndpointError(errText, { code: 'OCSP_CHECK_FAILED', status: res.status });
  }

  const result = await res.json();

  // Persist refreshed inspection telemetry on the Vault cert row
  if (vaultCert) {
    await db
      .update(userCertificates)
      .set({
        commonName: result.commonName || vaultCert.commonName,
        teamId: result.teamId || vaultCert.teamId,
        sha1Fingerprint: result.sha1Fingerprint ?? vaultCert.sha1Fingerprint,
        entitlements: Array.isArray(result.entitlements) ? result.entitlements : vaultCert.entitlements,
        provisionedUdidCount: Number(result.provisionedUdidCount ?? vaultCert.provisionedUdidCount),
        udidMatched: Boolean(result.udidMatched),
        ocspStatus: result.status || 'unknown',
        expiresAt: result.expiresAt ? new Date(result.expiresAt) : vaultCert.expiresAt,
        lastCheckedAt: new Date(),
      })
      .where(eq(userCertificates.id, vaultCert.id))
      .run();
  }

  return result;
}
