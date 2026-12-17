/**
 * POST /api/adminListBotFiles
 * Returns files & IPAs recently forwarded by the Admin directly to @A7Pass_bot in chat,
 * hosted natively on Telegram servers (zero Cloudflare R2 usage).
 */

import { kv } from 'sdk';
import { requireAdminUser } from '../lib/serializers.js';

export default async function (_input, ctx) {
  const tgUser = await requireAdminUser(ctx);
  const key = `admin_files:${Number(tgUser.id)}`;
  const items = await kv.get(key);
  return {
    files: Array.isArray(items) ? items : [],
  };
}
