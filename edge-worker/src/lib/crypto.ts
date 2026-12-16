/**
 * Web Crypto HMAC-SHA256 helpers matching `tgcloud/lib/config.js` and
 * `signing-engine/src/auth.rs` byte-for-byte.
 *
 * Signature input: `${timestamp}.${rawBody}` (or custom canonical string for GET queries).
 * Uses `crypto.subtle.timingSafeEqual` to eliminate timing side-channels.
 */

const encoder = new TextEncoder();

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().toLowerCase();
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) {
    return null;
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const input = typeof data === 'string' ? encoder.encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', input);
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Raw(
  keyBytes: Uint8Array | string,
  message: string
): Promise<Uint8Array> {
  const rawKey = typeof keyBytes === 'string' ? encoder.encode(keyBytes) : keyBytes;
  const key = await crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return new Uint8Array(sig);
}

export async function signHmacSha256Hex(secret: string, message: string): Promise<string> {
  const raw = await hmacSha256Raw(secret, message);
  return bytesToHex(raw);
}

/**
 * Constant-time HMAC-SHA256 hex verification.
 */
export async function verifyHmacSha256Hex(
  secret: string,
  message: string,
  providedHex: string | undefined | null
): Promise<boolean> {
  if (!secret || !providedHex) return false;
  const providedBytes = hexToBytes(providedHex);
  if (!providedBytes) return false;

  const expectedBytes = await hmacSha256Raw(secret, message);
  if (expectedBytes.byteLength !== providedBytes.byteLength) return false;

  return crypto.subtle.timingSafeEqual(expectedBytes, providedBytes);
}

/**
 * Verify standard A7SHOP internal request headers (`X-A7-Timestamp` + `X-A7-Signature`)
 * against a 5-minute replay window.
 */
export async function verifyInternalRequest(
  secret: string,
  timestampHeader: string | undefined,
  signatureHeader: string | undefined,
  rawBody: string
): Promise<{ ok: boolean; reason?: string }> {
  if (!secret) return { ok: false, reason: 'HMAC secret not configured' };
  if (!timestampHeader || !signatureHeader) {
    return { ok: false, reason: 'Missing X-A7-Timestamp or X-A7-Signature header' };
  }

  const ts = Number(timestampHeader);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) {
    return { ok: false, reason: 'Timestamp outside 300s replay window' };
  }

  const valid = await verifyHmacSha256Hex(secret, `${timestampHeader}.${rawBody}`, signatureHeader);
  return valid ? { ok: true } : { ok: false, reason: 'Invalid HMAC signature' };
}
