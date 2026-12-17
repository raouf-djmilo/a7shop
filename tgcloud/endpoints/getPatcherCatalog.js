/**
 * POST /api/getPatcherCatalog
 * Returns the App Patcher Studio platforms and their modular tweaks.
 * - Regular users only see platforms that already have a configured Base IPA (no empty "Coming Soon" clutter).
 * - Admin users see all active platforms so they can preview & manage upcoming platforms directly.
 */

import { db } from 'sdk';
import { eq } from 'sdk/db';
import { users } from '../schema.js';
import { requireTgUser } from '../lib/serializers.js';
import { loadPatcherCatalog } from '../lib/patcher-defaults.js';

export default async function (_input, ctx) {
  const tgUser = requireTgUser(ctx);
  const telegramId = Number(tgUser.id);
  const userRow = await db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.telegramId, telegramId))
    .get();

  const isAdmin = userRow?.role === 'admin';
  const allPlatforms = await loadPatcherCatalog({ includeInactive: false });
  const platforms = isAdmin ? allPlatforms : allPlatforms.filter((p) => p.hasBaseIpa);
  return { platforms, isAdmin };
}
