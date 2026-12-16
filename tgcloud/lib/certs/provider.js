/**
 * A7SHOP — Multi-Vendor Wholesale Certificate Router & Quality Gate (`tgcloud/lib/certs/provider.js`)
 *
 * 100% Pure Modern JS + Web Standard SubtleCrypto + `sdk/db`, `sdk/fetch`, `sdk/kv`.
 * Uses `parseSafeHttpsUrl` (no global URL constructor in Telegram V8 isolate).
 *
 * Architecture:
 * 1. `GenericWholesaleResellerAdapter`: Configurable REST wholesale API adapter supporting
 *    custom field mapping, UDID submission, order polling, balance checks, and warranty claims.
 * 2. `AppStoreConnectCertProvider`: Direct Apple Developer Portal `.p8` ES256 JWT adapter with
 *    multi-account 100-device slot load balancing.
 * 3. `MultiVendorCertRouter`: Queries `cert_suppliers` by `priority ASC` with automatic failover.
 * 4. `verifyAndIngestCertificate`: Calls Rust Signing Engine `POST /v1/certs/verify-and-ingest`
 *    (live Apple OCSP `Good` check + SHA-1 match + UDID membership check) before saving into
 *    the user's encrypted Personal Vault (`user_certificates`).
 */

import { api, db, fetch, kv } from 'sdk';
import { asc, eq } from 'sdk/db';
import { certOrders, certSuppliers, userCertificates, users } from '../../schema.js';
import {
  KV_KEYS,
  getSetting,
  parseSafeHttpsUrl,
  signHmacSha256,
} from '../config.js';
import { decryptVaultSecret, encryptVaultSecret } from '../vault-crypto.js';

const encoder = new TextEncoder();

/**
 * Default REST configuration for generic wholesale certificate suppliers.
 * Every path and JSON field name can be overridden per supplier via `tierMappingJson`.
 */
const DEFAULT_REST_CONFIG = Object.freeze({
  submitPath: '/v1/certificates/order',
  statusPath: '/v1/certificates/status/{orderId}',
  balancePath: '/v1/account/balance',
  warrantyPath: '/v1/certificates/replace',
  authHeader: 'Authorization',
  authPrefix: 'Bearer ',
  tiers: {
    basic: 'standard_72h',
    vip: 'instant_vip',
  },
  fields: {
    udid: 'udid',
    tier: 'tier',
    deviceName: 'deviceName',
    reference: 'reference',
    orderId: 'orderId',
    status: 'status',
    p12Base64: 'p12Base64',
    p12Url: 'p12Url',
    provBase64: 'mobileprovisionBase64',
    provUrl: 'mobileprovisionUrl',
    password: 'p12Password',
  },
});

function mergeRestConfig(rawMapping) {
  const m = rawMapping && typeof rawMapping === 'object' ? rawMapping : {};
  return {
    ...DEFAULT_REST_CONFIG,
    ...m,
    tiers: { ...DEFAULT_REST_CONFIG.tiers, ...(m.tiers || {}) },
    fields: { ...DEFAULT_REST_CONFIG.fields, ...(m.fields || {}) },
  };
}

/**
 * 1. Configurable Generic REST Wholesale Reseller Adapter
 */
export class GenericWholesaleResellerAdapter {
  /**
   * @param {{ id: number, name: string, baseUrl: string, apiKey: string, tierMappingJson?: object }} supplier
   */
  constructor(supplier) {
    this.id = supplier.id;
    this.name = supplier.name;
    this.baseUrl = String(supplier.baseUrl || '').replace(/\/+$/, '');
    this.apiKey = String(supplier.apiKey || '');
    this.cfg = mergeRestConfig(supplier.tierMappingJson);
  }

