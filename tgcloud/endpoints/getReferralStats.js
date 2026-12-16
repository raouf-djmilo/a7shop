/**
 * POST /api/getReferralStats
 * Returns the authenticated caller's Invite & Earn referral link, qualified/pending/rejected
 * counts, progress toward a Free 1-Year Certificate Voucher, and current voucher balance.
 */

import { db } from 'sdk';
import { sql } from 'sdk/db';
import { upsertUser } from '../lib/db-helpers.js';
import { getReferralThreshold } from '../lib/referrals.js';
import { requireTgUser } from '../lib/serializers.js';

const BOT_USERNAME = 'A7Pass_bot';

export default async function (_input, ctx) {
  const tgUser = requireTgUser(ctx);
  const telegramId = Number(tgUser.id);

  const [userRow, threshold, countsRow] = await Promise.all([
    upsertUser(tgUser),
    getReferralThreshold(),
    db.get(sql`
      SELECT
        SUM(CASE WHEN status = 'qualified' THEN 1 ELSE 0 END) AS qualified_count,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_count,
        SUM(CASE WHEN status = 'rejected_abuse' THEN 1 ELSE 0 END) AS rejected_count
      FROM referrals
      WHERE referrer_id = ${telegramId}
    `),
  ]);

  const referralLink = `https://t.me/${BOT_USERNAME}?start=ref_${telegramId}`;
  const miniAppReferralLink = `https://t.me/${BOT_USERNAME}/app?startapp=ref_${telegramId}`;

  return {
    botUsername: BOT_USERNAME,
    referralLink,
    miniAppReferralLink,
    referralPoints: Number(userRow.referralPoints || 0),
    threshold,
    freeCertVouchers: Number(userRow.freeCertVouchers || 0),
    qualifiedCount: Number(countsRow?.qualified_count || 0),
    pendingCount: Number(countsRow?.pending_count || 0),
    rejectedCount: Number(countsRow?.rejected_count || 0),
  };
}
