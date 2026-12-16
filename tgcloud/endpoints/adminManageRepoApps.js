/**
 * POST /api/adminManageRepoApps
 * Strictly server-side verified ADMIN endpoint to manage A7SHOP Official Repo apps
 * (`repo_apps` table + direct Cloudflare R2 `.ipa` & icon uploads + instant edge JSON snapshot).
 *
 * Actions: `list` | `create` | `publish` | `update` | `toggle` | `delete`
 */

import { cache, db, fetch, EndpointError } from 'sdk';
import { desc, eq } from 'sdk/db';
import { repoApps } from '../schema.js';
import {
  KV_KEYS,
  generateUuid,
  getSetting,
  sha256Hex,
  signHmacSha256,
} from '../lib/config.js';
import { requireAdminUser, toIso } from '../lib/serializers.js';

const VALID_CATEGORIES = new Set(['music', 'social', 'utility', 'gaming', 'tweaked', 'other']);

function serializeRepoApp(row, edgeBase) {
  const base = edgeBase ? String(edgeBase).replace(/\/+$/, '') : '';
  return {
    id: Number(row.id),
    appUuid: String(row.appUuid),
    bundleId: String(row.bundleId),
    name: String(row.name),
    developerName: String(row.developerName || 'A7SHOP'),
    version: String(row.version || '1.0.0'),
    subtitle: row.subtitle ?? null,
    localizedDescription: String(row.localizedDescription || ''),
    iconUrl: row.iconR2Key && base ? `${base}/repo/assets/${row.appUuid}/icon.png` : null,
    downloadUrl: base ? `${base}/repo/assets/${row.appUuid}/app.ipa` : '',
    sizeBytes: Number(row.sizeBytes || 0),
    minIos: row.minIos ?? null,
    category: row.category || 'utility',
    isActive: Boolean(row.isActive),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

/**
 * Rebuild AltStore / SideStore / Feather standard JSON snapshot from all active `repo_apps`
 * and push directly to Cloudflare R2 (`POST /internal/repo/publish-snapshot`) for <10ms edge reads.
 */
async function publishA7ShopRepoSnapshot() {
  const edgeUrl = await getSetting(KV_KEYS.EDGE_WORKER_URL, null);
  const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);
  if (!edgeUrl || !hmacSecret) {
    throw new EndpointError('Edge worker URL and HMAC secret must be configured in KV.', {
      code: 'EDGE_NOT_CONFIGURED',
    });
  }

  const base = String(edgeUrl).replace(/\/+$/, '');
  const activeRows = await db
    .select()
    .from(repoApps)
    .where(eq(repoApps.isActive, true))
    .orderBy(desc(repoApps.updatedAt), desc(repoApps.id))
    .all();

  const apps = activeRows.map((row) => {
    const isoDate = (toIso(row.updatedAt) || new Date().toISOString()).slice(0, 10);
    const downloadURL = `${base}/repo/assets/${row.appUuid}/app.ipa`;
    const iconURL = row.iconR2Key ? `${base}/repo/assets/${row.appUuid}/icon.png` : undefined;

    return {
      name: String(row.name),
      bundleIdentifier: String(row.bundleId),
      developerName: String(row.developerName || 'A7SHOP'),
      subtitle: row.subtitle || 'Hosted on A7SHOP Official Repo',
      localizedDescription: String(row.localizedDescription || row.subtitle || row.name),
      ...(iconURL ? { iconURL } : {}),
      tintColor: '#38bdf8',
      versions: [
        {
          version: String(row.version || '1.0.0'),
          date: isoDate,
          size: Number(row.sizeBytes || 0),
          downloadURL,
          localizedDescription: String(row.localizedDescription || `Version ${row.version}`),
          ...(row.minIos ? { minOSVersion: String(row.minIos) } : {}),
        },
      ],
    };
  });

  // Keep Feather & LiveContainer starter utilities appended if admin hasn't already uploaded them
  const existingBundles = new Set(apps.map((a) => a.bundleIdentifier.toLowerCase()));
  if (!existingBundles.has('thewonderofyou.feather')) {
    apps.push({
      name: 'Feather',
      bundleIdentifier: 'thewonderofyou.Feather',
      developerName: 'Samara',
      subtitle: 'On-device iOS IPA signer & repo manager',
      localizedDescription:
        'Sign and install iOS apps directly on your iPhone using your developer certificate.',
      iconURL:
        'https://github.com/claration/feather/blob/v1.x/iOS/Resources/Icons/Main/Mac@3x.png?raw=true',
      tintColor: '#38bdf8',
      versions: [
        {
          version: '2.10.1',
          date: '2026-12-01',
          size: 12598584,
          downloadURL:
            'https://github.com/claration/feather/releases/download/v2.10.1/Feather.ipa',
          localizedDescription: 'Latest Feather on-device signing release.',
        },
      ],
    });
  }

  const snapshot = {
    name: 'A7SHOP Official Repo',
    identifier: 'com.a7shop.repo',
    subtitle: 'Curated iOS apps for SideStore, AltStore & A7SHOP Cloud Signer',
    description:
      'Official A7SHOP repository hosted on Cloudflare R2 for safe 7-day SideStore/AltStore installs or instant 1-year Cloud OTA signing via @A7Pass_bot.',
    website: 'https://t.me/A7Pass_bot',
    sourceURL: `${base}/repo/a7shop.json`,
    tintColor: '#38bdf8',
    apps,
  };

  const bodyText = JSON.stringify(snapshot, null, 2);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signHmacSha256(hmacSecret, `${timestamp}.${bodyText}`);

  const res = await fetch(`${base}/internal/repo/publish-snapshot`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-A7-Timestamp': timestamp,
      'X-A7-Signature': signature,
    },
    body: bodyText,
  });

  if (!res.ok) {
    throw new EndpointError(`Failed publishing edge repo snapshot (HTTP ${res.status}).`, {
      code: 'SNAPSHOT_PUBLISH_FAILED',
    });
  }

  // Invalidate cached repo entry in `fetchRepoApps` so Mini App sees changes immediately
  const repoUrl = `${base}/repo/a7shop.json`;
  const cacheKey = `repo:${(await sha256Hex(repoUrl)).slice(0, 24)}`;
  await cache.delete(cacheKey).catch(() => {});

  return { repoUrl, activeAppsCount: apps.length };
}

