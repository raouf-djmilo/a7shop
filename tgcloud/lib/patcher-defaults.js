/**
 * Default catalog & serializers for the Modular iOS App Patcher Studio.
 * Seeds the 7 core platforms (YouTube, YouTube Music, Spotify, Instagram,
 * Facebook, TikTok, Snapchat) on first access.
 */

import { db } from 'sdk';
import { asc, eq } from 'sdk/db';
import { patcherPlatforms, patcherTweaks } from '../schema.js';

export const DEFAULT_PATCHER_PLATFORMS = [
  {
    slug: 'youtube',
    name: 'YouTube',
    bundleId: 'com.google.ios.youtube',
    bundleAliases: ['com.google.ios.youtube'],
    iconUrl: 'https://cdn.simpleicons.org/youtube/FF0000',
    brandColor: '#FF0000',
    highBanRisk: false,
    riskNote: null,
    sortOrder: 1,
  },
  {
    slug: 'youtube_music',
    name: 'YouTube Music',
    bundleId: 'com.google.ios.youtubemusic',
    bundleAliases: ['com.google.ios.youtubemusic'],
    iconUrl: 'https://cdn.simpleicons.org/youtubemusic/FF0000',
    brandColor: '#FF0000',
    highBanRisk: false,
    riskNote: null,
    sortOrder: 2,
  },
  {
    slug: 'spotify',
    name: 'Spotify',
    bundleId: 'com.spotify.client',
    bundleAliases: ['com.spotify.client'],
    iconUrl: 'https://cdn.simpleicons.org/spotify/1DB954',
    brandColor: '#1DB954',
    highBanRisk: false,
    riskNote: null,
    sortOrder: 3,
  },
  {
    slug: 'instagram',
    name: 'Instagram',
    bundleId: 'com.burbn.instagram',
    bundleAliases: ['com.burbn.instagram'],
    iconUrl: 'https://cdn.simpleicons.org/instagram/E4405F',
    brandColor: '#E4405F',
    highBanRisk: false,
    riskNote: null,
    sortOrder: 4,
  },
  {
    slug: 'facebook',
    name: 'Facebook',
    bundleId: 'com.facebook.Facebook',
    bundleAliases: ['com.facebook.Facebook'],
    iconUrl: 'https://cdn.simpleicons.org/facebook/0866FF',
    brandColor: '#0866FF',
    highBanRisk: false,
    riskNote: null,
    sortOrder: 5,
  },
  {
    slug: 'tiktok',
    name: 'TikTok',
    bundleId: 'com.zhiliaoapp.musically',
    bundleAliases: [
      'com.zhiliaoapp.musically',
      'com.ss.iphone.ugc.Awe',
      'com.ss.iphone.ugc.Aweme',
    ],
    iconUrl: 'https://cdn.simpleicons.org/tiktok/000000',
    brandColor: '#111111',
    highBanRisk: false,
    riskNote: null,
    sortOrder: 6,
  },
  {
    slug: 'snapchat',
    name: 'Snapchat',
    bundleId: 'com.toyopagroup.picaboo',
    bundleAliases: ['com.toyopagroup.picaboo'],
    iconUrl: 'https://cdn.simpleicons.org/snapchat/FFFC00',
    brandColor: '#EAB308',
    highBanRisk: true,
    riskNote:
      'High Account Ban Risk: Snapchat actively detects sideloaded or modified builds and may lock or ban accounts. Use a secondary account at your own risk.',
    sortOrder: 7,
  },
];

export async function ensurePatcherPlatformsSeeded() {
  const existing = await db
    .select({ slug: patcherPlatforms.slug })
    .from(patcherPlatforms)
    .all();

  const have = new Set(existing.map((r) => r.slug));
  for (const item of DEFAULT_PATCHER_PLATFORMS) {
    if (have.has(item.slug)) continue;
    await db
      .insert(patcherPlatforms)
      .values({
        slug: item.slug,
        name: item.name,
        bundleId: item.bundleId,
        bundleAliases: item.bundleAliases,
        iconUrl: item.iconUrl,
        brandColor: item.brandColor,
        highBanRisk: item.highBanRisk,
        riskNote: item.riskNote,
        isActive: true,
        sortOrder: item.sortOrder,
      })
      .onConflictDoNothing()
      .run();
  }
}

export function serializePatcherTweak(row) {
  return {
    id: row.id,
    platformSlug: row.platformSlug,
    slug: row.slug,
    name: row.name,
    description: row.description || '',
    category: row.category || 'adblock',
    tweakFilename: row.tweakFilename,
    tweakSizeBytes: Number(row.tweakSizeBytes || 0),
    version: row.version || '1.0',
    defaultEnabled: Boolean(row.defaultEnabled),
    isActive: Boolean(row.isActive),
    sortOrder: Number(row.sortOrder || 0),
  };
}

export function serializePatcherPlatform(row, tweaks = []) {
  const hasBaseIpa = Boolean(
    (row.baseIpaR2Key && String(row.baseIpaR2Key).trim()) ||
      (row.baseIpaUrl && String(row.baseIpaUrl).trim().startsWith('https://'))
  );
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    bundleId: row.bundleId,
    bundleAliases: Array.isArray(row.bundleAliases) && row.bundleAliases.length
      ? row.bundleAliases
      : [row.bundleId],
    iconUrl: row.iconUrl || null,
    brandColor: row.brandColor || '#007AFF',
    hasBaseIpa,
    baseSourceType: row.baseIpaR2Key ? 'r2' : row.baseIpaUrl ? 'url' : 'none',
    baseVersion: row.baseVersion || null,
    baseSizeBytes: Number(row.baseSizeBytes || 0),
    highBanRisk: Boolean(row.highBanRisk),
    riskNote: row.riskNote || null,
    isActive: Boolean(row.isActive),
    sortOrder: Number(row.sortOrder || 0),
    tweaks: tweaks.map(serializePatcherTweak),
  };
}

export async function loadPatcherCatalog({ includeInactive = false } = {}) {
  await ensurePatcherPlatformsSeeded();

  const platformRows = includeInactive
    ? await db
        .select()
        .from(patcherPlatforms)
        .orderBy(asc(patcherPlatforms.sortOrder), asc(patcherPlatforms.id))
        .all()
    : await db
        .select()
        .from(patcherPlatforms)
        .where(eq(patcherPlatforms.isActive, true))
        .orderBy(asc(patcherPlatforms.sortOrder), asc(patcherPlatforms.id))
        .all();

  const tweakRows = includeInactive
    ? await db
        .select()
        .from(patcherTweaks)
        .orderBy(asc(patcherTweaks.sortOrder), asc(patcherTweaks.id))
        .all()
    : await db
        .select()
        .from(patcherTweaks)
        .where(eq(patcherTweaks.isActive, true))
        .orderBy(asc(patcherTweaks.sortOrder), asc(patcherTweaks.id))
        .all();

  const tweaksByPlatform = new Map();
  for (const t of tweakRows) {
    const arr = tweaksByPlatform.get(t.platformSlug) || [];
    arr.push(t);
    tweaksByPlatform.set(t.platformSlug, arr);
  }

  return platformRows.map((p) => {
    const serialized = serializePatcherPlatform(p, tweaksByPlatform.get(p.slug) || []);
    if (includeInactive) {
      serialized.baseIpaR2Key = p.baseIpaR2Key || null;
      serialized.baseIpaUrl = p.baseIpaUrl || null;
    }
    return serialized;
  });
}
