/**
 * A7SHOP — Personal Cert Vault AES-256-GCM Encryption (`tgcloud/lib/vault-crypto.js`)
 *
 * Pure Modern JS + Web Standard SubtleCrypto ONLY.
 * Encrypts BYOC `.p12` passwords before persisting in SQLite `user_certificates`.
 */

import { KV_KEYS, getSetting } from './config.js';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Derive a 256-bit AES-GCM CryptoKey from the platform HMAC secret in KV.
 * @returns {Promise<CryptoKey>}
 */
async function getVaultAesKey() {
  const secret = await getSetting(KV_KEYS.HMAC_SECRET, null);
  if (!secret || typeof secret !== 'string' || secret.length < 32) {
    throw new Error('Vault encryption requires HMAC_SECRET configured in KV');
  }
  const keyMaterial = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(`a7shop:vault:aes-gcm:v1:${secret}`)
  );
  return crypto.subtle.importKey('raw', keyMaterial, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

/**
 * Encrypt plaintext string to `v1:<ivBase64>:<cipherBase64>`.
 * @param {string} plaintext
 * @returns {Promise<string>}
 */
export async function encryptVaultSecret(plaintext) {
  const key = await getVaultAesKey();
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    textEncoder.encode(String(plaintext ?? ''))
  );
  return `v1:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`;
}

/**
 * Decrypt `v1:<ivBase64>:<cipherBase64>` back to plaintext.
 * @param {string} encoded
 * @returns {Promise<string>}
 */
export async function decryptVaultSecret(encoded) {
  const parts = String(encoded || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    throw new Error('Unsupported vault ciphertext format');
  }
  const key = await getVaultAesKey();
  const iv = base64ToBytes(parts[1]);
  const cipher = base64ToBytes(parts[2]);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
  return textDecoder.decode(plainBuf);
}

/** @param {Uint8Array} bytes */
function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/** @param {string} b64 */
function base64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
