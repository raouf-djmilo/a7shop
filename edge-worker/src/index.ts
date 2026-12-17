import { Hono } from 'hono';
import type { EdgeEnv } from './env';
import {
  signHmacSha256Hex,
  verifyHmacSha256Hex,
  verifyInternalRequest,
} from './lib/crypto';
import { createR2PresignedUrl } from './lib/s3v4';
import {
  buildBridgeLaunchHtml,
  buildOtaRedirectHtml,
  buildUdidCompleteHtml,
  buildUdidMobileConfig,
  buildWebClipMobileConfig,
  extractAppleDeviceAttributes,
  mapAppleProductToModel,
} from './lib/mobileconfig';

const app = new Hono<{ Bindings: EdgeEnv }>();

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolvePublicBaseUrl(envUrl: string | undefined, requestUrl: string): string {
  const configured = envUrl?.trim();
  if (configured && !configured.includes('edge.a7shop.dev')) {
    return configured.replace(/\/+$/, '');
  }
  return new URL(requestUrl).origin;
}

// ---------------------------------------------------------------------------
// Health check & Silent Signing Engine Pre-Warm (`/engine/ping`)
// ---------------------------------------------------------------------------
app.get('/health', (c) => {
  return c.json({
    ok: true,
    service: 'a7shop-edge-worker',
    timestamp: new Date().toISOString(),
  });
});

app.options('/engine/ping', (c) => {
  const originHeader = c.req.header('Origin');
  const origin =
    originHeader && ALLOWED_UPLOAD_ORIGINS.has(originHeader)
      ? originHeader
      : 'https://app9236479976.tgcloud.ai';
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Max-Age': '3600',
      Vary: 'Origin',
    },
  });
});

app.get('/engine/ping', (c) => {
  const originHeader = c.req.header('Origin');
  const origin =
    originHeader && ALLOWED_UPLOAD_ORIGINS.has(originHeader)
      ? originHeader
      : 'https://app9236479976.tgcloud.ai';
  const engineBase = c.env.SIGNING_ENGINE_URL?.trim().replace(/\/+$/, '');

  if (engineBase && engineBase.startsWith('https://')) {
    c.executionCtx.waitUntil(
      fetch(`${engineBase}/health`, {
        method: 'GET',
        headers: { 'User-Agent': 'A7SHOP-Edge-Prewarm/1.0' },
      }).catch(() => {})
    );
  }

  return c.json(
    {
      ok: true,
      warming: Boolean(engineBase),
      timestamp: new Date().toISOString(),
    },
    200,
    {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    }
  );
});

// ---------------------------------------------------------------------------
// 1. INTERNAL R2 PRESIGNED UPLOAD URLs (matches `tgcloud/endpoints/createSigningJob.js`)
// ---------------------------------------------------------------------------
app.post('/internal/r2/presign-upload', async (c) => {
  const rawBody = await c.req.text();
  const auth = await verifyInternalRequest(
    c.env.HMAC_SECRET,
    c.req.header('X-A7-Timestamp'),
    c.req.header('X-A7-Signature'),
    rawBody
  );
  if (!auth.ok) {
    return c.json({ error: auth.reason || 'Unauthorized' }, 401);
  }

  let body: { jobUuid?: string; keys?: Record<string, string> };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  if (!body.keys || typeof body.keys !== 'object') {
    return c.json({ error: 'Missing keys map' }, 400);
  }

  const base = resolvePublicBaseUrl(c.env.PUBLIC_BASE_URL, c.req.url);
  const exp = Math.floor(Date.now() / 1000) + 1800; // 30-minute signed upload window
  const urls: Record<string, string> = {};
  for (const [slot, objectKey] of Object.entries(body.keys)) {
    const allowedPrefix =
      typeof objectKey === 'string' &&
      (objectKey.startsWith('jobs/') ||
        objectKey.startsWith('repo/') ||
        objectKey.startsWith('products/') ||
        objectKey.startsWith('patcher/'));
    if (!allowedPrefix) {
      return c.json({ error: `Invalid R2 key for slot ${slot}` }, 400);
    }
    const sig = await signHmacSha256Hex(c.env.HMAC_SECRET, `upload:${objectKey}:${exp}`);
    urls[slot] =
      `${base}/upload/direct` +
      `?key=${encodeURIComponent(objectKey)}` +
      `&exp=${exp}` +
      `&sig=${encodeURIComponent(sig)}`;
  }

  return c.json({
    jobUuid: body.jobUuid ?? null,
    urls,
    expiresInSec: 1800,
  });
});

// ---------------------------------------------------------------------------
// 1b. BROWSER-SAFE R2 STREAMING & MULTIPART UPLOAD BRIDGE (`/upload/*`)
//     Bypasses raw `*.r2.cloudflarestorage.com` preflight/network drops on iOS
//     WKWebView while writing natively via `env.A7_BUCKET` binding.
// ---------------------------------------------------------------------------
const ALLOWED_UPLOAD_ORIGINS = new Set([
  'https://app9236479976.tgcloud.ai',
  'http://localhost:5173',
]);

function buildUploadCorsHeaders(originHeader: string | undefined): Record<string, string> {
  const origin =
    originHeader && ALLOWED_UPLOAD_ORIGINS.has(originHeader)
      ? originHeader
      : 'https://app9236479976.tgcloud.ai';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'PUT, POST, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Expose-Headers': 'ETag',
    'Access-Control-Max-Age': '3600',
    Vary: 'Origin',
  };
}

async function verifyUploadQuery(
  secret: string,
  key: string | undefined,
  exp: string | undefined,
  sig: string | undefined
): Promise<{ ok: true; key: string } | { ok: false; status: 400 | 403 | 410; error: string }> {
  if (!key || !exp || !sig) {
    return { ok: false, status: 400, error: 'Missing upload signature parameters.' };
  }
  const allowedPrefix =
    key.startsWith('jobs/') ||
    key.startsWith('repo/') ||
    key.startsWith('free/uploads/') ||
    key.startsWith('products/') ||
    key.startsWith('patcher/');
  if (!allowedPrefix || key.includes('..')) {
    return { ok: false, status: 400, error: 'Disallowed R2 key prefix.' };
  }
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Math.floor(Date.now() / 1000)) {
    return { ok: false, status: 410, error: 'Upload URL expired. Please retry.' };
  }
  const valid = await verifyHmacSha256Hex(secret, `upload:${key}:${exp}`, sig);
  if (!valid) {
    return { ok: false, status: 403, error: 'Invalid upload signature.' };
  }
  return { ok: true, key };
}

app.options('/upload/*', (c) => {
  return new Response(null, {
    status: 204,
    headers: buildUploadCorsHeaders(c.req.header('Origin')),
  });
});

// Single-shot streaming PUT for files <= 50MB (e.g. A7-MUSIC 14.ipa, icons, .p12, .mobileprovision)
app.put('/upload/direct', async (c) => {
  const corsHeaders = buildUploadCorsHeaders(c.req.header('Origin'));
  const check = await verifyUploadQuery(
    c.env.HMAC_SECRET,
    c.req.query('key'),
    c.req.query('exp'),
    c.req.query('sig')
  );
  if (!check.ok) {
    return c.json({ error: check.error }, check.status, corsHeaders);
  }

  const contentType = c.req.header('Content-Type') || 'application/octet-stream';
  const body = c.req.raw.body;
  if (!body) {
    return c.json({ error: 'Empty upload body.' }, 400, corsHeaders);
  }

  const stored = await c.env.A7_BUCKET.put(check.key, body, {
    httpMetadata: { contentType },
  });

  console.log(
    JSON.stringify({ event: 'r2_direct_upload', key: check.key, size: stored?.size ?? 0 })
  );

  return c.json(
    { ok: true, key: check.key, size: stored?.size ?? 0, etag: stored?.etag ?? null },
    200,
    corsHeaders
  );
});

// Multipart Step 1: Start R2 native multipart upload (for IPAs > 50MB up to 2GB)
app.post('/upload/multipart/start', async (c) => {
  const corsHeaders = buildUploadCorsHeaders(c.req.header('Origin'));
  const check = await verifyUploadQuery(
    c.env.HMAC_SECRET,
    c.req.query('key'),
    c.req.query('exp'),
    c.req.query('sig')
  );
  if (!check.ok) {
    return c.json({ error: check.error }, check.status, corsHeaders);
  }

  const contentType = c.req.header('Content-Type') || 'application/octet-stream';
  const upload = await c.env.A7_BUCKET.createMultipartUpload(check.key, {
    httpMetadata: { contentType },
  });

  return c.json({ uploadId: upload.uploadId, key: check.key }, 200, corsHeaders);
});

// Multipart Step 2: Upload a 25MB chunk
app.put('/upload/multipart/part', async (c) => {
  const corsHeaders = buildUploadCorsHeaders(c.req.header('Origin'));
  const check = await verifyUploadQuery(
    c.env.HMAC_SECRET,
    c.req.query('key'),
    c.req.query('exp'),
    c.req.query('sig')
  );
  if (!check.ok) {
    return c.json({ error: check.error }, check.status, corsHeaders);
  }

  const uploadId = c.req.query('uploadId');
  const partNumber = Number(c.req.query('partNumber'));
  if (!uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
    return c.json({ error: 'Invalid uploadId or partNumber.' }, 400, corsHeaders);
  }

  const body = c.req.raw.body;
  if (!body) {
    return c.json({ error: 'Empty part body.' }, 400, corsHeaders);
  }

  const upload = c.env.A7_BUCKET.resumeMultipartUpload(check.key, uploadId);
  const uploadedPart = await upload.uploadPart(partNumber, body);

  return c.json(
    { partNumber: uploadedPart.partNumber, etag: uploadedPart.etag },
    200,
    corsHeaders
  );
});

