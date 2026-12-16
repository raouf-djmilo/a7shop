/**
 * POST /api/getRepos
 * Returns Admin-curated default AltStore / Feather JSON repositories stored in KV
 * (all built-in presets verified live 200 OK) + 1-Tap Bootstrap apps.
 */

import { KV_KEYS, getSetting } from '../lib/config.js';
import { requireTgUser } from '../lib/serializers.js';

const DEFAULT_CURATED_REPOS = [
  {
    name: 'Feather Official',
    url: 'https://raw.githubusercontent.com/khcrysalis/Feather/main/app-repo.json',
    description: 'On-device iOS IPA signer & repo manager',
  },
  {
    name: 'SideStore Community',
    url: 'https://community-apps.sidestore.io/sidecommunity.json',
    description: '20+ curated open-source iOS apps & utilities',
  },
  {
    name: 'AltStore Official',
    url: 'https://apps.altstore.io/',
    description: 'Official AltStore & Delta emulator apps',
  },
];

const BOOTSTRAP_APPS = [
  {
    id: 'feather',
    name: 'Feather Signer',
    subtitle: 'On-device IPA signer & repo browser',
    bundleId: 'thewonderofyou.Feather',
    downloadUrl: 'https://github.com/claration/feather/releases/download/v2.10.1/Feather.ipa',
  },
  {
    id: 'livecontainer',
    name: 'LiveContainer',
    subtitle: 'Run multiple apps inside 1 signed slot',
    bundleId: 'com.kdt.livecontainer',
    downloadUrl: 'https://github.com/khanhduytran0/LiveContainer/releases/latest/download/LiveContainer.ipa',
  },
];

export default async function (_input, ctx) {
  requireTgUser(ctx);

  const [stored, edgeUrl, a7passShortcutUrl] = await Promise.all([
    getSetting(KV_KEYS.CURATED_REPOS, null),
    getSetting(KV_KEYS.EDGE_WORKER_URL, null),
    getSetting(KV_KEYS.A7PASS_SHORTCUT_URL, null),
  ]);

  const a7shopRepoUrl = edgeUrl
    ? `${String(edgeUrl).replace(/\/+$/, '')}/repo/a7shop.json`
    : 'https://a7shop-edge-worker.a7flowdzd.workers.dev/repo/a7shop.json';

  const baseRepos =
    Array.isArray(stored) && stored.length > 0 ? stored : DEFAULT_CURATED_REPOS;

  const repos = [
    {
      name: 'A7SHOP Official',
      url: a7shopRepoUrl,
      description: 'Official A7SHOP curated repo (SideStore / AltStore / Feather)',
    },
    ...baseRepos,
  ];

  return {
    a7shopRepoUrl,
    a7passShortcutUrl: typeof a7passShortcutUrl === 'string' && a7passShortcutUrl.startsWith('https://')
      ? a7passShortcutUrl
      : null,
    repos,
    bootstrapApps: BOOTSTRAP_APPS,
  };
}