  buildHeaders() {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      [this.cfg.authHeader]: `${this.cfg.authPrefix}${this.apiKey}`,
    };
  }

  async checkBalance() {
    const target = `${this.baseUrl}${this.cfg.balancePath}`;
    const check = parseSafeHttpsUrl(target);
    if (!check.ok) throw new Error(check.reason);

    const res = await fetch(check.url, {
      method: 'GET',
      headers: this.buildHeaders(),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} checking supplier balance`);
    }
    const data = await res.json().catch(() => ({}));
    const bal =
      data.balance ?? data.credits ?? data.available_balance ?? data.data?.balance ?? 'Connected';
    return String(bal);
  }

  async submitUdidOrder({ telegramId, udid, deviceModel, tier, orderCode }) {
    const target = `${this.baseUrl}${this.cfg.submitPath}`;
    const check = parseSafeHttpsUrl(target);
    if (!check.ok) throw new Error(check.reason);

    const f = this.cfg.fields;
    const mappedTier = this.cfg.tiers[tier] || tier;
    const body = {
      [f.udid]: udid,
      [f.tier]: mappedTier,
      [f.deviceName]: deviceModel || `A7-${telegramId}`,
      [f.reference]: orderCode,
    };

    const res = await fetch(check.url, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`${this.name} submit failed (HTTP ${res.status}): ${txt.slice(0, 140)}`);
    }

    const data = await res.json();
    const supplierOrderId = String(
      data[f.orderId] || data.id || data.data?.id || orderCode
    );
    const rawStatus = String(data[f.status] || data.data?.status || 'processing').toLowerCase();
    const readyNow = rawStatus === 'active' || rawStatus === 'ready' || rawStatus === 'issued' || rawStatus === 'completed';

    return {
      supplierOrderId,
      status: readyNow ? 'verifying' : 'processing_72h',
      bundle: readyNow ? this.extractBundle(data) : null,
    };
  }

  async pollOrderStatus({ supplierOrderId, udid }) {
    const path = this.cfg.statusPath
      .replace('{orderId}', encodeURIComponent(supplierOrderId))
      .replace('{udid}', encodeURIComponent(udid));
    const target = `${this.baseUrl}${path}`;
    const check = parseSafeHttpsUrl(target);
    if (!check.ok) throw new Error(check.reason);

    const res = await fetch(check.url, {
      method: 'GET',
      headers: this.buildHeaders(),
    });
    if (!res.ok) {
      throw new Error(`${this.name} status poll failed (HTTP ${res.status})`);
    }

    const data = await res.json();
    const f = this.cfg.fields;
    const rawStatus = String(data[f.status] || data.data?.status || 'processing').toLowerCase();

    if (rawStatus === 'active' || rawStatus === 'ready' || rawStatus === 'issued' || rawStatus === 'completed') {
      return {
        status: 'verifying',
        bundle: this.extractBundle(data),
      };
    }
    if (rawStatus === 'failed' || rawStatus === 'rejected' || rawStatus === 'cancelled') {
      return {
        status: 'failed',
        error: String(data.error || data.message || 'Supplier rejected certificate order'),
      };
    }
    return { status: 'processing_72h' };
  }

  extractBundle(data) {
    const src = data?.data && typeof data.data === 'object' ? data.data : data;
    const f = this.cfg.fields;
    return {
      p12Base64: src[f.p12Base64] || src.p12 || null,
      p12Url: src[f.p12Url] || src.p12_url || null,
      mobileprovisionBase64: src[f.provBase64] || src.mobileprovision || null,
      mobileprovisionUrl: src[f.provUrl] || src.mobileprovision_url || null,
      p12Password: String(src[f.password] || src.password || ''),
      teamName: src.teamName || src.team_name || this.name,
    };
  }
}

/**
 * 2. Direct Apple App Store Connect `.p8` ES256 Provider (Multi-Account Slot Balancer)
 */
export class AppStoreConnectCertProvider {
  constructor(cfg = {}) {
    this.accounts = Array.isArray(cfg.accounts) ? cfg.accounts : [];
  }

  pickBalancedAccount() {
    return (
      this.accounts
        .filter((a) => a && a.enabled !== false && Number(a.usedSlots || 0) < Number(a.maxSlots || 100))
        .sort((a, b) => Number(a.usedSlots || 0) - Number(b.usedSlots || 0))[0] || null
    );
  }

  async submitUdidOrder({ telegramId, udid, deviceModel }) {
    const account = this.pickBalancedAccount();
    if (!account) {
      throw new Error('No Apple Developer account with available device slots (<100)');
    }

    const token = await createAppleAscJwt({
      issuerId: account.issuerId,
      keyId: account.keyId,
      privateKeyPkcs8Pem: account.privateKeyPkcs8Pem,
    });

    const res = await fetch('https://api.appstoreconnect.apple.com/v1/devices', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        data: {
          type: 'devices',
          attributes: {
            name: `${deviceModel || 'iPhone'} (${telegramId})`.slice(0, 50),
            platform: 'IOS',
            udid,
          },
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`Apple ASC device registration failed (HTTP ${res.status})`);
    }
    const json = await res.json();
    const deviceId = String(json?.data?.id || '');
    const appleStatus = String(json?.data?.attributes?.status || 'PROCESSING');

    return {
      supplierOrderId: `asc:${account.teamId}:${deviceId}`,
      status: appleStatus === 'ENABLED' ? 'verifying' : 'processing_72h',
      bundle: null,
    };
  }
}

/**
 * Instantiate the right adapter for a `cert_suppliers` DB row.
 */
export async function buildAdapterForSupplierRow(row) {
  const apiKey = await decryptVaultSecret(row.encryptedApiKey);
  if (row.adapterType === 'apple_asc_p8') {
    let parsed = {};
    try {
      parsed = JSON.parse(apiKey);
    } catch {
      parsed = row.tierMappingJson || {};
    }
    return new AppStoreConnectCertProvider(parsed);
  }
  return new GenericWholesaleResellerAdapter({
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    apiKey,
    tierMappingJson: row.tierMappingJson,
  });
}

/**
 * 3. Multi-Vendor Wholesale Router with Priority Failover
 * Submits a `cert_orders` record across active suppliers ordered by `priority ASC`.
 */
export async function submitCertOrderWithFailover(certOrder) {
  const suppliers = await db
    .select()
    .from(certSuppliers)
    .where(eq(certSuppliers.isActive, true))
    .orderBy(asc(certSuppliers.priority), asc(certSuppliers.id))
    .all();

  if (suppliers.length === 0) {
    await db
      .update(certOrders)
      .set({
        status: 'processing_72h',
        lastError: 'No active wholesale supplier configured — awaiting admin assignment',
        attempts: Number(certOrder.attempts || 0) + 1,
        lastCheckedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(certOrders.id, certOrder.id))
      .run();
    return { submitted: false, status: 'processing_72h', reason: 'NO_SUPPLIER' };
  }

  let lastErr = 'All wholesale suppliers failed';
  for (const sup of suppliers) {
    try {
      const adapter = await buildAdapterForSupplierRow(sup);
      const res = await adapter.submitUdidOrder({
        telegramId: certOrder.telegramId,
        udid: certOrder.udid,
        deviceModel: certOrder.deviceModel,
        tier: certOrder.tier,
        orderCode: certOrder.orderCode,
      });

      await db
        .update(certSuppliers)
        .set({ lastError: null, updatedAt: new Date() })
        .where(eq(certSuppliers.id, sup.id))
        .run();

      await db
        .update(certOrders)
        .set({
          supplierId: sup.id,
          supplierOrderId: res.supplierOrderId,
          status: res.status,
          attempts: Number(certOrder.attempts || 0) + 1,
          lastError: null,
          lastCheckedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(certOrders.id, certOrder.id))
        .run();

      // If supplier issued the cert instantaneously, run Rust Quality Gate immediately!
      if (res.status === 'verifying' && res.bundle) {
        return verifyAndDeliverCertOrder(certOrder, res.bundle);
      }

      return { submitted: true, status: res.status, supplierName: sup.name };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      await db
        .update(certSuppliers)
        .set({ lastError: lastErr.slice(0, 250), updatedAt: new Date() })
        .where(eq(certSuppliers.id, sup.id))
        .run();
    }
  }

  await db
    .update(certOrders)
    .set({
      status: 'failed',
      attempts: Number(certOrder.attempts || 0) + 1,
      lastError: lastErr.slice(0, 300),
      lastCheckedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(certOrders.id, certOrder.id))
    .run();

  return { submitted: false, status: 'failed', reason: lastErr };
}

/**
 * 4. Rust Quality Gate + Personal Vault Ingestion + Telegram Notification
 * Calls `POST /v1/certs/verify-and-ingest` on Rust Signing Engine to enforce:
 *   - Valid `.p12` password
 *   - SHA-1 match between `.p12` and `.mobileprovision`
 *   - User UDID present inside `ProvisionedDevices`
 *   - Live Apple OCSP status === `valid` (Good)
 */
export async function verifyAndDeliverCertOrder(certOrder, bundle) {
  const signingUrl = await getSetting(KV_KEYS.SIGNING_ENGINE_URL, null);
  const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);

  if (!signingUrl || !hmacSecret) {
    await db
      .update(certOrders)
      .set({
        status: 'verifying',
        lastError: 'Signing engine URL not configured for OCSP Quality Gate',
        lastCheckedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(certOrders.id, certOrder.id))
      .run();
    return { submitted: true, status: 'verifying', reason: 'SIGNING_ENGINE_NOT_CONFIGURED' };
  }

  const gatePayload = {
    telegramId: Number(certOrder.telegramId),
    expectedUdid: certOrder.udid,
    p12Base64: bundle.p12Base64 || null,
    p12Url: bundle.p12Url || null,
    mobileprovisionBase64: bundle.mobileprovisionBase64 || null,
    mobileprovisionUrl: bundle.mobileprovisionUrl || null,
    p12Password: bundle.p12Password || '',
  };

  const bodyText = JSON.stringify(gatePayload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signHmacSha256(hmacSecret, `${timestamp}.${bodyText}`);

  const res = await fetch(
    `${String(signingUrl).replace(/\/+$/, '')}/v1/certs/verify-and-ingest`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-A7-Timestamp': timestamp,
        'X-A7-Signature': signature,
      },
      body: bodyText,
    }
  );

  if (!res.ok) {
    let reason = `Quality Gate rejected certificate (HTTP ${res.status})`;
    try {
      const errJson = await res.json();
      if (errJson?.error) reason = String(errJson.error);
    } catch {
      // ignore
    }

    await db
      .update(certOrders)
      .set({
        status: 'failed',
        lastError: reason.slice(0, 300),
        lastCheckedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(certOrders.id, certOrder.id))
      .run();

    return { submitted: false, status: 'failed', reason };
  }

  const verified = await res.json();
  const encryptedP12Password = await encryptVaultSecret(bundle.p12Password || '');
  const now = new Date();
  const expiresAt = verified.expiresAt
    ? new Date(verified.expiresAt)
    : new Date(Date.now() + 365 * 86400 * 1000);

  await db
    .update(userCertificates)
    .set({ isDefault: false })
    .where(eq(userCertificates.telegramId, Number(certOrder.telegramId)))
    .run();

  await db
    .insert(userCertificates)
    .values({
      certUuid: String(verified.certUuid),
      telegramId: Number(certOrder.telegramId),
      label: String(verified.teamName || bundle.teamName || 'A7SHOP Official Cert').slice(0, 64),
      commonName: String(verified.commonName || verified.teamName || 'Apple Distribution'),
      teamId: String(verified.teamId || 'APPLE'),
      sha1Fingerprint: verified.sha1Fingerprint || null,
      p12R2Key: String(verified.p12Key),
      mobileprovisionR2Key: String(verified.provKey),
      encryptedP12Password,
      entitlements: Array.isArray(verified.entitlements) ? verified.entitlements : [],
      provisionedUdidCount: Number(verified.provisionedUdidCount || 1),
      udidMatched: true,
      ocspStatus: 'valid',
      expiresAt,
      lastCheckedAt: now,
      isDefault: true,
    })
    .run();

  await db
    .update(users)
    .set({
      activeCertTier: certOrder.tier,
      certStatus: 'active',
      certExpiresAt: expiresAt,
      updatedAt: now,
    })
    .where(eq(users.telegramId, Number(certOrder.telegramId)))
    .run();

  await db
    .update(certOrders)
    .set({
      status: 'issued',
      lastError: null,
      lastCheckedAt: now,
      updatedAt: now,
    })
    .where(eq(certOrders.id, certOrder.id))
    .run();

  const miniAppUrl = await getSetting(KV_KEYS.MINI_APP_URL, null);
  await api
    .sendMessage({
      chat_id: Number(certOrder.telegramId),
      parse_mode: 'HTML',
      text:
        `🎉 <b>Official iOS Certificate Ready!</b>\n\n` +
        `✅ <b>Apple OCSP Verified (Good)</b> &amp; matched to your iPhone UDID.\n` +
        `🛡 Saved automatically to your encrypted <b>Personal Vault</b>.\n\n` +
        `Open <b>iOS Signer</b> to sign and install any app Over-The-Air.`,
      ...(miniAppUrl
        ? {
            reply_markup: {
              inline_keyboard: [[{ text: '🚀 Open iOS Signer', web_app: { url: String(miniAppUrl) } }]],
            },
          }
        : {}),
    })
    .catch(() => {});

  return { submitted: true, status: 'issued', verified };
}

/**
 * Pure Web Standard SubtleCrypto ES256 JWT signer for Apple App Store Connect `.p8` keys.
 */
export async function createAppleAscJwt({ issuerId, keyId, privateKeyPkcs8Pem }) {
  const now = Math.floor(Date.now() / 1000);
  const headerB64 = base64UrlEncode(
    encoder.encode(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }))
  );
  const payloadB64 = base64UrlEncode(
    encoder.encode(
      JSON.stringify({
        iss: issuerId,
        iat: now,
        exp: now + 900,
        aud: 'appstoreconnect-v1',
      })
    )
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const pemBody = String(privateKeyPkcs8Pem)
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(pemBody);
  const pkcs8 = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) pkcs8[i] = binary.charCodeAt(i);

  const key = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    encoder.encode(signingInput)
  );

  return `${signingInput}.${base64UrlEncode(new Uint8Array(sigBuf))}`;
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