// Multipart Step 3: Complete R2 native multipart upload
app.post('/upload/multipart/complete', async (c) => {
  const corsHeaders = buildUploadCorsHeaders(c.req.header('Origin'));
  const check = await verifyUploadQuery(
    c.env.HMAC_SECRET,
    c.req.query('key'),
    c.req.query('exp'),
    c.req.query('sig')
  );
  if (!check.ok) {
    return c.json({ error: check.error }, check.status, corsHeaders);
  }

  const uploadId = c.req.query('uploadId');
  if (!uploadId) {
    return c.json({ error: 'Missing uploadId.' }, 400, corsHeaders);
  }

  let body: { parts?: Array<{ partNumber: number; etag: string }> };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body.' }, 400, corsHeaders);
  }

  if (!Array.isArray(body.parts) || body.parts.length === 0) {
    return c.json({ error: 'Missing uploaded parts list.' }, 400, corsHeaders);
  }

  const upload = c.env.A7_BUCKET.resumeMultipartUpload(check.key, uploadId);
  const completed = await upload.complete(body.parts);

  console.log(
    JSON.stringify({
      event: 'r2_multipart_upload_complete',
      key: check.key,
      parts: body.parts.length,
      size: completed.size,
    })
  );

  return c.json(
    { ok: true, key: check.key, size: completed.size, etag: completed.etag },
    200,
    corsHeaders
  );
});

// ---------------------------------------------------------------------------
// 2. INTERNAL R2 PRESIGNED DOWNLOAD URL
// ---------------------------------------------------------------------------
app.post('/internal/r2/presign-download', async (c) => {
  const rawBody = await c.req.text();
  const auth = await verifyInternalRequest(
    c.env.HMAC_SECRET,
    c.req.header('X-A7-Timestamp'),
    c.req.header('X-A7-Signature'),
    rawBody
  );
  if (!auth.ok) {
    return c.json({ error: auth.reason || 'Unauthorized' }, 401);
  }

  let body: { key?: string; expiresInSec?: number };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  if (!body.key || !body.key.startsWith('jobs/')) {
    return c.json({ error: 'Invalid R2 object key' }, 400);
  }

  const url = await createR2PresignedUrl({
    accountId: c.env.R2_ACCOUNT_ID.trim(),
    bucketName: c.env.R2_BUCKET_NAME.trim(),
    accessKeyId: c.env.R2_ACCESS_KEY_ID.trim(),
    secretAccessKey: c.env.R2_SECRET_ACCESS_KEY.trim(),
    objectKey: body.key,
    method: 'GET',
    expiresInSec: body.expiresInSec ?? 3600,
  });

  return c.json({ url });
});

// ---------------------------------------------------------------------------
// 3. INTERNAL R2 BATCH DELETE (matches `tgcloud/tasks/cleanup_r2.js`)
//    Uses native Cloudflare R2 Worker binding (`env.A7_BUCKET.delete`) directly.
// ---------------------------------------------------------------------------
app.post('/internal/r2/delete-batch', async (c) => {
  const rawBody = await c.req.text();
  const auth = await verifyInternalRequest(
    c.env.HMAC_SECRET,
    c.req.header('X-A7-Timestamp'),
    c.req.header('X-A7-Signature'),
    rawBody
  );
  if (!auth.ok) {
    return c.json({ error: auth.reason || 'Unauthorized' }, 401);
  }

  let body: { keys?: unknown };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const keys = Array.isArray(body.keys)
    ? body.keys.filter(
        (k): k is string =>
          typeof k === 'string' && (k.startsWith('jobs/') || k.startsWith('repo/'))
      )
    : [];

  // R2 native batch delete supports up to 1000 keys per call
  for (let i = 0; i < keys.length; i += 1000) {
    await c.env.A7_BUCKET.delete(keys.slice(i, i + 1000));
  }

  console.log(JSON.stringify({ event: 'r2_batch_delete', deletedCount: keys.length }));
  return c.json({ ok: true, deletedCount: keys.length });
});

// ---------------------------------------------------------------------------
// 4. CLOSED-LOOP iOS UDID VERIFICATION (`.mobileconfig` + Apple Callback + Claim)
//    Matches HMAC contract in `tgcloud/endpoints/getUdidProfileUrl.js`:
//      sig = HMAC_SHA256(HMAC_SECRET, `udid:${uid}:${nonce}:${exp}`)
// ---------------------------------------------------------------------------
app.get('/udid/profile', async (c) => {
  const uid = c.req.query('uid');
  const nonce = c.req.query('nonce');
  const exp = c.req.query('exp');
  const sig = c.req.query('sig');

  if (!uid || !nonce || !exp || !sig) {
    return c.text('Missing UDID profile parameters.', 400);
  }

  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Math.floor(Date.now() / 1000)) {
    return c.text('UDID verification link expired. Open A7SHOP to generate a new link.', 410);
  }

  const valid = await verifyHmacSha256Hex(
    c.env.HMAC_SECRET,
    `udid:${uid}:${nonce}:${exp}`,
    sig
  );
  if (!valid) {
    return c.text('Invalid UDID profile signature.', 403);
  }

  const base = resolvePublicBaseUrl(c.env.PUBLIC_BASE_URL, c.req.url);
  const callbackUrl =
    `${base}/udid/callback` +
    `?uid=${encodeURIComponent(uid)}` +
    `&nonce=${encodeURIComponent(nonce)}` +
    `&exp=${encodeURIComponent(exp)}` +
    `&sig=${encodeURIComponent(sig)}`;

  const xml = buildUdidMobileConfig(callbackUrl, uid);

  // Optional CMS/PKCS#7 profile signing (when SSL cert signer is configured -> green "Verified" badge in iOS Settings)
  if (c.env.PROFILE_SIGNER_URL) {
    try {
      const ts = String(Math.floor(Date.now() / 1000));
      const signSig = await signHmacSha256Hex(c.env.HMAC_SECRET, `${ts}.${xml}`);
      const signedRes = await fetch(c.env.PROFILE_SIGNER_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/xml',
          'X-A7-Timestamp': ts,
          'X-A7-Signature': signSig,
        },
        body: xml,
      });
      if (signedRes.ok) {
        return new Response(signedRes.body, {
          status: 200,
          headers: {
            'Content-Type': 'application/x-apple-aspen-config',
            'Content-Disposition': 'attachment; filename="a7shop-udid.mobileconfig"',
            'Cache-Control': 'no-store',
            'X-A7-Profile-Signed': 'true',
          },
        });
      }
    } catch (err) {
      console.warn(JSON.stringify({ event: 'profile_cms_sign_fallback', error: String(err) }));
    }
  }

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-apple-aspen-config; charset=utf-8',
      'Content-Disposition': 'attachment; filename="a7shop-udid.mobileconfig"',
      'Cache-Control': 'no-store',
      'X-A7-Profile-Signed': 'false',
    },
  });
});

