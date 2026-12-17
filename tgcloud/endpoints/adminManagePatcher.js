/**
 * POST /api/adminManagePatcher
 * Strictly server-side verified ADMIN endpoint to manage the Modular App Patcher Studio:
 * - `list`: returns all 7+ platforms (with R2 keys/URLs) and all modular tweaks
 * - `presignBaseIpa`: presigns an R2 upload URL (`patcher/bases/<slug>/<uuid>.ipa`, max 350 MB)
 * - `savePlatform`: updates a platform's Base Decrypted IPA, version, size, icon, active status, risk banner
 * - `presignTweak`: presigns an R2 upload URL (`patcher/tweaks/<slug>/<uuid>/<filename>`, .dylib/.deb, max 50 MB)
 * - `createTweak`: registers a new modular tweak toggle for a platform
 * - `toggleTweak`: enables/disables a tweak or flips defaultEnabled
 * - `deleteTweak`: deletes a tweak entry
 */

import { db, fetch, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { patcherPlatforms, patcherTweaks } from '../schema.js';
import { KV_KEYS, generateUuid, getSetting, signHmacSha256 } from '../lib/config.js';
import { requireAdminUser } from '../lib/serializers.js';
import {
  ensurePatcherPlatformsSeeded,
  loadPatcherCatalog,
  serializePatcherTweak,
} from '../lib/patcher-defaults.js';

const MAX_BASE_IPA_BYTES = 350 * 1024 * 1024; // 350 MB
const MAX_TWEAK_BYTES = 50 * 1024 * 1024; // 50 MB
const VALID_CATEGORIES = new Set(['adblock', 'media', 'privacy', 'ui', 'other']);

function safeFileName(raw, fallback) {
  return (
    String(raw || fallback)
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/^\.+/, '')
      .slice(0, 80) || fallback
  );
}

