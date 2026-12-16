/**
 * Scheduled Background Task: `cleanup_r2` (`tgcloud/tasks/cleanup_r2.js`)
 * Cron: hourly (`0 * * * *` UTC in `tgcloud.jsonc`).
 *
 * Purges expired `signing_jobs` (>24h TTL):
 * 1. Collects all associated R2 object keys (input IPA, BYOC certs, icons, tweaks, signed IPA, manifest).
 * 2. Sends an HMAC-SHA256 authenticated batch-delete call to Cloudflare Edge Worker (when configured).
 * 3. Marks jobs `expired` and wipes sensitive key pointers in SQLite.
 * 4. If a full batch (50) was processed, re-enqueues itself in 5s to drain the backlog safely.
 */

import { db, fetch, tasks } from 'sdk';
import { inArray } from 'sdk/db';
import { signingJobs } from '../schema.js';
import { KV_KEYS, getSetting, signHmacSha256 } from '../lib/config.js';
import { listExpiredSigningJobs } from '../lib/db-helpers.js';

const BATCH_LIMIT = 50;

export default async function (_input, ctx) {
  const expiredJobs = await listExpiredSigningJobs(BATCH_LIMIT);
  if (expiredJobs.length === 0) {
    console.info('cleanup_r2: no expired signing jobs found');
    return;
  }

  // Gather every non-null R2 object key across all expired jobs
  const keysToDelete = [];
  for (const job of expiredJobs) {
    if (job.inputIpaKey) keysToDelete.push(job.inputIpaKey);
    if (job.certP12Key) keysToDelete.push(job.certP12Key);
    if (job.mobileprovisionKey) keysToDelete.push(job.mobileprovisionKey);
    if (job.customIconKey) keysToDelete.push(job.customIconKey);
    if (job.signedIpaKey) keysToDelete.push(job.signedIpaKey);
    if (job.manifestKey) keysToDelete.push(job.manifestKey);
    if (Array.isArray(job.tweakKeys)) {
      for (const tk of job.tweakKeys) {
        if (typeof tk === 'string' && tk) keysToDelete.push(tk);
      }
    }
  }

  const edgeUrl = await getSetting(KV_KEYS.EDGE_WORKER_URL, null);
  const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);

  if (keysToDelete.length > 0 && edgeUrl && hmacSecret) {
    const bodyText = JSON.stringify({ keys: keysToDelete });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = await signHmacSha256(hmacSecret, `${timestamp}.${bodyText}`);

    const res = await fetch(`${String(edgeUrl).replace(/\/+$/, '')}/internal/r2/delete-batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-A7-Timestamp': timestamp,
        'X-A7-Signature': signature,
      },
      body: bodyText,
    });

    if (!res.ok) {
      console.error('cleanup_r2: R2 batch delete failed, keeping jobs queued for next tick', {
        status: res.status,
        count: keysToDelete.length,
      });
      return;
    }
  }

  const jobIds = expiredJobs.map((j) => j.id);
  await db
    .update(signingJobs)
    .set({
      status: 'expired',
      certP12Key: null,
      mobileprovisionKey: null,
      otaInstallUrl: null,
    })
    .where(inArray(signingJobs.id, jobIds))
    .run();

  console.info('cleanup_r2: expired jobs purged', {
    jobsCount: jobIds.length,
    r2KeysDeleted: keysToDelete.length,
  });

  // Drain remaining backlog if we hit the batch ceiling
  if (expiredJobs.length === BATCH_LIMIT && ctx?.task?.name) {
    await tasks.enqueue(ctx.task.name, {}, { delay: 5 });
  }
}