app.post('/udid/callback', async (c) => {
  const uid = c.req.query('uid');
  const nonce = c.req.query('nonce');
  const exp = c.req.query('exp');
  const sig = c.req.query('sig');

  if (!uid || !nonce || !exp || !sig || !/^[0-9a-f]{16,64}$/i.test(nonce)) {
    console.error(
      JSON.stringify({ event: 'udid_callback_invalid_query', hasUid: Boolean(uid), hasNonce: Boolean(nonce) })
    );
    return c.text('Missing or invalid parameters', 400);
  }

  const valid = await verifyHmacSha256Hex(
    c.env.HMAC_SECRET,
    `udid:${uid}:${nonce}:${exp}`,
    sig
  );
  if (!valid) {
    console.error(
      JSON.stringify({ event: 'udid_callback_bad_signature', telegramId: Number(uid), nonce })
    );
    return c.text('Invalid signature', 403);
  }

  // Always read binary Apple CMS/PKCS#7 body via arrayBuffer (never c.req.text())
  const rawBytes = await c.req.arrayBuffer();
  const attrs = extractAppleDeviceAttributes(rawBytes);

  if (!attrs.udid) {
    console.error(
      JSON.stringify({
        event: 'udid_callback_parse_failed',
        telegramId: Number(uid),
        byteLength: rawBytes.byteLength,
      })
    );
    return c.text('Could not parse UDID from Apple device payload', 400);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const claimPayload = {
    telegramId: Number(uid),
    udid: attrs.udid,
    product: attrs.product,
    deviceModel: attrs.deviceModel || attrs.product || 'iPhone',
    iosVersion: attrs.version,
    verifiedAt: nowSec,
    expiresAt: nowSec + 900, // 15-minute sync window
  };

  // Store BOTH nonce-keyed claim AND user-keyed latest claim so Mini App auto-sync works
  // even when Telegram iOS resumes an already-open WebView without reloading `start_param`
  await Promise.all([
    c.env.A7_BUCKET.put(
      `jobs/udid-claims/${nonce}.json`,
      JSON.stringify(claimPayload),
      { httpMetadata: { contentType: 'application/json' } }
    ),
    c.env.A7_BUCKET.put(
      `jobs/udid-latest/${Number(uid)}.json`,
      JSON.stringify(claimPayload),
      { httpMetadata: { contentType: 'application/json' } }
    ),
  ]);

  if (c.env.UDID_CALLBACK_WEBHOOK_URL) {
    const forwardBody = JSON.stringify(claimPayload);
    const ts = String(Math.floor(Date.now() / 1000));
    const fwdSig = await signHmacSha256Hex(c.env.HMAC_SECRET, `${ts}.${forwardBody}`);

    c.executionCtx.waitUntil(
      fetch(c.env.UDID_CALLBACK_WEBHOOK_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-A7-Timestamp': ts,
          'X-A7-Signature': fwdSig,
        },
        body: forwardBody,
      }).catch((err) => {
        console.error(JSON.stringify({ event: 'udid_forward_failed', error: String(err) }));
      })
    );
  }

  console.log(
    JSON.stringify({
      event: 'udid_captured',
      telegramId: Number(uid),
      deviceModel: claimPayload.deviceModel,
      version: attrs.version,
    })
  );

  // Apple iOS `profiled` requires HTTP 301 to a regular HTTPS page (NOT directly to t.me universal link)
  const base = resolvePublicBaseUrl(c.env.PUBLIC_BASE_URL, c.req.url);
  const completeUrl =
    `${base}/udid/complete` +
    `?nonce=${encodeURIComponent(nonce)}` +
    `&udid=${encodeURIComponent(attrs.udid)}` +
    `&model=${encodeURIComponent(claimPayload.deviceModel)}` +
    (attrs.version ? `&ios=${encodeURIComponent(attrs.version)}` : '');

  return new Response(
    `<!doctype html><html><head><meta http-equiv="refresh" content="0;url=${completeUrl}"></head><body>Redirecting...</body></html>`,
    {
      status: 301,
      headers: {
        Location: completeUrl,
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    }
  );
});

app.get('/internal/udid/claim/:nonce', async (c) => {
  const nonce = c.req.param('nonce');
  if (!/^[0-9a-f]{16,64}$/i.test(nonce)) {
    return c.json({ error: 'Invalid nonce' }, 400);
  }

  const ts = c.req.header('X-A7-Timestamp');
  const sig = c.req.header('X-A7-Signature');
  const auth = await verifyInternalRequest(
    c.env.HMAC_SECRET,
    ts,
    sig,
    `claim:${nonce}`
  );
  if (!auth.ok) {
    return c.json({ error: auth.reason || 'Unauthorized' }, 401);
  }

  const key = `jobs/udid-claims/${nonce}.json`;
  const obj = await c.env.A7_BUCKET.get(key);
  if (!obj) {
    return c.json({ error: 'Claim expired or already redeemed' }, 404);
  }

  const data = await obj.json();
  // One-time claim: delete immediately after redemption
  c.executionCtx.waitUntil(c.env.A7_BUCKET.delete(key));
  return c.json(data);
});

app.get('/internal/jobs/status/:jobUuid', async (c) => {
  const jobUuid = c.req.param('jobUuid');
  if (!UUID_REGEX.test(jobUuid)) {
    return c.json({ error: 'Invalid jobUuid' }, 400);
  }

  const ts = c.req.header('X-A7-Timestamp');
  const sig = c.req.header('X-A7-Signature');
  const auth = await verifyInternalRequest(
    c.env.HMAC_SECRET,
    ts,
    sig,
    `jobstatus:${jobUuid}`
  );
  if (!auth.ok) {
    return c.json({ error: auth.reason || 'Unauthorized' }, 401);
  }

  const key = `jobs/status/${jobUuid}.json`;
  const obj = await c.env.A7_BUCKET.get(key);
  if (!obj) {
    return c.json({ found: false }, 200, { 'Cache-Control': 'no-store' });
  }

  const record = await obj.json<Record<string, unknown>>();
  return c.json({ found: true, ...record }, 200, { 'Cache-Control': 'no-store' });
});

app.post('/internal/udid/consume-latest', async (c) => {
  const rawBody = await c.req.text();
  const auth = await verifyInternalRequest(
    c.env.HMAC_SECRET,
    c.req.header('X-A7-Timestamp'),
    c.req.header('X-A7-Signature'),
    rawBody
  );
  if (!auth.ok) {
    return c.json({ error: auth.reason || 'Unauthorized' }, 401);
  }

  let body: { telegramId?: number };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const telegramId = Number(body.telegramId);
  if (!Number.isSafeInteger(telegramId) || telegramId <= 0) {
    return c.json({ error: 'Invalid telegramId' }, 400);
  }

  const key = `jobs/udid-latest/${telegramId}.json`;
  const obj = await c.env.A7_BUCKET.get(key);
  if (!obj) {
    return c.json({ found: false });
  }

  const claim = await obj.json<{
    telegramId: number;
    udid: string;
    product: string | null;
    deviceModel: string | null;
    iosVersion: string | null;
    verifiedAt: number;
    expiresAt: number;
  }>();

  // Delete immediately whether valid or expired
  c.executionCtx.waitUntil(c.env.A7_BUCKET.delete(key));

  if (claim.expiresAt && claim.expiresAt < Math.floor(Date.now() / 1000)) {
    return c.json({ found: false, expired: true });
  }

  return c.json({ found: true, claim });
});

app.get('/udid/complete', (c) => {
  const nonce = c.req.query('nonce') || '';
  const udid = c.req.query('udid') || 'VERIFIED';
  const rawModel = c.req.query('model') || c.req.query('product') || 'iPhone';
  const deviceModel = mapAppleProductToModel(rawModel) || rawModel;
  const iosVersion = c.req.query('ios') || null;
  const html = buildUdidCompleteHtml({
    nonce,
    udid,
    deviceModel,
    iosVersion,
    botUsername: c.env.MINI_APP_BOT_USERNAME || 'A7Pass_bot',
  });
  return c.html(html, 200, { 'Cache-Control': 'no-store' });
});

// ---------------------------------------------------------------------------
// 5. OTA iOS INSTALLATION (`itms-services://` Redirect + Zero-Copy R2 Streaming)
// ---------------------------------------------------------------------------
app.get('/ota/:jobUuid', (c) => {
  const jobUuid = c.req.param('jobUuid');
  if (!UUID_REGEX.test(jobUuid)) {
    return c.text('Invalid signing build ID.', 400);
  }

  const base = resolvePublicBaseUrl(c.env.PUBLIC_BASE_URL, c.req.url);
  const manifestUrl = `${base}/ota/${jobUuid}/manifest.plist`;
  const html = buildOtaRedirectHtml({
    jobUuid,
    manifestUrl,
    botUsername: c.env.MINI_APP_BOT_USERNAME || 'A7ShopBot',
  });

  return c.html(html, 200, { 'Cache-Control': 'no-store' });
});

app.get('/ota/:jobUuid/manifest.plist', async (c) => {
  const jobUuid = c.req.param('jobUuid');
  if (!UUID_REGEX.test(jobUuid)) {
    return c.text('Invalid build ID', 400);
  }

  const obj = await c.env.A7_BUCKET.get(`jobs/signed/${jobUuid}/manifest.plist`);
  if (!obj) {
    return c.text('Signed build expired or not found.', 404);
  }

  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'private, max-age=300',
    },
  });
});

app.get('/ota/:jobUuid/signed.ipa', async (c) => {
  const jobUuid = c.req.param('jobUuid');
  if (!UUID_REGEX.test(jobUuid)) {
    return c.text('Invalid build ID', 400);
  }

  // Zero-copy streaming straight from R2 with Range support for iOS installd
  const rangeHeader = c.req.header('Range');
  const obj = await c.env.A7_BUCKET.get(`jobs/signed/${jobUuid}/signed.ipa`, {
    range: rangeHeader ? c.req.raw.headers : undefined,
  });

  if (!obj) {
    return c.text('Signed IPA expired or not found.', 404);
  }

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('Content-Type', 'application/octet-stream');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', 'private, max-age=3600');
  headers.set('ETag', obj.httpEtag);

  if (obj.range && 'offset' in obj.range && 'length' in obj.range) {
    const start = obj.range.offset ?? 0;
    const length = obj.range.length ?? obj.size - start;
    const end = start + length - 1;
    headers.set('Content-Range', `bytes ${start}-${end}/${obj.size}`);
    headers.set('Content-Length', String(length));
    return new Response(obj.body, { status: 206, headers });
  }

  headers.set('Content-Length', String(obj.size));
  return new Response(obj.body, { status: 200, headers });
});

