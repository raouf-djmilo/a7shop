/**
 * POST /api/fetchRepoApps
 * Server-side fetcher & normalizer for any standard AltStore / Feather / ESign JSON repository.
 * Uses pure-JS `parseSafeHttpsUrl` (zero dependency on global `URL` in Telegram V8 isolate).
 */

import { cache, fetch, EndpointError } from 'sdk';
import { parseSafeHttpsUrl, sha256Hex } from '../lib/config.js';
import { requireTgUser } from '../lib/serializers.js';

export default async function (input, ctx) {
  requireTgUser(ctx);

  const parsed = parseSafeHttpsUrl(input?.repoUrl);
  if (!parsed.ok) {
    throw new EndpointError(parsed.reason, { code: 'INVALID_URL' });
  }

  const normalizedUrl = parsed.url;
  const cacheKey = `repo:${(await sha256Hex(normalizedUrl)).slice(0, 24)}`;
  const hit = await cache.get(cacheKey);
  if (hit) return hit;

  const res = await fetch(normalizedUrl, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });

  if (!res.ok) {
    throw new EndpointError(`Repository returned HTTP ${res.status}.`, {
      code: 'REPO_FETCH_FAILED',
      status: res.status,
    });
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new EndpointError('Repository response is not valid JSON.', { code: 'INVALID_JSON' });
  }

  const rawApps = Array.isArray(data?.apps) ? data.apps : [];
  const apps = [];

  for (const app of rawApps.slice(0, 60)) {
    if (!app || typeof app !== 'object') continue;
    const latestVer =
      Array.isArray(app.versions) && app.versions.length > 0 ? app.versions[0] : null;
    const downloadUrl = String(latestVer?.downloadURL || app.downloadURL || '').trim();
    if (!downloadUrl.startsWith('https://')) continue;

    apps.push({
      name: String(app.name || 'Untitled App').slice(0, 80),
      bundleId: String(app.bundleIdentifier || app.bundleID || '').slice(0, 128),
      developerName: String(app.developerName || data?.name || 'Community').slice(0, 64),
      version: String(latestVer?.version || app.version || '1.0').slice(0, 32),
      sizeBytes: Number(latestVer?.size || app.size || 0) || 0,
      iconUrl:
        typeof app.iconURL === 'string' && app.iconURL.startsWith('https://')
          ? app.iconURL
          : null,
      description: String(
        app.subtitle || app.localizedDescription || latestVer?.localizedDescription || ''
      ).slice(0, 180),
      downloadUrl,
    });
  }

  const result = {
    repoName: String(data?.name || parsed.hostname).slice(0, 80),
    repoSubtitle: typeof data?.subtitle === 'string' ? data.subtitle.slice(0, 120) : null,
    apps,
  };

  if (JSON.stringify(result).length < 55_000) {
    await cache.set(cacheKey, result, { ttl: 300 }).catch(() => {});
  }

  return result;
}
