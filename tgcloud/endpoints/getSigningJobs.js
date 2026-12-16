/**
 * POST /api/getSigningJobs
 * Returns recent iOS OTA signing jobs for the authenticated user.
 */

import { db } from 'sdk';
import { eq, desc } from 'sdk/db';
import { signingJobs } from '../schema.js';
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

  return {
    jobs: rows.map(serializeSigningJob),
  };
}