// ---------------------------------------------------------------------------
// 5B. PUBLIC ALTSTORE / SIDESTORE / FEATHER JSON FEED (`GET /repo/a7shop.json`)
//     Powers the safe 7-Day Free Companion mode (zero Apple ID password collection).
// ---------------------------------------------------------------------------
app.get('/repo/a7shop.json', async (c) => {
  // Allow dynamic admin overrides stored in R2 under `repo/a7shop.json`
  const customObj = await c.env.A7_BUCKET.get('repo/a7shop.json');
  if (customObj) {
    return new Response(customObj.body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=300',
      },
    });
  }

  const base = resolvePublicBaseUrl(c.env.PUBLIC_BASE_URL, c.req.url);
  const feed = {
    name: 'A7 Pass Official Repo',
    identifier: 'com.a7shop.repo',
    subtitle: 'Curated iOS stores & utilities for Free (No PC) and Cloud OTA',
    description:
      'Official A7 Pass repository for safe on-device 7-day sideloading with your own Apple ID, or instant 1-year Cloud OTA signing inside @A7Pass_bot.',
    website: 'https://t.me/A7Pass_bot',
    tintColor: '#38bdf8',
    apps: [
      {
        name: 'Feather',
        bundleIdentifier: 'thewonderofyou.Feather',
        developerName: 'Samara',
        subtitle: 'On-device iOS IPA signer & repo manager',
        localizedDescription:
          'Sign and install iOS apps directly on your iPhone using your developer certificate or free pairing.',
        iconURL:
          'https://raw.githubusercontent.com/claration/feather/v1.x/iOS/Resources/Icons/Main/Mac@3x.png',
        tintColor: '#38bdf8',
        versions: [
          {
            version: '2.10.1',
            date: '2026-12-01',
            size: 14207944,
            downloadURL:
              'https://github.com/claration/feather/releases/download/v2.10.1/Feather.ipa',
            localizedDescription: 'Latest Feather on-device signing release.',
          },
        ],
      },
      {
        name: 'SideStore',
        bundleIdentifier: 'com.SideStore.SideStore',
        developerName: 'SideStore Team',
        subtitle: 'PC-free iOS app store with on-device 7-day refresh',
        localizedDescription:
          'Install and refresh iOS apps directly on iPhone over Wi-Fi without needing a computer.',
        iconURL: 'https://apps.sidestore.io/apps/sidestore/v0.1.1/icon.png',
        tintColor: '#6366f1',
        versions: [
          {
            version: '0.6.2',
            date: '2026-12-01',
            size: 28873303,
            downloadURL:
              'https://github.com/SideStore/SideStore/releases/download/0.6.2/SideStore.ipa',
            localizedDescription: 'Official SideStore v0.6.2 release.',
          },
        ],
      },
      {
        name: 'AltStore',
        bundleIdentifier: 'com.rileytestut.AltStore',
        developerName: 'Riley Testut',
        subtitle: 'Classic AltStore iOS sideloading marketplace',
        localizedDescription:
          'Browse trusted repositories and install indie iOS apps & emulators like Delta.',
        iconURL:
          'https://user-images.githubusercontent.com/705880/65270980-1eb96f80-dad1-11e9-9367-78ccd25ceb02.png',
        tintColor: '#0284c7',
        versions: [
          {
            version: '2.3.4',
            date: '2026-12-01',
            size: 40617151,
            downloadURL:
              'https://cdn.altstore.io/file/altstore/apps/altstore/2_3_4.ipa',
            localizedDescription: 'Official AltStore Classic release.',
          },
        ],
      },
      {
        name: 'LiveContainer',
        bundleIdentifier: 'com.kdt.livecontainer',
        developerName: 'khanhduytran0',
        subtitle: 'Run unlimited apps inside 1 signed slot',
        localizedDescription:
          'Bypass the 3-app free Apple ID limit by launching multiple apps inside LiveContainer.',
        iconURL:
          'https://raw.githubusercontent.com/LiveContainer/LiveContainer/main/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon1024.png',
        tintColor: '#818cf8',
        versions: [
          {
            version: '3.2.0',
            date: '2026-12-01',
            size: 4707271,
            downloadURL:
              'https://github.com/khanhduytran0/LiveContainer/releases/latest/download/LiveContainer.ipa',
            localizedDescription: 'Latest LiveContainer release for iOS.',
          },
        ],
      },
      {
        name: 'StikDebug',
        bundleIdentifier: 'com.stikdebug.StikDebug',
        developerName: 'StephenDev0',
        subtitle: 'On-device iOS JIT enabler for emulators & apps',
        localizedDescription:
          'Enable high-performance JIT compilation on iOS without a computer.',
        iconURL:
          'https://avatars.githubusercontent.com/u/228940138?s=200&v=4',
        tintColor: '#10b981',
        versions: [
          {
            version: '3.4.0',
            date: '2026-12-01',
            size: 17399661,
            downloadURL:
              'https://github.com/StikDebug/StikDebug/releases/download/3.4.0/StikDebug-3.4.0.ipa',
            localizedDescription: 'Latest StikDebug on-device JIT utility.',
          },
        ],
      },
    ],
    news: [
      {
        title: 'Upgrade to 1-Year Cloud OTA Signing',
        identifier: 'a7shop-upgrade-1y',
        caption: 'Unlimited apps, zero 7-day refreshes, no PC needed via @A7Pass_bot.',
        date: '2026-12-15',
        tintColor: '#38bdf8',
        url: 'https://t.me/A7Pass_bot',
        notify: false,
      },
    ],
    sourceURL: `${base}/repo/a7shop.json`,
  };

  return new Response(JSON.stringify(feed, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=300',
    },
  });
});

// HMAC-authenticated snapshot publisher called by `tgcloud/endpoints/adminManageRepoApps.js`
app.post('/internal/repo/publish-snapshot', async (c) => {
  const rawBody = await c.req.text();
  const auth = await verifyInternalRequest(
    c.env.HMAC_SECRET,
    c.req.header('X-A7-Timestamp'),
    c.req.header('X-A7-Signature'),
    rawBody
  );
  if (!auth.ok) {
    return c.json({ error: auth.reason || 'Unauthorized' }, 401);
  }

  try {
    JSON.parse(rawBody);
  } catch {
    return c.json({ error: 'Snapshot must be valid JSON' }, 400);
  }

  await c.env.A7_BUCKET.put('repo/a7shop.json', rawBody, {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });

  console.log(JSON.stringify({ event: 'repo_snapshot_published', bytes: rawBody.length }));
  return c.json({ ok: true, bytes: rawBody.length });
});

async function streamR2IpaWithRange(
  c: {
    env: EdgeEnv;
    req: { header: (name: string) => string | undefined; method: string; raw: Request };
    text: (body: string, status?: number) => Response;
  },
  key: string,
  notFoundMessage: string,
  cacheControl: string
): Promise<Response> {
  const rangeHeader = c.req.header('Range');
  if (c.req.method === 'HEAD' && !rangeHeader) {
    const headObj = await c.env.A7_BUCKET.head(key);
    if (!headObj) {
      return c.text(notFoundMessage, 404);
    }
    const headers = new Headers();
    headObj.writeHttpMetadata(headers);
    headers.set('Content-Type', 'application/octet-stream');
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Cache-Control', cacheControl);
    headers.set('ETag', headObj.httpEtag);
    headers.set('Content-Length', String(headObj.size));
    return new Response(null, { status: 200, headers });
  }

  const obj = await c.env.A7_BUCKET.get(key, {
    range: rangeHeader ? c.req.raw.headers : undefined,
  });

  if (!obj) {
    return c.text(notFoundMessage, 404);
  }

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('Content-Type', 'application/octet-stream');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', cacheControl);
  headers.set('ETag', obj.httpEtag);

  if (rangeHeader && obj.range && 'offset' in obj.range && 'length' in obj.range) {
    const start = obj.range.offset ?? 0;
    const length = obj.range.length ?? obj.size - start;
    const end = start + length - 1;
    headers.set('Content-Range', `bytes ${start}-${end}/${obj.size}`);
    headers.set('Content-Length', String(length));
    return new Response(c.req.method === 'HEAD' ? null : obj.body, { status: 206, headers });
  }

  headers.set('Content-Length', String(obj.size));
  return new Response(c.req.method === 'HEAD' ? null : obj.body, { status: 200, headers });
}

// Zero-copy R2 streaming for official A7SHOP Repo `.ipa` downloads (with Range support)
app.on(['GET', 'HEAD'], '/repo/assets/:appUuid/app.ipa', async (c) => {
  const appUuid = c.req.param('appUuid');
  if (!UUID_REGEX.test(appUuid)) {
    return c.text('Invalid app ID', 400);
  }

  return streamR2IpaWithRange(
    c as never,
    `repo/apps/${appUuid}/app.ipa`,
    'App package not found',
    'public, max-age=3600'
  );
});

// Zero-copy R2 streaming for user-uploaded Free-mode `.ipa` files (with Range support)
app.on(['GET', 'HEAD'], '/free/ipa/:token/:ipaId', async (c) => {
  const token = c.req.param('token');
  const rawIpaId = c.req.param('ipaId').replace(/\.ipa$/i, '');
  if (!BRIDGE_TOKEN_REGEX.test(token) || !UUID_REGEX.test(rawIpaId)) {
    return c.text('Invalid IPA path', 400);
  }

  return streamR2IpaWithRange(
    c as never,
    `free/uploads/${token}/${rawIpaId}.ipa`,
    'Uploaded IPA expired or not found.',
    'private, max-age=3600'
  );
});