export default async function (input, ctx) {
  await requireAdminUser(ctx);

  const action = String(input?.action || 'list');
  const edgeUrl = await getSetting(KV_KEYS.EDGE_WORKER_URL, null);

  if (action === 'list') {
    const rows = await db
      .select()
      .from(repoApps)
      .orderBy(desc(repoApps.updatedAt), desc(repoApps.id))
      .all();
    return {
      apps: rows.map((r) => serializeRepoApp(r, edgeUrl)),
      repoUrl: edgeUrl ? `${String(edgeUrl).replace(/\/+$/, '')}/repo/a7shop.json` : null,
    };
  }

  if (action === 'create') {
    const name = String(input?.name || '').trim().slice(0, 80);
    const bundleId = String(input?.bundleId || '').trim().slice(0, 128);
    const version = String(input?.version || '1.0.0').trim().slice(0, 32);
    const developerName = String(input?.developerName || 'A7SHOP').trim().slice(0, 64);
    const subtitle =
      typeof input?.subtitle === 'string' && input.subtitle.trim()
        ? input.subtitle.trim().slice(0, 120)
        : null;
    const localizedDescription = String(
      input?.localizedDescription || subtitle || `${name} for iOS`
    )
      .trim()
      .slice(0, 1000);
    const sizeBytes = Math.max(0, Math.floor(Number(input?.sizeBytes || 0)));
    const minIos =
      typeof input?.minIos === 'string' && input.minIos.trim()
        ? input.minIos.trim().slice(0, 16)
        : null;
    const rawCategory = String(input?.category || 'utility');
    const category = VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'utility';
    const hasIcon = Boolean(input?.hasIcon);

    if (!name) throw new EndpointError('App name is required.', { code: 'INVALID_NAME' });
    if (!bundleId) throw new EndpointError('Bundle ID is required.', { code: 'INVALID_BUNDLE_ID' });

    const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);
    if (!edgeUrl || !hmacSecret) {
      throw new EndpointError('Edge R2 storage is not configured.', {
        code: 'EDGE_NOT_CONFIGURED',
      });
    }

    const appUuid = generateUuid();
    const ipaR2Key = `repo/apps/${appUuid}/app.ipa`;
    const iconR2Key = hasIcon ? `repo/apps/${appUuid}/icon.png` : null;
    const now = new Date();

    const [created] = await db
      .insert(repoApps)
      .values({
        appUuid,
        bundleId,
        name,
        developerName,
        version,
        subtitle,
        localizedDescription,
        iconR2Key,
        ipaR2Key,
        sizeBytes,
        minIos,
        category,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const keysToPresign = {
      ipa: ipaR2Key,
      ...(iconR2Key ? { icon: iconR2Key } : {}),
    };
    const bodyText = JSON.stringify({ jobUuid: appUuid, keys: keysToPresign });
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
      throw new EndpointError('Failed generating R2 upload URLs for repo app.', {
        code: 'PRESIGN_FAILED',
      });
    }

    const signed = await res.json();
    return {
      app: serializeRepoApp(created, edgeUrl),
      uploadUrls: {
        ipaUploadUrl: String(signed.urls.ipa),
        ...(signed.urls.icon ? { iconUploadUrl: String(signed.urls.icon) } : {}),
      },
    };
  }

  if (action === 'publish') {
    const meta = await publishA7ShopRepoSnapshot();
    return { ok: true, ...meta };
  }

  const appId = Number(input?.appId);
  if (!Number.isSafeInteger(appId) || appId <= 0) {
    throw new EndpointError('Invalid appId.', { code: 'INVALID_ID' });
  }

  const existing = await db.select().from(repoApps).where(eq(repoApps.id, appId)).get();
  if (!existing) throw new EndpointError('Repo app not found.', { code: 'NOT_FOUND' });

  if (action === 'toggle') {
    const [updated] = await db
      .update(repoApps)
      .set({ isActive: !existing.isActive, updatedAt: new Date() })
      .where(eq(repoApps.id, appId))
      .returning();
    await publishA7ShopRepoSnapshot();
    return { app: serializeRepoApp(updated, edgeUrl) };
  }

  if (action === 'update') {
    const [updated] = await db
      .update(repoApps)
      .set({
        name: input?.name ? String(input.name).trim().slice(0, 80) : existing.name,
        version: input?.version ? String(input.version).trim().slice(0, 32) : existing.version,
        subtitle:
          input?.subtitle !== undefined
            ? String(input.subtitle || '').trim().slice(0, 120) || null
            : existing.subtitle,
        localizedDescription: input?.localizedDescription
          ? String(input.localizedDescription).trim().slice(0, 1000)
          : existing.localizedDescription,
        updatedAt: new Date(),
      })
      .where(eq(repoApps.id, appId))
      .returning();
    await publishA7ShopRepoSnapshot();
    return { app: serializeRepoApp(updated, edgeUrl) };
  }

  if (action === 'delete') {
    await db.delete(repoApps).where(eq(repoApps.id, appId)).run();

    // Purge IPA + icon from R2 best-effort
    const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);
    if (edgeUrl && hmacSecret) {
      const keys = [existing.ipaR2Key, ...(existing.iconR2Key ? [existing.iconR2Key] : [])];
      const bodyText = JSON.stringify({ keys });
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = await signHmacSha256(hmacSecret, `${ts}.${bodyText}`);
      await fetch(`${String(edgeUrl).replace(/\/+$/, '')}/internal/r2/delete-batch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-A7-Timestamp': ts,
          'X-A7-Signature': sig,
        },
        body: bodyText,
      }).catch(() => {});
    }

    await publishA7ShopRepoSnapshot();
    return { deleted: true, appId };
  }

  throw new EndpointError(`Unknown action: ${action}`, { code: 'INVALID_ACTION' });
}
