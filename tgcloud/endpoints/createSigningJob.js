/**
 * POST /api/createSigningJob
 * Supports BOTH:
 * - File Upload mode (returns HMAC-authenticated S3v4 presigned R2 PUT URLs)
 * - Direct `.ipa` URL mode (Zero-Upload Cloud Sign: server streams `.ipa` directly)
 * And 4 certificate modes: `managed_vip`, `managed_basic`, `vault` (Personal Cert Vault), `byoc`.
 */

import { db, fetch, EndpointError } from 'sdk';
import { and, eq } from 'sdk/db';
import { userCertificates, users } from '../schema.js';
import { KV_KEYS, getSetting, parseSafeHttpsUrl, signHmacSha256 } from '../lib/config.js';
import { createSigningJob, upsertUser } from '../lib/db-helpers.js';
import { requireTgUser, serializeSigningJob } from '../lib/serializers.js';

const MAX_IPA_BYTES = 2 * 1024 * 1024 * 1024;
const VALID_CERT_SOURCES = new Set(['byoc', 'vault', 'managed_basic', 'managed_vip']);

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const user = await upsertUser(tgUser);

  if (user.isBanned) {
    throw new EndpointError('Account is restricted.', { code: 'ACCOUNT_RESTRICTED' });
  }

  const rawSourceUrl =
    typeof input?.sourceIpaUrl === 'string' && input.sourceIpaUrl.trim()
      ? input.sourceIpaUrl.trim()
      : null;

  let sourceIpaUrl = null;
  if (rawSourceUrl) {
    const parsedUrl = parseSafeHttpsUrl(rawSourceUrl);
    if (!parsedUrl.ok) {
      throw new EndpointError(parsedUrl.reason, { code: 'INVALID_IPA_URL' });
    }
    sourceIpaUrl = parsedUrl.url;
  }

  const filename = String(
    input?.filename || (sourceIpaUrl ? sourceIpaUrl.split('/').pop()?.split('?')[0] : '') || 'App.ipa'
  ).trim();
  const fileSizeBytes = sourceIpaUrl ? 0 : Number(input?.fileSizeBytes || 0);
  const certSource = String(input?.certSource || 'byoc');

  if (!sourceIpaUrl && !filename.toLowerCase().endsWith('.ipa')) {
    throw new EndpointError('Filename must end with .ipa', { code: 'INVALID_IPA' });
  }
  if (!sourceIpaUrl && (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > MAX_IPA_BYTES)) {
    throw new EndpointError('IPA file size must be between 1 byte and 2 GB.', {
      code: 'INVALID_FILE_SIZE',
    });
  }
  if (!VALID_CERT_SOURCES.has(certSource)) {
    throw new EndpointError('Invalid certificate source.', { code: 'INVALID_CERT_SOURCE' });
  }

  let vaultCert = null;
  if (certSource === 'vault') {
    const vaultCertId = Number(input?.vaultCertId);
    if (!Number.isSafeInteger(vaultCertId) || vaultCertId <= 0) {
      throw new EndpointError('Select a certificate from your Personal Vault.', {
        code: 'VAULT_CERT_REQUIRED',
      });
    }
    vaultCert = await db
      .select()
      .from(userCertificates)
      .where(
        and(eq(userCertificates.id, vaultCertId), eq(userCertificates.telegramId, Number(tgUser.id)))
      )
      .get();
    if (!vaultCert) {
      throw new EndpointError('Saved Vault certificate not found.', { code: 'VAULT_CERT_NOT_FOUND' });
    }
  } else if (certSource === 'managed_basic' || certSource === 'managed_vip') {
    const freshUser = await db
      .select({ certStatus: users.certStatus })
      .from(users)
      .where(eq(users.telegramId, Number(tgUser.id)))
      .get();

    if (!freshUser || freshUser.certStatus !== 'active') {
      throw new EndpointError(
        'No active A7SHOP certificate found. Purchase a certificate or use Vault/BYOC.',
        { code: 'NO_ACTIVE_CERT' }
      );
    }
  }

  const edgeUrl = await getSetting(KV_KEYS.EDGE_WORKER_URL, null);
  const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);
  if (!edgeUrl || !hmacSecret) {
    throw new EndpointError(
      'Cloud signing edge service is not configured yet.',
      { code: 'EDGE_NOT_CONFIGURED' }
    );
  }

  const customAppName =
    typeof input?.customAppName === 'string' && input.customAppName.trim()
      ? input.customAppName.trim().slice(0, 64)
      : null;
  const customBundleId =
    typeof input?.customBundleId === 'string' && input.customBundleId.trim()
      ? input.customBundleId.trim().slice(0, 128)
      : null;
  const tweakFilenames = Array.isArray(input?.tweakFilenames)
    ? input.tweakFilenames.map((t) => String(t).slice(0, 128)).slice(0, 10)
    : [];
  const hasCustomIcon = Boolean(input?.hasCustomIcon);

  const prefix = `jobs/${tgUser.id}/${Date.now()}`;
  const inputIpaKey = sourceIpaUrl ? `${prefix}/remote.ipa` : `${prefix}/input.ipa`;
  const certP12Key =
    certSource === 'vault'
      ? vaultCert.p12R2Key
      : certSource === 'byoc'
        ? `${prefix}/cert.p12`
        : null;
  const mobileprovisionKey =
    certSource === 'vault'
      ? vaultCert.mobileprovisionR2Key
      : certSource === 'byoc'
        ? `${prefix}/profile.mobileprovision`
        : null;
  const customIconKey = hasCustomIcon ? `${prefix}/icon.png` : null;
  const tweakKeys = tweakFilenames.map(
    (name, idx) => `${prefix}/tweak_${idx}_${name.replace(/[^a-zA-Z0-9._-]/g, '_')}`
  );

  const job = await createSigningJob({
    telegramId: tgUser.id,
    certSource,
    originalFilename: filename,
    sourceIpaUrl,
    fileSizeBytes,
    customAppName,
    customBundleId,
    inputIpaKey,
    certP12Key,
    mobileprovisionKey,
    customIconKey,
    tweakKeys: tweakKeys.length ? tweakKeys : null,
    ttlHours: 24,
  });

  // Request presigned PUT URLs only for files that must be uploaded from the phone
  const keysToPresign = {};
  if (!sourceIpaUrl) keysToPresign.ipa = inputIpaKey;
  if (certSource === 'byoc' && certP12Key && mobileprovisionKey) {
    keysToPresign.p12 = certP12Key;
    keysToPresign.mobileprovision = mobileprovisionKey;
  }
  if (customIconKey) keysToPresign.icon = customIconKey;

  let uploadUrls = {};
  if (Object.keys(keysToPresign).length > 0) {
    const bodyText = JSON.stringify({
      jobUuid: job.jobUuid,
      keys: keysToPresign,
      contentLength: fileSizeBytes,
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
      throw new EndpointError('Failed to generate cloud upload URLs.', {
        code: 'PRESIGN_FAILED',
        status: res.status,
      });
    }

    const signed = await res.json();
    uploadUrls = {
      ...(signed.urls.ipa ? { ipaUploadUrl: String(signed.urls.ipa) } : {}),
      ...(signed.urls.p12 ? { p12UploadUrl: String(signed.urls.p12) } : {}),
      ...(signed.urls.mobileprovision
        ? { mobileprovisionUploadUrl: String(signed.urls.mobileprovision) }
        : {}),
      ...(signed.urls.icon ? { iconUploadUrl: String(signed.urls.icon) } : {}),
    };
  }

  return {
    job: serializeSigningJob(job),
    uploadUrls,
  };
}
