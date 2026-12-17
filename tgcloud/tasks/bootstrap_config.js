/**
 * CLI-Only Configuration Task: `bootstrap_config` (`tgcloud/tasks/bootstrap_config.js`)
 *
 * Tasks cannot be called from the public Mini App — only via authenticated CLI:
 *   npx tgcloud run tasks/bootstrap_config '{
 *     "adminIds": [123456789],
 *     "miniAppUrl": "https://appXXXX.tgcloud.ai/",
 *     "edgeWorkerUrl": "https://edge.yourdomain.com",
 *     "hmacSecret": "<64-char-random-hex>"
 *   }'
 *
 * Keeps all sensitive runtime config in persistent `kv` (never committed to Git).
 */

import { api, kv, cache } from 'sdk';
import { CACHE_KEYS, KV_KEYS } from '../lib/config.js';

export default async function (input, _ctx) {
  if (!input || typeof input !== 'object') {
    console.warn('bootstrap_config: pass a JSON object with config keys to update');
    return;
  }

  const updated = [];

  if (Array.isArray(input.adminIds)) {
    const cleanIds = input.adminIds
      .map((n) => Number(n))
      .filter((n) => Number.isSafeInteger(n) && n > 0);
    await kv.set(KV_KEYS.ADMIN_IDS, cleanIds);
    await cache.delete(CACHE_KEYS.ADMIN_IDS_HOT);
    updated.push(`adminIds (${cleanIds.length})`);
  }

  if (typeof input.miniAppUrl === 'string' && input.miniAppUrl.startsWith('https://')) {
    await kv.set(KV_KEYS.MINI_APP_URL, input.miniAppUrl.trim());
    updated.push('miniAppUrl');
  }

  if (typeof input.edgeWorkerUrl === 'string' && input.edgeWorkerUrl.startsWith('https://')) {
    await kv.set(KV_KEYS.EDGE_WORKER_URL, input.edgeWorkerUrl.trim().replace(/\/+$/, ''));
    updated.push('edgeWorkerUrl');
  }

  if (typeof input.signingEngineUrl === 'string' && input.signingEngineUrl.startsWith('https://')) {
    await kv.set(KV_KEYS.SIGNING_ENGINE_URL, input.signingEngineUrl.trim().replace(/\/+$/, ''));
    updated.push('signingEngineUrl');
  }

  if (typeof input.hmacSecret === 'string' && input.hmacSecret.length >= 32) {
    await kv.set(KV_KEYS.HMAC_SECRET, input.hmacSecret.trim());
    updated.push('hmacSecret');
  }

  if (typeof input.maintenanceMode === 'boolean') {
    await kv.set(KV_KEYS.MAINTENANCE_MODE, input.maintenanceMode);
    updated.push(`maintenanceMode=${input.maintenanceMode}`);
  }

  if (typeof input.paypalEnabled === 'boolean') {
    await kv.set(KV_KEYS.PAYPAL_ENABLED, input.paypalEnabled);
    updated.push(`paypalEnabled=${input.paypalEnabled}`);
  }

  if (Array.isArray(input.curatedRepos)) {
    await kv.set(KV_KEYS.CURATED_REPOS, input.curatedRepos);
    updated.push(`curatedRepos (${input.curatedRepos.length})`);
  }

  if (input.certProviders && typeof input.certProviders === 'object') {
    await kv.set(KV_KEYS.CERT_PROVIDERS, input.certProviders);
    updated.push(`certProviders (${input.certProviders.active || 'reseller'})`);
  }

  if (typeof input.a7passShortcutUrl === 'string' && input.a7passShortcutUrl.startsWith('https://')) {
    await kv.set(KV_KEYS.A7PASS_SHORTCUT_URL, input.a7passShortcutUrl.trim());
    updated.push('a7passShortcutUrl');
  }

  if (input.syncCommands) {
    await api.setMyCommands({
      commands: [
        { command: 'start', description: 'Open A7 Pass home & Mini App' },
        { command: 'install', description: 'Install Free (No PC) & store apps' },
        { command: 'sign', description: 'Cloud iOS Signer & UDID status' },
        { command: 'generate', description: 'Generate & install OTA builds' },
        { command: 'orders', description: 'View orders & re-send files' },
        { command: 'help', description: 'Commands & quick guide' },
      ],
    });
    updated.push('botCommands');
  }

  console.info('bootstrap_config updated:', updated);
  return { updated };
}
