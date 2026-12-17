/**
 * POST /api/adminManageProductAsset
 * Strictly server-side verified ADMIN endpoint to generate a presigned R2 upload URL
 * for Store Product assets:
 * - `ipa` (max 250 MB): stored under private `products/apps/:assetUuid/app.ipa`
 * - `file` | `document` (max 50 MB): any file extension (.pdf, .zip, .txt, .docx, etc.),
 *   stored under private `products/files/:assetUuid/:safeFilename`
 */

import { fetch, EndpointError } from 'sdk';
import { KV_KEYS, generateUuid, getSetting, signHmacSha256 } from '../lib/config.js';
import { requireAdminUser } from '../lib/serializers.js';

const MAX_PRODUCT_IPA_BYTES = 250 * 1024 * 1024; // 250 MB
const MAX_PRODUCT_FILE_BYTES = 50 * 1024 * 1024; // 50 MB

export default async function (input, ctx) {
  await requireAdminUser(ctx);

  const kind = String(input?.kind || 'file').toLowerCase();
  if (!['ipa', 'file', 'document'].includes(kind)) {
    throw new EndpointError('Invalid asset kind.', { code: 'INVALID_KIND' });
  }

  const rawName = String(input?.filename || (kind === 'ipa' ? 'App.ipa' : 'file.bin')).trim();
  const safeFilename =
    rawName
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/^\.+/, '')
      .slice(0, 80) || (kind === 'ipa' ? 'App.ipa' : 'attachment.bin');

  if (kind === 'ipa' && !safeFilename.toLowerCase().endsWith('.ipa')) {
    throw new EndpointError('IPA upload must have a .ipa extension.', { code: 'INVALID_IPA' });
  }

  const fileSizeBytes = Number(input?.fileSizeBytes || 0);
  const maxBytes = kind === 'ipa' ? MAX_PRODUCT_IPA_BYTES : MAX_PRODUCT_FILE_BYTES;
  const maxLabel = kind === 'ipa' ? '250 MB' : '50 MB';

  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > maxBytes) {
    throw new EndpointError(`File size must be between 1 byte and ${maxLabel}.`, {
      code: 'FILE_TOO_LARGE',
      maxBytes,
    });
  }

  const [edgeUrl, hmacSecret] = await Promise.all([
    getSetting(KV_KEYS.EDGE_WORKER_URL, null),
    getSetting(KV_KEYS.HMAC_SECRET, null),
  ]);

  if (!edgeUrl || !hmacSecret) {
    throw new EndpointError('Edge R2 storage is not configured.', { code: 'EDGE_NOT_CONFIGURED' });
  }

  const assetUuid = generateUuid();
  const r2Key =
    kind === 'ipa'
      ? `products/apps/${assetUuid}/app.ipa`
      : `products/files/${assetUuid}/${safeFilename}`;

  const bodyText = JSON.stringify({
    jobUuid: assetUuid,
    keys: { asset: r2Key },
    contentLength: fileSizeBytes,
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signHmacSha256(hmacSecret, `${timestamp}.${bodyText}`);

  const cleanEdge = String(edgeUrl).replace(/\/+$/, '');
  const res = await fetch(`${cleanEdge}/internal/r2/presign-upload`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-A7-Timestamp': timestamp,
      'X-A7-Signature': signature,
    },
    body: bodyText,
  });

  if (!res.ok) {
    throw new EndpointError('Could not prepare cloud upload URL.', {
      code: 'PRESIGN_FAILED',
      status: res.status,
    });
  }

  const signed = await res.json();
  const uploadUrl = String(signed?.urls?.asset || '');
  if (!uploadUrl) {
    throw new EndpointError('Edge server returned empty upload URL.', { code: 'PRESIGN_EMPTY' });
  }

  return {
    assetUuid,
    r2Key,
    safeFilename,
    uploadUrl,
    maxBytes,
  };
}
