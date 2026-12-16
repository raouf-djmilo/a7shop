/**
 * POST /api/completeUdidVerification
 * Bulletproof closed-loop UDID sync endpoint:
 * - Works WITH a `nonce` (`startapp=udid_<nonce>`) OR WITHOUT a `nonce`
 *   (calling `edge-worker` `POST /internal/udid/consume-latest` for `ctx.initData.user.id`).
 * - Returns `{ synced: boolean, user }` so the client can safely poll on resume/focus.
 */

import { isAdminUser, upsertUser } from '../lib/db-helpers.js';
import { syncUdidWithOptionalNonce } from '../lib/udid-sync.js';
import { requireTgUser, serializeUser } from '../lib/serializers.js';

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const currentUser = await upsertUser(tgUser);
  const rawNonce = typeof input?.nonce === 'string' ? input.nonce : null;

  const { synced, userRow } = await syncUdidWithOptionalNonce(tgUser.id, rawNonce);
  const finalRow = userRow || currentUser;
  const isAdmin = await isAdminUser(tgUser.id);

  return {
    synced,
    user: serializeUser(finalRow, isAdmin),
  };
}