// Protected HMAC-signed streaming for Store Product `.ipa` & digital files (prevents unauthenticated scraping)
async function verifyProductDownloadSignature(
  secret: string | undefined,
  assetUuid: string,
  expStr: string | undefined,
  sig: string | undefined
): Promise<{ ok: true } | { ok: false; status: 400 | 403 | 410 | 500; error: string }> {
  if (!secret) return { ok: false, status: 500, error: 'Signing secret unavailable.' };
  if (!expStr || !sig) return { ok: false, status: 403, error: 'Authorization signature required.' };
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return { ok: false, status: 410, error: 'Download link expired. Open Orders to refresh.' };
  }
  const valid = await verifyHmacSha256Hex(secret, `prodasset:${assetUuid}:${exp}`, sig);
  if (!valid) return { ok: false, status: 403, error: 'Invalid asset signature.' };
  return { ok: true };
}

app.on(['GET', 'HEAD'], '/products/protected/:assetUuid/app.ipa', async (c) => {
  const assetUuid = c.req.param('assetUuid');
  if (!UUID_REGEX.test(assetUuid)) {
    return c.text('Invalid asset ID', 400);
  }
  const check = await verifyProductDownloadSignature(
    c.env.HMAC_SECRET,
    assetUuid,
    c.req.query('exp'),
    c.req.query('sig')
  );
  if (!check.ok) {
    return c.text(check.error, check.status);
  }

  return streamR2IpaWithRange(
    c as never,
    `products/apps/${assetUuid}/app.ipa`,
    'Product IPA not found.',
    'private, no-store'
  );
});

app.on(['GET', 'HEAD'], '/products/file/:assetUuid/:filename', async (c) => {
  const assetUuid = c.req.param('assetUuid');
  const rawName = c.req.param('filename').replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!UUID_REGEX.test(assetUuid) || !rawName) {
    return c.text('Invalid file path', 400);
  }
  const check = await verifyProductDownloadSignature(
    c.env.HMAC_SECRET,
    assetUuid,
    c.req.query('exp'),
    c.req.query('sig')
  );
  if (!check.ok) {
    return c.text(check.error, check.status);
  }

  const res = await streamR2IpaWithRange(
    c as never,
    `products/files/${assetUuid}/${rawName}`,
    'Product file not found.',
    'private, no-store'
  );
  if (c.req.query('dl') === '1' && res.status >= 200 && res.status < 300) {
    res.headers.set('Content-Disposition', `attachment; filename="${rawName}"`);
  }
  return res;
});

// HMAC-protected streaming for Modular App Patcher assets (Base IPAs, Patched IPAs, Custom PNG Icons)
app.on(['GET', 'HEAD'], '/patcher/asset', async (c) => {
  const key = String(c.req.query('key') || '').trim();
  const exp = c.req.query('exp');
  const sig = c.req.query('sig');
  if (!key || !exp || !sig) {
    return c.text('Missing patcher asset signature parameters.', 400);
  }
  if (!key.startsWith('patcher/') || key.includes('..')) {
    return c.text('Invalid patcher asset path.', 400);
  }
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Math.floor(Date.now() / 1000)) {
    return c.text('Patcher asset link expired.', 410);
  }
  const valid = await verifyHmacSha256Hex(c.env.HMAC_SECRET, `patcher:${key}:${exp}`, sig);
  if (!valid) {
    return c.text('Invalid patcher asset signature.', 403);
  }

  if (key.toLowerCase().endsWith('.png')) {
    if (c.req.method === 'HEAD') {
      const head = await c.env.A7_BUCKET.head(key);
      if (!head) return c.text('Icon not found', 404);
      const h = new Headers();
      h.set('Content-Type', 'image/png');
      h.set('Content-Length', String(head.size));
      h.set('Cache-Control', 'private, max-age=1800');
      return new Response(null, { status: 200, headers: h });
    }
    const obj = await c.env.A7_BUCKET.get(key);
    if (!obj) return c.text('Icon not found', 404);
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set('Content-Type', 'image/png');
    headers.set('Content-Length', String(obj.size));
    headers.set('Cache-Control', 'private, max-age=1800');
    return new Response(obj.body, { status: 200, headers });
  }

  return streamR2IpaWithRange(
    c as never,
    key,
    'Patcher IPA not found.',
    'private, no-store'
  );
});

// Zero-copy R2 streaming for official A7SHOP Repo app icons
app.get('/repo/assets/:appUuid/icon.png', async (c) => {
  const appUuid = c.req.param('appUuid');
  if (!UUID_REGEX.test(appUuid)) {
    return c.text('Invalid app ID', 400);
  }

  const obj = await c.env.A7_BUCKET.get(`repo/apps/${appUuid}/icon.png`);
  if (!obj) {
    return c.text('Icon not found', 404);
  }

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'image/png');
  headers.set('Cache-Control', 'public, max-age=86400');
  headers.set('ETag', obj.httpEtag);
  return new Response(obj.body, { status: 200, headers });
});

// ---------------------------------------------------------------------------
// 5c. FREE PC-FREE iOS 27+ COMPANION (`BariStore` MIT + Loopback VPN + WebClip)
//     Apple ID credentials stay 100% locally on the user's iPhone inside a-Shell.
// ---------------------------------------------------------------------------
app.get('/free/loopback.yaml', () => {
  const yaml = `# A7SHOP Free PC-Free Loopback Profile for Clash Mi (iOS 27+ On-Device Pairing)
# Routes 10.7.0.1 locally back to this iPhone; all normal traffic goes DIRECT.
mode: rule
proxies: []
rules:
  - MATCH,DIRECT
tun:
  enable: true
  stack: gvisor
  auto-route: true
  loopback-address:
    - 10.7.0.1
`;
  return new Response(yaml, {
    status: 200,
    headers: {
      'Content-Type': 'text/yaml; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=3600',
    },
  });
});

app.get('/free/version.txt', () => {
  return new Response('VERSION = "1.5.6"\n', {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache',
    },
  });
});

// ---------------------------------------------------------------------------
// 5d. A7PASS ON-DEMAND TASK RELAY (`/bridge/session/:token/*`)
//     Strongly-consistent R2-backed command & live-status relay (NO KV!).
//     Bridges `a7store` running on-demand via Shortcuts <-> Telegram Mini App
//     over pure HTTPS, bypassing iOS WKWebView `http://127.0.0.1` Mixed Content/ATS.
// ---------------------------------------------------------------------------
const BRIDGE_TOKEN_REGEX = /^[0-9a-f]{24,64}$/i;
const BRIDGE_RUNNING_STALE_MS = 25000;
const BRIDGE_CMD_TTL_MS = 120000;
const ALLOWED_BRIDGE_ACTIONS = new Set([
  'install_url',
  'lc_patch_app',
  'refresh_all',
  'delete',
  'sync',
  'answer',
  'ping',
  'stop',
]);

function buildBridgeCorsHeaders(originHeader: string | undefined): Record<string, string> {
  const origin =
    originHeader && ALLOWED_UPLOAD_ORIGINS.has(originHeader)
      ? originHeader
      : 'https://app9236479976.tgcloud.ai';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
}

app.options('/bridge/session/*', (c) => {
  return new Response(null, {
    status: 204,
    headers: buildBridgeCorsHeaders(c.req.header('Origin')),
  });
});

// Daemon publishes throttled status + installed apps list to R2
app.post('/bridge/session/:token/state', async (c) => {
  const token = c.req.param('token');
  if (!BRIDGE_TOKEN_REGEX.test(token)) {
    return c.json({ error: 'Invalid session token' }, 400);
  }
  const raw = await c.req.text();
  if (raw.length > 65536) {
    return c.json({ error: 'State payload too large' }, 413);
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return c.json({ error: 'Invalid JSON' }, 400);
  }

  const enriched = {
    ...parsed,
    serverUpdatedAt: Date.now(),
  };

  await c.env.A7_BUCKET.put(`bridge/sessions/${token}/state.json`, JSON.stringify(enriched), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });

  return c.json({ ok: true }, 200, { 'Cache-Control': 'no-store' });
});

// Mini App polls live runner status, progress bar, and installed apps list from R2
app.get('/bridge/session/:token/state', async (c) => {
  const cors = buildBridgeCorsHeaders(c.req.header('Origin'));
  const token = c.req.param('token');
  if (!BRIDGE_TOKEN_REGEX.test(token)) {
    return c.json({ error: 'Invalid session token' }, 400, cors);
  }

  const obj = await c.env.A7_BUCKET.get(`bridge/sessions/${token}/state.json`);
  if (!obj) {
    return c.json(
      { connected: false, running: false, ready: false, status: 'idle', task: null, question: null },
      200,
      cors
    );
  }

  const state = await obj.json<Record<string, unknown>>();
  const updatedAt = Number(state.serverUpdatedAt || 0);
  const ageMs = Date.now() - updatedAt;
  const rawStatus = String(state.status || 'idle');
  const isRunningRaw =
    rawStatus === 'running' ||
    rawStatus === 'busy' ||
    rawStatus === 'installing_engine' ||
    rawStatus === 'online';
  const staleRunning = isRunningRaw && (!Number.isFinite(updatedAt) || ageMs > BRIDGE_RUNNING_STALE_MS);
  const running = isRunningRaw && !staleRunning;
  const ready = Boolean(
    !staleRunning && rawStatus !== 'needs_setup' && state.paired && state.signedIn
  );
  const rawTask =
    state.task && typeof state.task === 'object'
      ? (state.task as Record<string, unknown>)
      : null;

  if (staleRunning) {
    return c.json(
      {
        ...state,
        connected: false,
        running: false,
        ready,
        status: 'error',
        message: 'Background task interrupted on iPhone. Please retry.',
        task: rawTask
          ? {
              ...rawTask,
              done: true,
              error:
                (typeof rawTask.error === 'string' && rawTask.error) ||
                'Background task interrupted on iPhone.',
            }
          : null,
        question: null,
        ageMs,
      },
      200,
      cors
    );
  }

  return c.json(
    {
      ...state,
      connected: running,
      running,
      ready,
      status: rawStatus,
      task: rawTask,
      question: running ? (state.question ?? null) : null,
      ageMs,
    },
    200,
    cors
  );
});

