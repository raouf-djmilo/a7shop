/**
 * POST /api/getUserOrders
 * Returns the authenticated caller's order history & archived delivered keys.
 */

import { getUserOrders } from '../lib/db-helpers.js';
import { requireTgUser, serializeOrder } from '../lib/serializers.js';

export default async function (input, ctx) {
  const tgUser = requireTgUser(ctx);
  const limit = Number(input?.limit ?? 30);
  const rows = await getUserOrders(tgUser.id, limit);

  return {
    orders: rows.map(serializeOrder),
  };
}
