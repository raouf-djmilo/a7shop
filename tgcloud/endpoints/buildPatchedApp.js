/**
 * POST /api/buildPatchedApp
 * Orchestrates the Modular App Patcher Studio build for an authenticated user:
 * - `action: 'presignIcon'`: presigns a 2 MB PNG upload to R2 (`patcher/icons/<uuid>.png`)
 *   so custom icons (uploaded photo or rendered 512x512 logo) work for both Free A7Pass & Cloud OTA.
 * - `action: 'build'` (default):
 *   - Validates platform + Base IPA + selected tweaks (`.dylib`/`.deb`).
 *   - `installMode === 'cloud'`: signs via `signing-engine /v1/sign` using user's Vault cert
 *     with selected tweaks, custom App Name, custom Clone Bundle ID, and custom Icon.
 *   - `installMode === 'free'`:
 *     - If no tweaks are selected: returns short-lived HMAC-signed HTTPS URL to the Base IPA
 *       + customName / customIconUrl / cloneMode for on-device signing via A7Pass (`a7store v1.5.4`).
 *     - If tweaks ARE selected: calls `signing-engine /v1/patch` to inject tweaks into a patched
 *       IPA in R2, then returns the signed HTTPS URL for A7Pass (`a7store v1.5.4`).
 */

import { db, fetch, EndpointError } from 'sdk';
import { and, desc, eq, inArray } from 'sdk/db';
import {
  patcherPlatforms,
  patcherTweaks,
  signingJobs,
  userCertificates,
  users,
} from '../schema.js';
import { KV_KEYS, generateUuid, getSetting, signHmacSha256 } from '../lib/config.js';
import { decryptVaultSecret } from '../lib/vault-crypto.js';
import { requireTgUser, serializeSigningJob } from '../lib/serializers.js';
import { ensurePatcherPlatformsSeeded } from '../lib/patcher-defaults.js';

const MAX_ICON_BYTES = 4 * 1024 * 1024; // 4 MB PNG
const LIVECONTAINER_IPA_URL =
  'https://github.com/khanhduytran0/LiveContainer/releases/latest/download/LiveContainer.ipa';

function makeCloneBundleId(baseBundleId, slug) {
  const suffix = generateUuid().replace(/-/g, '').slice(0, 6);
  const cleanBase = String(baseBundleId || `com.a7pass.${slug}`)
    .replace(/[^a-zA-Z0-9.-]/g, '')
    .slice(0, 48);
  return `${cleanBase}.a7${suffix}`;
}