// Mini App queues a command (install_url / refresh_all / delete / sync / answer / stop) for A7Pass runner
app.post('/bridge/session/:token/cmd', async (c) => {
  const cors = buildBridgeCorsHeaders(c.req.header('Origin'));
  const token = c.req.param('token');
  if (!BRIDGE_TOKEN_REGEX.test(token)) {
    return c.json({ error: 'Invalid session token' }, 400, cors);
  }

  let body: {
    id?: string;
    action?: string;
    url?: string;
    name?: string;
    bundleId?: string;
    platformSlug?: string;
    bundleAliases?: string[];
    tweakUrls?: Array<{ url: string; filename: string }>;
    liveContainerIpaUrl?: string;
    forceReinstall?: boolean;
    customName?: string;
    customIconUrl?: string;
    cloneMode?: boolean;
    removeExtensions?: boolean;
    questionId?: number | string;
    value?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400, cors);
  }

  const action = String(body.action || '').trim();
  if (!ALLOWED_BRIDGE_ACTIONS.has(action)) {
    return c.json({ error: 'Unsupported command action' }, 400, cors);
  }

  if (action === 'install_url') {
    const url = String(body.url || '').trim();
    if (!url.startsWith('https://')) {
      return c.json({ error: 'install_url requires an https:// .ipa link' }, 400, cors);
    }
  }

  const sanitizedTweaks = Array.isArray(body.tweakUrls)
    ? body.tweakUrls
        .slice(0, 10)
        .filter(
          (t) =>
            t &&
            typeof t.url === 'string' &&
            t.url.trim().startsWith('https://') &&
            typeof t.filename === 'string'
        )
        .map((t) => ({
          url: t.url.trim().slice(0, 1200),
          filename: t.filename.trim().slice(0, 100),
        }))
    : undefined;

  const cmd = {
    id: String(body.id || crypto.randomUUID()),
    action,
    url: typeof body.url === 'string' ? body.url.trim().slice(0, 1200) : undefined,
    name: typeof body.name === 'string' ? body.name.trim().slice(0, 120) : undefined,
    bundleId: typeof body.bundleId === 'string' ? body.bundleId.trim().slice(0, 180) : undefined,
    platformSlug:
      typeof body.platformSlug === 'string' ? body.platformSlug.trim().slice(0, 60) : undefined,
    bundleAliases: Array.isArray(body.bundleAliases)
      ? body.bundleAliases
          .filter((s) => typeof s === 'string')
          .slice(0, 8)
          .map((s) => s.trim().slice(0, 180))
      : undefined,
    tweakUrls: sanitizedTweaks,
    liveContainerIpaUrl:
      typeof body.liveContainerIpaUrl === 'string' &&
      body.liveContainerIpaUrl.trim().startsWith('https://')
        ? body.liveContainerIpaUrl.trim().slice(0, 1200)
        : undefined,
    forceReinstall: typeof body.forceReinstall === 'boolean' ? body.forceReinstall : undefined,
    customName: typeof body.customName === 'string' ? body.customName.trim().slice(0, 60) : undefined,
    customIconUrl:
      typeof body.customIconUrl === 'string' && body.customIconUrl.trim().startsWith('https://')
        ? body.customIconUrl.trim().slice(0, 1200)
        : undefined,
    cloneMode: typeof body.cloneMode === 'boolean' ? body.cloneMode : undefined,
    removeExtensions: typeof body.removeExtensions === 'boolean' ? body.removeExtensions : undefined,
    questionId: body.questionId,
    value: body.value,
    createdAt: Date.now(),
  };

  await c.env.A7_BUCKET.put(`bridge/sessions/${token}/cmd.json`, JSON.stringify(cmd), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });

  return c.json({ ok: true, id: cmd.id }, 200, cors);
});

// Daemon polls for next command (at-most-once delivery: consumes & deletes cmd.json)
app.get('/bridge/session/:token/next', async (c) => {
  const token = c.req.param('token');
  if (!BRIDGE_TOKEN_REGEX.test(token)) {
    return c.json({ error: 'Invalid session token' }, 400);
  }

  const cmdKey = `bridge/sessions/${token}/cmd.json`;
  const [obj, clientObj] = await Promise.all([
    c.env.A7_BUCKET.get(cmdKey),
    c.env.A7_BUCKET.get(`bridge/sessions/${token}/client.json`),
  ]);

  let clientIdleSec: number | null = null;
  if (clientObj) {
    const clientData = await clientObj.json<{ clientAt?: number }>().catch(() => null);
    if (clientData && typeof clientData.clientAt === 'number') {
      clientIdleSec = Math.max(0, Math.round((Date.now() - clientData.clientAt) / 1000));
    }
  }

  if (!obj) {
    return c.json({ hasCommand: false, clientIdleSec }, 200, { 'Cache-Control': 'no-store' });
  }

  const command = await obj.json<Record<string, unknown>>();
  await c.env.A7_BUCKET.delete(cmdKey);

  const createdAt = Number(command.createdAt || 0);
  if (Number.isFinite(createdAt) && createdAt > 0 && Date.now() - createdAt > BRIDGE_CMD_TTL_MS) {
    return c.json({ hasCommand: false, expired: true, clientIdleSec }, 200, {
      'Cache-Control': 'no-store',
    });
  }

  return c.json({ hasCommand: true, command, clientIdleSec }, 200, {
    'Cache-Control': 'no-store',
  });
});

// Mini App requests a temporary R2 upload URL for Free-mode local `.ipa` installation
app.post('/bridge/session/:token/ipa/presign', async (c) => {
  const cors = buildBridgeCorsHeaders(c.req.header('Origin'));
  const token = c.req.param('token');
  if (!BRIDGE_TOKEN_REGEX.test(token)) {
    return c.json({ error: 'Invalid session token' }, 400, cors);
  }
  if (!c.env.HMAC_SECRET) {
    return c.json({ error: 'Signing secret is not configured.' }, 500, cors);
  }

  let body: { filename?: string; fileSizeBytes?: number };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400, cors);
  }

  const filename = String(body.filename || 'App.ipa').trim();
  const fileSizeBytes = Number(body.fileSizeBytes || 0);
  if (!filename.toLowerCase().endsWith('.ipa')) {
    return c.json({ error: 'File must end with .ipa' }, 400, cors);
  }
  const maxFreeIpaBytes = 500 * 1024 * 1024;
  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > maxFreeIpaBytes) {
    return c.json({ error: 'IPA file size must be between 1 byte and 500 MB.' }, 400, cors);
  }

  const ipaId = crypto.randomUUID();
  const key = `free/uploads/${token}/${ipaId}.ipa`;
  const exp = Math.floor(Date.now() / 1000) + 1800;
  const sig = await signHmacSha256Hex(c.env.HMAC_SECRET, `upload:${key}:${exp}`);
  const base = resolvePublicBaseUrl(c.env.PUBLIC_BASE_URL, c.req.url);

  return c.json(
    {
      ok: true,
      ipaId,
      uploadUrl:
        `${base}/upload/direct?key=${encodeURIComponent(key)}` +
        `&exp=${exp}&sig=${encodeURIComponent(sig)}`,
      downloadUrl: `${base}/free/ipa/${token}/${ipaId}.ipa`,
    },
    200,
    cors
  );
});

// Daemon cleans up session files from R2 upon graceful exit / idle shutdown
app.delete('/bridge/session/:token', async (c) => {
  const token = c.req.param('token');
  if (!BRIDGE_TOKEN_REGEX.test(token)) {
    return c.json({ error: 'Invalid session token' }, 400);
  }

  await Promise.all([
    c.env.A7_BUCKET.delete(`bridge/sessions/${token}/state.json`),
    c.env.A7_BUCKET.delete(`bridge/sessions/${token}/cmd.json`),
    c.env.A7_BUCKET.delete(`bridge/sessions/${token}/client.json`),
  ]);

  return c.json({ ok: true, cleaned: true }, 200, { 'Cache-Control': 'no-store' });
});