async function presignR2Key(r2Key, fileSizeBytes) {
  const [edgeUrl, hmacSecret] = await Promise.all([
    getSetting(KV_KEYS.EDGE_WORKER_URL, null),
    getSetting(KV_KEYS.HMAC_SECRET, null),
  ]);
  if (!edgeUrl || !hmacSecret) {
    throw new EndpointError('Edge R2 storage is not configured.', { code: 'EDGE_NOT_CONFIGURED' });
  }
  const jobUuid = generateUuid();
  const bodyText = JSON.stringify({
    jobUuid,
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
    throw new EndpointError('Could not prepare R2 upload URL.', {
      code: 'PRESIGN_FAILED',
      status: res.status,
    });
  }
  const signed = await res.json();
  const uploadUrl = String(signed?.urls?.asset || '');
  if (!uploadUrl) {
    throw new EndpointError('Edge returned empty upload URL.', { code: 'PRESIGN_EMPTY' });
  }
  return { uploadUrl, r2Key };
}

export default async function (input, ctx) {
  await requireAdminUser(ctx);
  await ensurePatcherPlatformsSeeded();

  const action = String(input?.action || 'list').trim();

  if (action === 'list') {
    const platforms = await loadPatcherCatalog({ includeInactive: true });
    return { platforms };
  }

  if (action === 'presignBaseIpa') {
    const slug = String(input?.platformSlug || '').trim().toLowerCase();
    const platform = await db
      .select()
      .from(patcherPlatforms)
      .where(eq(patcherPlatforms.slug, slug))
      .get();
    if (!platform) {
      throw new EndpointError('Platform not found.', { code: 'PLATFORM_NOT_FOUND' });
    }
    const filename = safeFileName(input?.filename, `${slug}.ipa`);
    if (!filename.toLowerCase().endsWith('.ipa')) {
      throw new EndpointError('Base app upload must be a .ipa file.', { code: 'INVALID_IPA' });
    }
    const fileSizeBytes = Number(input?.fileSizeBytes || 0);
    if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > MAX_BASE_IPA_BYTES) {
      throw new EndpointError('Base IPA must be between 1 byte and 350 MB.', {
        code: 'FILE_TOO_LARGE',
      });
    }
    const uuid = generateUuid();
    const r2Key = `patcher/bases/${slug}/${uuid}.ipa`;
    const presigned = await presignR2Key(r2Key, fileSizeBytes);
    return { ...presigned, safeFilename: filename, maxBytes: MAX_BASE_IPA_BYTES };
  }

  if (action === 'savePlatform') {
    const slug = String(input?.platformSlug || '').trim().toLowerCase();
    const platform = await db
      .select()
      .from(patcherPlatforms)
      .where(eq(patcherPlatforms.slug, slug))
      .get();
    if (!platform) {
      throw new EndpointError('Platform not found.', { code: 'PLATFORM_NOT_FOUND' });
    }

    const patch = { updatedAt: new Date() };

    if (input?.baseIpaR2Key !== undefined) {
      const k = String(input.baseIpaR2Key || '').trim();
      if (k && !k.startsWith('patcher/bases/')) {
        throw new EndpointError('Invalid Base IPA storage key.', { code: 'INVALID_KEY' });
      }
      patch.baseIpaR2Key = k || null;
      if (k) patch.baseIpaUrl = null;
    }

    if (input?.baseIpaUrl !== undefined) {
      const u = String(input.baseIpaUrl || '').trim();
      if (u && !u.startsWith('https://')) {
        throw new EndpointError('Base IPA URL must start with https://', { code: 'INVALID_URL' });
      }
      patch.baseIpaUrl = u || null;
      if (u) patch.baseIpaR2Key = null;
    }

    if (input?.baseVersion !== undefined) {
      patch.baseVersion = String(input.baseVersion || '').trim().slice(0, 40) || null;
    }
    if (input?.baseSizeBytes !== undefined) {
      const sz = Number(input.baseSizeBytes || 0);
      patch.baseSizeBytes = Number.isFinite(sz) && sz >= 0 ? Math.floor(sz) : 0;
    }
    if (input?.iconUrl !== undefined) {
      const ic = String(input.iconUrl || '').trim();
      patch.iconUrl = ic.startsWith('https://') ? ic : platform.iconUrl;
    }
    if (typeof input?.isActive === 'boolean') {
      patch.isActive = input.isActive;
    }
    if (typeof input?.highBanRisk === 'boolean') {
      patch.highBanRisk = input.highBanRisk;
    }
    if (input?.riskNote !== undefined) {
      patch.riskNote = String(input.riskNote || '').trim().slice(0, 320) || null;
    }

    await db
      .update(patcherPlatforms)
      .set(patch)
      .where(eq(patcherPlatforms.id, platform.id))
      .run();

    const platforms = await loadPatcherCatalog({ includeInactive: true });
    return { platforms };
  }

  if (action === 'presignTweak') {
    const slug = String(input?.platformSlug || '').trim().toLowerCase();
    const platform = await db
      .select()
      .from(patcherPlatforms)
      .where(eq(patcherPlatforms.slug, slug))
      .get();
    if (!platform) {
      throw new EndpointError('Platform not found.', { code: 'PLATFORM_NOT_FOUND' });
    }
    const filename = safeFileName(input?.filename, 'tweak.dylib');
    const lower = filename.toLowerCase();
    if (!lower.endsWith('.dylib') && !lower.endsWith('.deb')) {
      throw new EndpointError('Tweak file must end in .dylib or .deb', {
        code: 'INVALID_TWEAK_EXT',
      });
    }
    const fileSizeBytes = Number(input?.fileSizeBytes || 0);
    if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > MAX_TWEAK_BYTES) {
      throw new EndpointError('Tweak file must be between 1 byte and 50 MB.', {
        code: 'FILE_TOO_LARGE',
      });
    }
    const uuid = generateUuid();
    const r2Key = `patcher/tweaks/${slug}/${uuid}/${filename}`;
    const presigned = await presignR2Key(r2Key, fileSizeBytes);
    return { ...presigned, safeFilename: filename, maxBytes: MAX_TWEAK_BYTES };
  }

  if (action === 'createTweak') {
    const slug = String(input?.platformSlug || '').trim().toLowerCase();
    const platform = await db
      .select()
      .from(patcherPlatforms)
      .where(eq(patcherPlatforms.slug, slug))
      .get();
    if (!platform) {
      throw new EndpointError('Platform not found.', { code: 'PLATFORM_NOT_FOUND' });
    }

    const name = String(input?.name || '').trim().slice(0, 64);
    if (!name) {
      throw new EndpointError('Tweak display name is required.', { code: 'MISSING_NAME' });
    }
    const tweakR2Key = String(input?.tweakR2Key || '').trim();
    if (!tweakR2Key.startsWith(`patcher/tweaks/${slug}/`)) {
      throw new EndpointError('Upload a .dylib or .deb file first.', { code: 'INVALID_TWEAK_KEY' });
    }
    const tweakFilename = safeFileName(input?.tweakFilename, 'tweak.dylib');
    const categoryRaw = String(input?.category || 'adblock').trim().toLowerCase();
    const category = VALID_CATEGORIES.has(categoryRaw) ? categoryRaw : 'other';
    const description = String(input?.description || '').trim().slice(0, 200);
    const version = String(input?.version || '1.0').trim().slice(0, 32) || '1.0';
    const tweakSizeBytes = Math.max(0, Math.floor(Number(input?.tweakSizeBytes || 0)));
    const defaultEnabled = input?.defaultEnabled !== false;
    const tweakSlug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40) || `tweak_${Date.now()}`;

    const [created] = await db
      .insert(patcherTweaks)
      .values({
        platformSlug: slug,
        slug: `${tweakSlug}_${Date.now().toString(36).slice(-4)}`,
        name,
        description,
        category,
        tweakR2Key,
        tweakFilename,
        tweakSizeBytes,
        version,
        defaultEnabled,
        isActive: true,
        sortOrder: 10,
      })
      .returning();

    const platforms = await loadPatcherCatalog({ includeInactive: true });
    return { tweak: serializePatcherTweak(created), platforms };
  }

  if (action === 'toggleTweak') {
    const tweakId = Number(input?.tweakId);
    if (!Number.isSafeInteger(tweakId) || tweakId <= 0) {
      throw new EndpointError('Invalid tweakId.', { code: 'INVALID_TWEAK' });
    }
    const existing = await db
      .select()
      .from(patcherTweaks)
      .where(eq(patcherTweaks.id, tweakId))
      .get();
    if (!existing) {
      throw new EndpointError('Tweak not found.', { code: 'TWEAK_NOT_FOUND' });
    }
    const patch = { updatedAt: new Date() };
    if (typeof input?.isActive === 'boolean') patch.isActive = input.isActive;
    if (typeof input?.defaultEnabled === 'boolean') patch.defaultEnabled = input.defaultEnabled;
    await db.update(patcherTweaks).set(patch).where(eq(patcherTweaks.id, tweakId)).run();
    const platforms = await loadPatcherCatalog({ includeInactive: true });
    return { platforms };
  }

  if (action === 'deleteTweak') {
    const tweakId = Number(input?.tweakId);
    if (!Number.isSafeInteger(tweakId) || tweakId <= 0) {
      throw new EndpointError('Invalid tweakId.', { code: 'INVALID_TWEAK' });
    }
    await db.delete(patcherTweaks).where(eq(patcherTweaks.id, tweakId)).run();
    const platforms = await loadPatcherCatalog({ includeInactive: true });
    return { platforms };
  }

  throw new EndpointError(`Unknown adminManagePatcher action: ${action}`, {
    code: 'INVALID_ACTION',
  });
}