async function mintPatcherAssetUrl(edgeUrl, hmacSecret, r2Key, ttlSeconds = 1800) {
  const cleanEdge = String(edgeUrl).replace(/\/+$/, '');
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = await signHmacSha256(hmacSecret, `patcher:${r2Key}:${exp}`);
  return `${cleanEdge}/patcher/asset?key=${encodeURIComponent(r2Key)}&exp=${exp}&sig=${encodeURIComponent(sig)}`;
}

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const telegramId = Number(tgUser.id);
  const action = String(input?.action || 'build').trim();

  const [edgeUrl, hmacSecret] = await Promise.all([
    getSetting(KV_KEYS.EDGE_WORKER_URL, null),
    getSetting(KV_KEYS.HMAC_SECRET, null),
  ]);

  if (!edgeUrl || !hmacSecret) {
    throw new EndpointError('Edge R2 delivery service is not configured.', {
      code: 'EDGE_NOT_CONFIGURED',
    });
  }

  // 1. Optional Custom Icon Presign (512x512 PNG from user upload or PlatformIconPicker)
  if (action === 'presignIcon') {
    const fileSizeBytes = Number(input?.fileSizeBytes || 0);
    if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > MAX_ICON_BYTES) {
      throw new EndpointError('Custom icon PNG must be under 4 MB.', { code: 'INVALID_ICON_SIZE' });
    }
    const iconUuid = generateUuid();
    const r2Key = `patcher/icons/${iconUuid}.png`;
    const bodyText = JSON.stringify({
      jobUuid: iconUuid,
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
      throw new EndpointError('Could not prepare icon upload URL.', { code: 'ICON_PRESIGN_FAILED' });
    }
    const signed = await res.json();
    const uploadUrl = String(signed?.urls?.asset || '');
    if (!uploadUrl) {
      throw new EndpointError('Edge returned empty icon upload URL.', { code: 'ICON_PRESIGN_EMPTY' });
    }
    const iconUrl = await mintPatcherAssetUrl(edgeUrl, hmacSecret, r2Key, 3600);
    return { r2Key, uploadUrl, iconUrl };
  }

  // 2. Build Patched App
  await ensurePatcherPlatformsSeeded();

  const platformSlug = String(input?.platformSlug || '').trim().toLowerCase();
  const installMode = String(input?.installMode || 'free').trim().toLowerCase(); // 'free' | 'cloud'
  const cloneMode = input?.cloneMode !== false; // default true (side-by-side safe)
  const customAppName = String(input?.customAppName || '').trim().slice(0, 60) || null;
  const customIconR2Key = String(input?.customIconR2Key || '').trim() || null;
  const requestedTweakIds = Array.isArray(input?.tweakIds)
    ? input.tweakIds.map((v) => Number(v)).filter((n) => Number.isSafeInteger(n) && n > 0)
    : [];

  if (customIconR2Key && !customIconR2Key.startsWith('patcher/icons/')) {
    throw new EndpointError('Invalid custom icon reference.', { code: 'INVALID_ICON_KEY' });
  }

  const platform = await db
    .select()
    .from(patcherPlatforms)
    .where(eq(patcherPlatforms.slug, platformSlug))
    .get();

  if (!platform || !platform.isActive) {
    throw new EndpointError('Selected app platform is not available.', {
      code: 'PLATFORM_NOT_FOUND',
    });
  }

  if (!platform.baseIpaR2Key && !platform.baseIpaUrl) {
    throw new EndpointError(
      `${platform.name} base IPA has not been uploaded by the Admin yet. Upload it in Admin → App Mods first.`,
      { code: 'BASE_IPA_MISSING' }
    );
  }

  let selectedTweaks = [];
  if (requestedTweakIds.length > 0) {
    selectedTweaks = await db
      .select()
      .from(patcherTweaks)
      .where(
        and(
          eq(patcherTweaks.platformSlug, platformSlug),
          eq(patcherTweaks.isActive, true),
          inArray(patcherTweaks.id, requestedTweakIds.slice(0, 10))
        )
      )
      .all();
  }

  const tweakKeys = selectedTweaks.map((t) => t.tweakR2Key).filter(Boolean);
  const customIconUrl = customIconR2Key
    ? await mintPatcherAssetUrl(edgeUrl, hmacSecret, customIconR2Key, 3600)
    : null;

  // --- PATH 0: LIVECONTAINER DEEP ENGINE (house_arrest — Unlimited Apps + 2s Tweak Swap!) ---
  if (installMode === 'livecontainer') {
    const ipaUrl = platform.baseIpaR2Key
      ? await mintPatcherAssetUrl(edgeUrl, hmacSecret, platform.baseIpaR2Key, 1800)
      : String(platform.baseIpaUrl);

    const tweakUrls = await Promise.all(
      selectedTweaks.map(async (t) => ({
        url: await mintPatcherAssetUrl(edgeUrl, hmacSecret, t.tweakR2Key, 1800),
        filename: t.tweakFilename || `${t.slug}.dylib`,
      }))
    );

    const aliases = Array.isArray(platform.bundleAliases) && platform.bundleAliases.length
      ? platform.bundleAliases
      : [platform.bundleId];

    return {
      mode: 'livecontainer',
      platformSlug: platform.slug,
      bundleId: platform.bundleId,
      bundleAliases: aliases,
      displayName: customAppName || platform.name,
      ipaUrl,
      tweakUrls,
      customName: customAppName || '',
      customIconUrl: customIconUrl || '',
      liveContainerIpaUrl: LIVECONTAINER_IPA_URL,
      appliedTweaks: selectedTweaks.map((t) => t.name),
    };
  }

  // --- PATH A: FREE (No PC) via A7Pass (a7store v1.5.5) ---
  if (installMode === 'free') {
    let targetIpaUrl = '';

    if (tweakKeys.length === 0) {
      // Base IPA directly (may already be pre-patched by admin, or user is applying Name/Icon/Clone)
      targetIpaUrl = platform.baseIpaR2Key
        ? await mintPatcherAssetUrl(edgeUrl, hmacSecret, platform.baseIpaR2Key, 1800)
        : String(platform.baseIpaUrl);
    } else {
      // Inject selected .dylib / .deb tweaks server-side via signing-engine /v1/patch
      const signingUrl = await getSetting(KV_KEYS.SIGNING_ENGINE_URL, null);
      if (!signingUrl) {
        throw new EndpointError(
          'Cloud patcher engine is not configured. Deselect tweaks to install the Base IPA, or configure signingEngineUrl.',
          { code: 'SIGNING_ENGINE_NOT_CONFIGURED' }
        );
      }

      const patchUuid = generateUuid();
      const patchPayload = {
        jobUuid: patchUuid,
        ...(platform.baseIpaR2Key
          ? { inputIpaKey: platform.baseIpaR2Key }
          : { sourceIpaUrl: platform.baseIpaUrl }),
        tweakKeys,
        customAppName,
        customIconKey: customIconR2Key,
      };

      const bodyText = JSON.stringify(patchPayload);
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = await signHmacSha256(hmacSecret, `${timestamp}.${bodyText}`);

      const res = await fetch(`${String(signingUrl).replace(/\/+$/, '')}/v1/patch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-A7-Timestamp': timestamp,
          'X-A7-Signature': signature,
        },
        body: bodyText,
      });

      if (res.status === 404) {
        throw new EndpointError(
          'Tweak injection for Free (No PC) mode requires deploying the latest signing-engine update on Render. You can use Cloud OTA now or install without extra tweaks.',
          { code: 'PATCH_ENDPOINT_PENDING', status: 501 }
        );
      }

      if (!res.ok) {
        let errMsg = `Patching failed (HTTP ${res.status})`;
        try {
          const j = await res.json();
          if (j?.error) errMsg = String(j.error);
        } catch {
          // ignore
        }
        throw new EndpointError(errMsg, { code: 'PATCH_FAILED', status: res.status });
      }

      const patched = await res.json();
      const patchedKey = String(patched?.patchedIpaKey || '').trim();
      if (!patchedKey) {
        throw new EndpointError('Patcher engine returned empty IPA key.', {
          code: 'PATCH_EMPTY',
        });
      }
      targetIpaUrl = await mintPatcherAssetUrl(edgeUrl, hmacSecret, patchedKey, 1800);
    }

    return {
      mode: 'free',
      platformSlug: platform.slug,
      displayName: customAppName || platform.name,
      ipaUrl: targetIpaUrl,
      customName: customAppName || '',
      customIconUrl: customIconUrl || '',
      cloneMode,
      appliedTweaks: selectedTweaks.map((t) => t.name),
    };
  }

  // --- PATH B: CLOUD OTA (1-Year Cert via Vault + signing-engine /v1/sign) ---
  if (installMode === 'cloud') {
    const signingUrl = await getSetting(KV_KEYS.SIGNING_ENGINE_URL, null);
    if (!signingUrl) {
      throw new EndpointError('Cloud signing engine is not configured yet.', {
        code: 'SIGNING_ENGINE_NOT_CONFIGURED',
      });
    }

    // Resolve Vault certificate (explicit vaultCertId or user's latest active vault cert)
    const vaultCertId = Number(input?.vaultCertId || 0);
    let vaultRow = null;
    if (Number.isSafeInteger(vaultCertId) && vaultCertId > 0) {
      vaultRow = await db
        .select()
        .from(userCertificates)
        .where(
          and(
            eq(userCertificates.id, vaultCertId),
            eq(userCertificates.telegramId, telegramId),
            eq(userCertificates.isActive, true)
          )
        )
        .get();
    } else {
      vaultRow = await db
        .select()
        .from(userCertificates)
        .where(
          and(
            eq(userCertificates.telegramId, telegramId),
            eq(userCertificates.isActive, true)
          )
        )
        .orderBy(desc(userCertificates.id))
        .get();
    }

    if (!vaultRow) {
      throw new EndpointError(
        'No active 1-Year Certificate found in your Cert Vault. Add your certificate in Cloud OTA or switch to Free (No PC).',
        { code: 'NO_VAULT_CERT' }
      );
    }

    const userRow = await db
      .select({ udid: users.udid })
      .from(users)
      .where(eq(users.telegramId, telegramId))
      .get();

    const p12Password = await decryptVaultSecret(vaultRow.encryptedP12Password);
    const jobUuid = generateUuid();
    const customBundleId = cloneMode ? makeCloneBundleId(platform.bundleId, platform.slug) : null;
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const [createdJob] = await db
      .insert(signingJobs)
      .values({
        jobUuid,
        telegramId,
        certSource: 'vault',
        status: 'signing',
        originalFilename: `${platform.name}${customAppName ? ` (${customAppName})` : ''}.ipa`,
        sourceIpaUrl: platform.baseIpaR2Key ? null : platform.baseIpaUrl,
        fileSizeBytes: Number(platform.baseSizeBytes || 0),
        customAppName: customAppName || null,
        customBundleId,
        customIconKey: customIconR2Key,
        tweakKeys,
        inputIpaKey: platform.baseIpaR2Key || `patcher/url/${jobUuid}.ipa`,
        certP12Key: vaultRow.p12R2Key,
        mobileprovisionKey: vaultRow.mobileprovisionR2Key,
        expiresAt,
      })
      .returning();

    const enginePayload = {
      jobUuid,
      ...(platform.baseIpaR2Key
        ? { inputIpaKey: platform.baseIpaR2Key }
        : { sourceIpaUrl: platform.baseIpaUrl }),
      certP12Key: vaultRow.p12R2Key,
      mobileprovisionKey: vaultRow.mobileprovisionR2Key,
      p12Password,
      expectedUdid: userRow?.udid ?? null,
      customAppName: customAppName || null,
      customBundleId,
      customIconKey: customIconR2Key,
      tweakKeys,
      purgeCertAfterSign: false,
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
      let errMsg = `Cloud signing failed (HTTP ${res.status})`;
      try {
        const j = await res.json();
        if (j?.error) errMsg = String(j.error);
      } catch {
        // ignore
      }
      await db
        .update(signingJobs)
        .set({ status: 'failed', errorMessage: errMsg, completedAt: new Date() })
        .where(eq(signingJobs.id, createdJob.id))
        .run();
      throw new EndpointError(errMsg, { code: 'SIGNING_FAILED', status: res.status });
    }

    const signed = await res.json();
    if (res.status === 202 || signed?.accepted === true || signed?.status === 'signing') {
      return {
        mode: 'cloud',
        async: true,
        job: serializeSigningJob(createdJob),
        appliedTweaks: selectedTweaks.map((t) => t.name),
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
      .where(eq(signingJobs.id, createdJob.id))
      .returning();

    return {
      mode: 'cloud',
      async: false,
      job: serializeSigningJob(updated),
      appliedTweaks: selectedTweaks.map((t) => t.name),
    };
  }

  throw new EndpointError(
    'Unsupported installMode (expected "livecontainer", "free", or "cloud").',
    { code: 'INVALID_MODE' }
  );
}