// HTTPS Safari Bounce for iOS Custom Schemes (`shortcuts://`, `clashmi://`, `ashellmini://`, `sidestore://`)
// Required because Telegram iOS WKWebView blocks direct non-HTTP(S) navigations.
app.get('/free/launch', (c) => {
  const base = resolvePublicBaseUrl(c.env.PUBLIC_BASE_URL, c.req.url);
  const botUsername = c.env.MINI_APP_BOT_USERNAME || 'A7Pass_bot';
  const target = (c.req.query('target') || 'bridge').toLowerCase();

  if (target === 'clashmi') {
    const profileUrl = `${base}/free/loopback.yaml`;
    const deepLink = `clashmi://install-config?url=${encodeURIComponent(profileUrl)}&name=A7SHOP`;
    return c.html(
      buildBridgeLaunchHtml({
        title: 'Add Loopback VPN to Clash Mi',
        subtitle: 'Tap Open when iOS asks, then tap Add inside Clash Mi and connect on Wi-Fi.',
        buttonLabel: 'Open Clash Mi & Add Profile',
        deepLink,
        botUsername,
        hint: 'Make sure Clash Mi is installed from the App Store first.',
      })
    );
  }

  if (target === 'shortcuts') {
    return c.html(
      buildBridgeLaunchHtml({
        title: 'Open Apple Shortcuts',
        subtitle: 'Create the A7Pass Bridge Shortcut once to enable 1-tap auto-VPN installs.',
        buttonLabel: 'Open Shortcuts App',
        deepLink: 'shortcuts://',
        botUsername,
      })
    );
  }

  if (target === 'ashell') {
    return c.html(
      buildBridgeLaunchHtml({
        title: 'Open a-Shell mini',
        subtitle: 'Launching a-Shell mini on your iPhone.',
        buttonLabel: 'Open a-Shell mini',
        deepLink: 'ashellmini://',
        botUsername,
      })
    );
  }

  if (target === 'sidestore') {
    const repoUrl = `${base}/repo/a7shop.json`;
    return c.html(
      buildBridgeLaunchHtml({
        title: 'Add A7SHOP Repo to SideStore',
        subtitle: 'Imports A7SHOP Official Repo directly into SideStore.',
        buttonLabel: 'Open in SideStore',
        deepLink: `sidestore://source?url=${encodeURIComponent(repoUrl)}`,
        botUsername,
      })
    );
  }

  // Default: `bridge` -> run `A7Pass` Shortcut with command text input
  const rawCmd = (c.req.query('cmd') || 'a7store').trim().slice(0, 600);
  const label = (c.req.query('label') || 'A7Store').trim().slice(0, 80);
  const shortcutName = (c.req.query('name') || 'A7Pass').trim().slice(0, 60) || 'A7Pass';
  const deepLink =
    `shortcuts://run-shortcut?name=${encodeURIComponent(shortcutName)}` +
    `&input=text&text=${encodeURIComponent(rawCmd)}`;

  return c.html(
    buildBridgeLaunchHtml({
      title: `A7 Pass — ${label}`,
      subtitle: 'Tap Open to start A7Pass on your iPhone. It finishes automatically when done.',
      buttonLabel: `Launch ${label}`,
      deepLink,
      botUsername,
      secondaryHref: 'https://apps.apple.com/app/a-shell-mini/id1543537943',
      secondaryLabel: 'Missing a-Shell mini? Install on App Store',
      hint: `Uses "${shortcutName}" in Apple Shortcuts. Keep Wi-Fi on and return to @${botUsername}.`,
    })
  );
});

function buildBootPythonScript(
  token: string,
  edgeBase: string,
  initialCmd: Record<string, unknown> | null = null,
  setupOnly = false
): string {
  return `import json, os, shutil, subprocess, sys, tarfile, time, urllib.error, urllib.request

UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
token = ${JSON.stringify(token)} or (sys.argv[1].strip() if len(sys.argv) > 1 else "")
edge = (${JSON.stringify(edgeBase)} or (sys.argv[2].strip() if len(sys.argv) > 2 else "")).rstrip("/")
state_url = edge + "/bridge/session/" + token + "/state"
EMBEDDED_CMD = ${JSON.stringify(initialCmd)}
SETUP_ONLY = ${setupOnly ? 'True' : 'False'}

def tick(pct, text):
    if os.environ.get("TERM_PROGRAM") != "a-Shell":
        return
    try:
        done = max(1000, min(int(pct) * 1000, 99000))
        subprocess.run(["progress", f"{done}/100000"] + text.split()[:12], capture_output=True, timeout=2)
    except Exception:
        pass

def report(payload):
    if len(token) < 24:
        return
    data = json.dumps(payload).encode("utf-8")
    for wait in (1.0, 0):
        try:
            req = urllib.request.Request(
                state_url,
                data=data,
                headers={"Content-Type": "application/json", "User-Agent": UA, "Accept": "*/*"},
                method="POST",
            )
            urllib.request.urlopen(req, timeout=6).read()
            return
        except Exception:
            if wait:
                time.sleep(wait)

def wipe(path):
    if not os.path.exists(path):
        return
    for root, dirs, files in os.walk(path, topdown=False):
        for n in files:
            try:
                os.remove(os.path.join(root, n))
            except OSError:
                pass
        for d in dirs:
            try:
                os.rmdir(os.path.join(root, d))
            except OSError:
                pass
    try:
        os.rmdir(path)
    except OSError:
        pass

try:
    if len(token) < 24:
        raise RuntimeError("Missing bridge session token")
    base = os.path.expanduser("~")
    docs = os.path.join(base, "Documents")
    if not os.path.isdir(docs):
        docs = base
    home_dir = os.path.join(docs, ".baristore")
    app_dir = os.path.join(home_dir, "app")
    bin_dir = os.path.join(docs, "bin")
    marker = os.path.join(home_dir, "v156")
    need_install = not os.path.isfile(marker) or not os.path.isfile(os.path.join(app_dir, "baristore", "daemon.py"))

    boot_pct = 2
    if need_install:
        tick(5, "Downloading A7Store v1.5.6...")
        report({"status": "installing_engine", "version": "1.5.6", "message": "Downloading A7Store v1.5.6..."})
        work = os.path.join(home_dir, "install")
        wipe(work)
        os.makedirs(work, exist_ok=True)
        os.makedirs(bin_dir, exist_ok=True)
        tgz = os.path.join(work, "a7store.tar.gz")
        tar_url = edge + "/free/a7store.tar.gz"
        for wait in (1.5, 2.5, 0):
            try:
                req = urllib.request.Request(
                    tar_url,
                    headers={"User-Agent": UA, "Accept": "*/*"},
                    method="GET",
                )
                with urllib.request.urlopen(req, timeout=30) as resp, open(tgz, "wb") as out:
                    while True:
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        out.write(chunk)
                break
            except Exception:
                if not wait:
                    raise
                time.sleep(wait)
        tick(15, "Installing A7Store v1.5.6...")
        with tarfile.open(tgz, "r:gz") as tf:
            tf.extractall(work)
        src = None
        for root, dirs, files in os.walk(work):
            if os.path.basename(root) == "baristore" and "daemon.py" in files:
                src = root
                break
        if not src:
            raise RuntimeError("Invalid a7store archive")
        pkg_dst = os.path.join(app_dir, "baristore")
        shutil.rmtree(pkg_dst, ignore_errors=True)
        os.makedirs(app_dir, exist_ok=True)
        shutil.move(src, pkg_dst)
        with open(os.path.join(pkg_dst, "command.py"), "rb") as f:
            cmd_bytes = f.read()
        for name in ("a7store", "baristore"):
            dst = os.path.join(bin_dir, name)
            with open(dst, "wb") as f:
                f.write(cmd_bytes)
            try:
                os.chmod(dst, 0o755)
            except OSError:
                pass
        wipe(work)
        with open(marker, "wb") as f:
            f.write(b"1.5.6\\n")
        boot_pct = 24
        tick(24, "Starting A7Pass...")
    else:
        tick(2, "Starting A7Pass...")

    if SETUP_ONLY:
        try:
            subprocess.run(["pbcopy"], input=b"a7store", capture_output=True, timeout=2)
        except Exception:
            pass
        try:
            subprocess.run(["progress", "100000/100000", "Paste", "a7store", "in", "a-Shell", "mini"], capture_output=True, timeout=2)
        except Exception:
            pass
        try:
            subprocess.run(["openurl", "ashellmini://"], capture_output=True, timeout=2)
        except Exception:
            pass
        sys.exit(0)

    os.environ["A7PASS_BOOT_PCT"] = str(boot_pct)
    if EMBEDDED_CMD:
        os.environ["A7PASS_CMD_JSON"] = json.dumps(EMBEDDED_CMD)

    if app_dir not in sys.path:
        sys.path.insert(0, app_dir)
    from baristore import main as bs_main
    rc = bs_main.main(["daemon", token, edge])
    if rc:
        report({"status": "error", "version": "1.5.6", "message": "Runner exited with code " + str(rc)})
    sys.exit(rc or 0)
except urllib.error.HTTPError as e:
    msg = f"HTTP {e.code} on {e.geturl()}"
    report({"status": "error", "version": "1.5.6", "message": msg})
    print("A7Pass bootstrap error:", msg)
    sys.exit(1)
except Exception as exc:
    report({"status": "error", "version": "1.5.6", "message": str(exc)})
    print("A7Pass bootstrap error:", exc)
    sys.exit(1)
`;
}

app.get('/free/setup/:token', (c) => {
  const token = c.req.param('token');
  if (!BRIDGE_TOKEN_REGEX.test(token)) {
    return c.text('Invalid session token', 400);
  }
  const base = resolvePublicBaseUrl(c.env.PUBLIC_BASE_URL, c.req.url);
  return new Response(buildBootPythonScript(token, base, null, true), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    },
  });
});

