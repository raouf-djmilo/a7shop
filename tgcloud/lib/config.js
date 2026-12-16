/**
 * A7SHOP — Runtime Config, Secrets & Crypto Utilities (`tgcloud/lib/config.js`)
 *
 * Pure Modern JS + Web Standard APIs ONLY (`crypto.subtle`, `TextEncoder`) + `sdk/kv`, `sdk/cache`.
 * Zero hardcoded secrets — store runtime config in persistent `kv` via admin bootstrap / CLI `tgcloud run`.
 */

import { kv, cache } from 'sdk';

export const KV_KEYS = Object.freeze({
  ADMIN_IDS: 'config:admin_ids',               // number[]
  MINI_APP_URL: 'config:mini_app_url',         // string (https://app<id>.tgcloud.ai/)
  EDGE_WORKER_URL: 'config:edge_worker_url',   // string (https://...)
  SIGNING_ENGINE_URL: 'config:signing_url',    // string (https://...)
  HMAC_SECRET: 'config:hmac_secret',           // string (32+ random bytes hex)
  MAINTENANCE_MODE: 'config:maintenance',      // boolean
  PAYPAL_ENABLED: 'config:paypal_enabled',     // boolean
  SUPPLIER_SETTINGS: 'config:suppliers',       // Record<string, { enabled, endpoint }>
  CERT_PROVIDERS: 'config:cert_providers',     // { active: 'reseller' | 'asc', reseller?: {...}, asc?: { accounts: [...] } }
  CURATED_REPOS: 'config:curated_repos',       // Array<{ name, url, description }>
  REFERRAL_THRESHOLD: 'config:ref_threshold',  // number (default 10 qualified invites = 1 free cert voucher)
  A7PASS_SHORTCUT_URL: 'config:a7pass_shortcut_url', // string (https://www.icloud.com/shortcuts/...)
});

export const CACHE_KEYS = Object.freeze({
  CATALOG_ACTIVE: 'catalog:active:v1',
  ADMIN_IDS_HOT: 'config:admin_ids:hot',
});

const textEncoder = new TextEncoder();

/**
 * Compute lowercase hex SHA-256 digest using Web Standard SubtleCrypto.
 * @param {string} input
 * @returns {Promise<string>}
 */
export async function sha256Hex(input) {
  const bytes = textEncoder.encode(String(input));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Compute HMAC-SHA256 hex signature for authenticating service-to-service webhooks
 * between Telegram Serverless, Cloudflare Edge Worker, and Rust Signing Engine.
 * @param {string} secret
 * @param {string} message
 * @returns {Promise<string>}
 */
export async function signHmacSha256(secret, message) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('HMAC secret is not configured');
  }
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

/**
 * Constant-time verification of an HMAC-SHA256 hex signature.
 * @param {string} secret
 * @param {string} message
 * @param {string} providedHex
 * @returns {Promise<boolean>}
 */
export async function verifyHmacSha256(secret, message, providedHex) {
  if (typeof providedHex !== 'string' || !providedHex) return false;
  const expected = await signHmacSha256(secret, message);
  if (expected.length !== providedHex.length) return false;

  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ providedHex.toLowerCase().charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Generate cryptographically strong random hex string.
 * @param {number} byteLength
 * @returns {string}
 */
export function randomHex(byteLength = 16) {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

/**
 * Generate RFC 4122 v4 UUID using Web Crypto API.
 * @returns {string}
 */
export function generateUuid() {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = bytesToHex(b);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Generate human-readable unique order code (e.g. A7-261215-9F3A2B).
 * @returns {string}
 */
export function generateOrderCode() {
  const now = new Date();
  const yy = String(now.getUTCFullYear()).slice(-2);
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  return `A7-${yy}${mm}${dd}-${randomHex(3).toUpperCase()}`;
}

/**
 * Retrieve whitelisted Admin Telegram IDs from hot cache / persistent KV.
 * @returns {Promise<number[]>}
 */
export async function getAdminTelegramIds() {
  const cached = await cache.get(CACHE_KEYS.ADMIN_IDS_HOT);
  if (Array.isArray(cached)) return cached;

  const stored = await kv.get(KV_KEYS.ADMIN_IDS);
  const ids = Array.isArray(stored)
    ? stored.map((id) => Number(id)).filter((n) => Number.isSafeInteger(n) && n > 0)
    : [];

  await cache.set(CACHE_KEYS.ADMIN_IDS_HOT, ids, { ttl: 120 });
  return ids;
}

/**
 * Read a platform runtime setting from KV with optional default.
 * @template T
 * @param {string} key
 * @param {T} fallback
 * @returns {Promise<T>}
 */
export async function getSetting(key, fallback = null) {
  const val = await kv.get(key);
  return val === null ? fallback : val;
}

/**
 * Purge cached catalog whenever products or inventory change.
 */
export async function invalidateCatalogCache() {
  await cache.delete(CACHE_KEYS.CATALOG_ACTIVE);
}

/**
 * Pure-JS HTTPS URL validator & hostname parser (safe in V8 isolates without global `URL`).
 * Rejects non-HTTPS schemes and localhost / private LAN hosts to prevent SSRF.
 *
 * @param {string} raw
 * @returns {{ ok: true, url: string, hostname: string, pathname: string } | { ok: false, reason: string }}
 */
export function parseSafeHttpsUrl(raw) {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/^https:\/\/([a-z0-9.-]+)(?::(\d{1,5}))?(\/[^\s]*)?$/i);
  if (!match) {
    return { ok: false, reason: 'URL must be a valid https:// address.' };
  }

  const hostname = match[1].toLowerCase();
  const pathname = match[3] || '/';

  if (
    !hostname.includes('.') ||
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.startsWith('127.') ||
    hostname.startsWith('10.') ||
    hostname.startsWith('192.168.') ||
    hostname.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname)
  ) {
    return { ok: false, reason: 'Private or local network URLs are not allowed.' };
  }

  return { ok: true, url: trimmed, hostname, pathname };
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}
