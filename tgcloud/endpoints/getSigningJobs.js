/**
 * POST /api/getSigningJobs
 * Returns recent iOS OTA signing jobs for the authenticated user and automatically
 * reconciles any active (`signing` / `queued`) jobs against the Cloudflare Edge Worker
 * R2 status JSON written by the async Rust signing engine.
 */

import { db, fetch } from 'sdk';
import { eq, desc } from 'sdk/db';
import { signingJobs } from '../schema.js';
import { KV_KEYS, getSetting, signHmacSha256 } from '../lib/config.js';
import { requireTgUser, serializeSigningJob } from '../lib/serializers.js';

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const limit = Math.min(50, Math.max(1, Number(input?.limit ?? 15)));

  const rows = await db
    .select()
    .from(signingJobs)
    .where(eq(signingJobs.telegramId, Number(tgUser.id)))
    .orderBy(desc(signingJobs.createdAt))
    .limit(limit)
    .all();

  const activeRows = rows.filter((r) => r.status === 'signing' || r.status === 'queued').slice(0, 5);

  if (activeRows.length > 0) {
    const [edgeUrl, hmacSecret] = await Promise.all([
      getSetting(KV_KEYS.EDGE_WORKER_URL, null),
      getSetting(KV_KEYS.HMAC_SECRET, null),
    ]);

    if (edgeUrl && hmacSecret) {
      const cleanEdge = String(edgeUrl).replace(/\/+$/, '');
      const updatesById = new Map();

      await Promise.all(
        activeRows.map(async (row) => {
          try {
            const ts = String(Math.floor(Date.now() / 1000));
            const sig = await signHmacSha256(hmacSecret, `${ts}.jobstatus:${row.jobUuid}`);
            const res = await fetch(
              `${cleanEdge}/internal/jobs/status/${encodeURIComponent(row.jobUuid)}`,
              {
                method: 'GET',
                headers: {
                  'X-A7-Timestamp': ts,
                  'X-A7-Signature': sig,
                },
              }
            );
            if (!res.ok) return;
            const data = await res.json();
            if (!data?.found) return;

            if (data.status === 'ready') {
              const [updated] = await db
                .update(signingJobs)
                .set({
                  status: 'ready',
                  signedIpaKey: String(data.signedIpaKey || ''),
                  manifestKey: String(data.manifestKey || ''),
                  otaInstallUrl: String(data.otaInstallUrl || ''),
                  errorMessage: null,
                  completedAt: new Date(),
                })
                .where(eq(signingJobs.id, row.id))
                .returning();
              if (updated) updatesById.set(row.id, updated);
            } else if (data.status === 'failed') {
              const [updated] = await db
                .update(signingJobs)
                .set({
                  status: 'failed',
                  errorMessage: String(data.errorMessage || 'Cloud signing failed.'),
                  completedAt: new Date(),
                })
                .where(eq(signingJobs.id, row.id))
                .returning();
              if (updated) updatesById.set(row.id, updated);
            }
          } catch {
            // Transient edge read failure — keep current status until next poll
          }
        })
      );

      if (updatesById.size > 0) {
        return {
          jobs: rows.map((r) => serializeSigningJob(updatesById.get(r.id) || r)),
        };
      }
    }
  }

  return {
    jobs: rows.map(serializeSigningJob),
  };
}