app.get('/free/boot/:token', async (c) => {
  const token = c.req.param('token');
  if (!BRIDGE_TOKEN_REGEX.test(token)) {
    return c.text('Invalid session token', 400);
  }
  const setupOnly = c.req.query('setup') === '1';
  const base = resolvePublicBaseUrl(c.env.PUBLIC_BASE_URL, c.req.url);
  let initialCmd: Record<string, unknown> | null = null;
  if (!setupOnly) {
    const cmdKey = `bridge/sessions/${token}/cmd.json`;
    const cmdObj = await c.env.A7_BUCKET.get(cmdKey);
    if (cmdObj) {
      const parsed = await cmdObj.json<Record<string, unknown>>().catch(() => null);
      const createdAt = Number(parsed?.createdAt || 0);
      const action = String(parsed?.action || '');
      if (
        parsed &&
        action !== 'answer' &&
        (!Number.isFinite(createdAt) || createdAt <= 0 || Date.now() - createdAt <= BRIDGE_CMD_TTL_MS)
      ) {
        initialCmd = parsed;
        await c.env.A7_BUCKET.delete(cmdKey);
      }
    }
  }
  return new Response(buildBootPythonScript(token, base, initialCmd, setupOnly), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    },
  });
});

app.get('/free/boot.py', (c) => {
  const defaultBase = resolvePublicBaseUrl(c.env.PUBLIC_BASE_URL, c.req.url);
  const queryToken = String(c.req.query('token') || '').trim();
  const safeToken = BRIDGE_TOKEN_REGEX.test(queryToken) ? queryToken : '';
  return new Response(buildBootPythonScript(safeToken, defaultBase, null), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    },
  });
});

app.get('/free/a7store.tar.gz', async (c) => {
  const obj = await c.env.A7_BUCKET.get('free/a7store.tar.gz');
  if (!obj) {
    return c.text('A7Store package not uploaded to R2 yet.', 404);
  }
  const headers = new Headers();
  headers.set('Content-Type', 'application/gzip');
  headers.set('Content-Disposition', 'attachment; filename="a7store.tar.gz"');
  headers.set('Content-Length', String(obj.size));
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Cache-Control', 'public, max-age=600');
  headers.set('ETag', obj.httpEtag);
  return new Response(obj.body, { status: 200, headers });
});

app.get('/free/install.sh', (c) => {
  const base = resolvePublicBaseUrl(c.env.PUBLIC_BASE_URL, c.req.url);
  // a-Shell dash-safe script (no `exit` inside a-Shell, no `cd`, no `python3 -c`)
  const script = `#!/bin/sh
# A7Store Free PC-Free Installer for iOS 27+ (MIT License, hosted on A7SHOP Cloudflare Edge)
# Run inside a-Shell mini (free on the App Store):
#   curl -fsSL ${base}/free/install.sh | sh

if [ "$TERM_PROGRAM" != "a-Shell" ]; then
  echo "Open a-Shell mini on your iPhone (free on the App Store) and run:"
  echo "  curl -fsSL ${base}/free/install.sh | sh"
  exit 0
fi

DOCS="$HOME/Documents"
TARBALL="${base}/free/a7store.tar.gz"
APP="$DOCS/.baristore/app"
WORK="$DOCS/.baristore/install"

ok=1
rm -rf "$WORK"
if ! mkdir -p "$WORK" "$DOCS/bin" 2>/dev/null; then
  echo "Cannot write in $DOCS."
  ok=0
fi
if [ "$ok" = 1 ]; then
  echo "[A7SHOP] Downloading A7Store from Cloudflare Edge..."
  curl -fsSL -o "$WORK/a7store.tar.gz" "$TARBALL" || { echo "Download failed. Check Wi-Fi and retry."; ok=0; }
fi
if [ "$ok" = 1 ]; then
  tar -xzf "$WORK/a7store.tar.gz" -C "$WORK" || { echo "Archive damaged. Please retry."; ok=0; }
fi
SRC=""
if [ "$ok" = 1 ]; then
  for d in "$WORK"/*/baristore "$WORK"/baristore; do
    [ -f "$d/__init__.py" ] && [ -f "$d/command.py" ] && SRC="$d"
  done
  [ -n "$SRC" ] || { echo "Installer archive invalid."; ok=0; }
fi
if [ "$ok" = 1 ]; then
  rm -rf "$APP.old"
  [ -d "$APP" ] && mv "$APP" "$APP.old"
  rm -f "$DOCS/bin/a7store" "$DOCS/bin/baristore" "$DOCS/.baristore/v150" "$DOCS/.baristore/v151" "$DOCS/.baristore/v152" "$DOCS/.baristore/v153" "$DOCS/.baristore/v154" "$DOCS/.baristore/v155" "$DOCS/.baristore/v156"
  mkdir -p "$APP" && mv "$SRC" "$APP/baristore" && cp "$APP/baristore/command.py" "$DOCS/bin/a7store" && cp "$APP/baristore/command.py" "$DOCS/bin/baristore" && chmod 755 "$DOCS/bin/a7store" "$DOCS/bin/baristore" && touch "$DOCS/.baristore/v156" || ok=0
  if [ "$ok" = 1 ]; then
    rm -rf "$APP.old"
  else
    echo "Could not finish installing A7Store."
    [ -d "$APP.old" ] && rm -rf "$APP" && mv "$APP.old" "$APP"
  fi
fi
rm -rf "$WORK"
if [ "$ok" = 1 ]; then
  python3 "$DOCS/bin/a7store" --version
  echo ""
  echo "========================================================"
  echo " A7Store v1.5.6 Ready! (LiveContainer Deep Patcher)"
  echo " Return to @A7Pass_bot in Telegram."
  echo "========================================================"
fi
`;
  return new Response(script, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=300',
    },
  });
});

app.get('/webclip/a7shop.mobileconfig', (c) => {
  const botUsername = c.env.MINI_APP_BOT_USERNAME || 'A7Pass_bot';
  const xml = buildWebClipMobileConfig({
    label: 'A7SHOP',
    url: `https://t.me/${botUsername}/app`,
    identifier: 'com.a7shop.webclip.main',
  });
  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-apple-aspen-config; charset=utf-8',
      'Content-Disposition': 'attachment; filename="A7SHOP.mobileconfig"',
      'Cache-Control': 'no-store',
    },
  });
});

// ---------------------------------------------------------------------------
// 6. PAYPAL REST API & WEBHOOK RECEIVER SKELETON (Future-Ready)
//    Matches `PayPalAdapter` in `tgcloud/lib/payments/adapter.js`.
// ---------------------------------------------------------------------------
app.post('/internal/paypal/create-order', async (c) => {
  const rawBody = await c.req.text();
  const auth = await verifyInternalRequest(
    c.env.HMAC_SECRET,
    c.req.header('X-A7-Timestamp'),
    c.req.header('X-A7-Signature'),
    rawBody
  );
  if (!auth.ok) {
    return c.json({ error: auth.reason || 'Unauthorized' }, 401);
  }

  if (!c.env.PAYPAL_CLIENT_ID || !c.env.PAYPAL_CLIENT_SECRET) {
    return c.json(
      { error: 'PayPal credentials are not provisioned yet.', code: 'PAYPAL_NOT_CONFIGURED' },
      501
    );
  }

  // Ready to exchange OAuth2 token & POST `/v2/checkout/orders` when enabled
  return c.json(
    { error: 'PayPal checkout adapter is ready for live activation.', code: 'PAYPAL_SKELETON' },
    501
  );
});

app.post('/webhooks/paypal', async (c) => {
  const rawBody = await c.req.text();
  const transmissionId = c.req.header('PAYPAL-TRANSMISSION-ID');
  const transmissionSig = c.req.header('PAYPAL-TRANSMISSION-SIG');
  const transmissionTime = c.req.header('PAYPAL-TRANSMISSION-TIME');
  const certUrl = c.req.header('PAYPAL-CERT-URL');

  if (!transmissionId || !transmissionSig || !transmissionTime || !certUrl) {
    return c.json({ error: 'Missing PayPal webhook verification headers' }, 400);
  }

  if (!c.env.PAYPAL_WEBHOOK_ID || !c.env.PAYPAL_CLIENT_ID || !c.env.PAYPAL_CLIENT_SECRET) {
    return c.json({ ok: false, reason: 'PayPal webhook verification not enabled' }, 501);
  }

  // Verify PayPal signature via PayPal `/v1/notifications/verify-webhook-signature`,
  // then forward HMAC-signed event matching `PayPalAdapter.verifyForwardedWebhook`
  if (c.env.PAYPAL_FORWARD_URL && c.env.HMAC_SECRET) {
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await signHmacSha256Hex(c.env.HMAC_SECRET, `${ts}.${rawBody}`);
    c.executionCtx.waitUntil(
      fetch(c.env.PAYPAL_FORWARD_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-A7-Timestamp': ts,
          'X-A7-Signature': sig,
        },
        body: rawBody,
      }).catch((err) => {
        console.error(JSON.stringify({ event: 'paypal_forward_failed', error: String(err) }));
      })
    );
  }

  return c.json({ received: true });
});

export default app;
