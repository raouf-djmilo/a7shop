/**
 * A7SHOP — Anti-Abuse Invite & Earn Referral Engine (`tgcloud/lib/referrals.js`)
 *
 * Pure Modern JS + Telegram Serverless `sdk` ONLY.
 * Anti-farming rules strictly enforced:
 * 1. Self-referrals and already-registered users are rejected.
 * 2. Clicking `/start ref_<id>` records `pending` ONLY (0 reward).
 * 3. Qualification happens atomically ONLY when the invited user either:
 *    - Verifies a hardware iPhone UDID that has NEVER been linked to any other Telegram account, OR
 *    - Completes a paid Telegram Stars order.
 * 4. Reaching `config:ref_threshold` (default 10) qualified invites automatically mints
 *    `1` free `ios_cert` voucher and notifies the referrer in Telegram.
 */

import { api, db } from 'sdk';
import { and, eq, sql } from 'sdk/db';
import { referrals, users } from '../schema.js';
import { KV_KEYS, getSetting } from './config.js';

export const DEFAULT_REFERRAL_THRESHOLD = 10;

export async function getReferralThreshold() {
  const val = await getSetting(KV_KEYS.REFERRAL_THRESHOLD, DEFAULT_REFERRAL_THRESHOLD);
  const num = Math.floor(Number(val));
  return Number.isFinite(num) && num >= 1 && num <= 500 ? num : DEFAULT_REFERRAL_THRESHOLD;
}

/**
 * Parse a `ref_<telegramId>` parameter cleanly.
 * @param {string | null | undefined} param
 * @returns {number | null}
 */
export function parseReferrerParam(param) {
  if (typeof param !== 'string') return null;
  const match = param.trim().match(/^ref_(\d{4,15})$/i);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * Record a `pending` referral ONLY for brand-new users (zero points awarded yet).
 * @param {{ referrerId: number, referredId: number, isNewUser: boolean }} params
 */
export async function recordPendingReferral({ referrerId, referredId, isNewUser }) {
  const refId = Number(referrerId);
  const newUserId = Number(referredId);

  if (!isNewUser || !Number.isSafeInteger(refId) || !Number.isSafeInteger(newUserId)) {
    return { recorded: false, reason: 'NOT_ELIGIBLE' };
  }
  if (refId === newUserId) {
    return { recorded: false, reason: 'SELF_REFERRAL' };
  }

  // Verify referrer actually exists
  const referrer = await db
    .select({ telegramId: users.telegramId, isBanned: users.isBanned })
    .from(users)
    .where(eq(users.telegramId, refId))
    .get();
  if (!referrer || referrer.isBanned) {
    return { recorded: false, reason: 'REFERRER_NOT_FOUND' };
  }

  // Insert once (unique constraint on `referred_id` guarantees 1 referrer max per user)
  const res = await db
    .insert(referrals)
    .values({
      referrerId: refId,
      referredId: newUserId,
      status: 'pending',
      rewardCredited: false,
    })
    .onConflictDoNothing({ target: referrals.referredId })
    .run();

  if (res.rowsAffected > 0) {
    await db
      .update(users)
      .set({ referredBy: refId, updatedAt: new Date() })
      .where(and(eq(users.telegramId, newUserId), sql`${users.referredBy} IS NULL`))
      .run();
    return { recorded: true };
  }

  return { recorded: false, reason: 'ALREADY_REFERRED' };
}

/**
 * Anti-Farm Hardware UDID Qualification Gate:
 * Called right after a user's iPhone UDID is verified.
 * Rejects referral as `rejected_abuse` if another Telegram account already linked this UDID!
 *
 * @param {{ telegramId: number, udid: string }} params
 */
export async function qualifyReferralOnUniqueUdid({ telegramId, udid }) {
  const tgId = Number(telegramId);
  const cleanUdid = String(udid || '').trim();
  if (!cleanUdid) return { qualified: false };

  const pending = await db
    .select()
    .from(referrals)
    .where(and(eq(referrals.referredId, tgId), eq(referrals.status, 'pending')))
    .get();

  if (!pending) return { qualified: false };

  // Hardware anti-abuse check: has ANY other account ever verified this exact UDID?
  const duplicateDevice = await db.get(sql`
    SELECT telegram_id
    FROM users
    WHERE LOWER(udid) = LOWER(${cleanUdid})
      AND telegram_id != ${tgId}
    LIMIT 1
  `);

  if (duplicateDevice) {
    await db
      .update(referrals)
      .set({
        status: 'rejected_abuse',
        qualifiedReason: null,
        rewardCredited: false,
      })
      .where(and(eq(referrals.id, pending.id), eq(referrals.status, 'pending')))
      .run();

    console.warn('qualifyReferralOnUniqueUdid: rejected duplicate UDID abuse', {
      referredId: tgId,
      referrerId: pending.referrerId,
    });
    return { qualified: false, reason: 'DUPLICATE_UDID_ABUSE' };
  }

  return creditQualifiedReferral(pending, 'unique_udid');
}

/**
 * Purchase Qualification Gate:
 * Called when an invited user completes a paid Telegram Stars order.
 *
 * @param {{ telegramId: number }} params
 */
export async function qualifyReferralOnPurchase({ telegramId }) {
  const tgId = Number(telegramId);
  const pending = await db
    .select()
    .from(referrals)
    .where(and(eq(referrals.referredId, tgId), eq(referrals.status, 'pending')))
    .get();

  if (!pending) return { qualified: false };
  return creditQualifiedReferral(pending, 'first_purchase');
}

/**
 * Atomically transition referral `pending -> qualified`, increment referrer points,
 * mint a free `ios_cert` voucher if threshold reached, and notify the referrer.
 */
async function creditQualifiedReferral(pending, reason) {
  const nowSec = Math.floor(Date.now() / 1000);

  // Atomic guard: only ONE concurrent caller can transition `pending -> qualified`
  const transitioned = await db.run(sql`
    UPDATE referrals
    SET
      status = 'qualified',
      qualified_reason = ${reason},
      reward_credited = 1,
      qualified_at = ${nowSec}
    WHERE id = ${pending.id}
      AND status = 'pending'
    RETURNING id, referrer_id
  `);

  if (!transitioned.rows?.[0]) {
    return { qualified: false };
  }

  const referrerId = Number(pending.referrerId);
  const threshold = await getReferralThreshold();

  // Atomically increment referral points
  const ptsRes = await db.run(sql`
    UPDATE users
    SET
      referral_points = referral_points + 1,
      updated_at = ${nowSec}
    WHERE telegram_id = ${referrerId}
    RETURNING referral_points, free_cert_vouchers
  `);

  let points = Number(ptsRes.rows?.[0]?.referral_points ?? 0);
  let mintedVoucher = false;

  // Atomically convert `threshold` points into 1 Free 1-Year Certificate Voucher
  if (points >= threshold) {
    const mintRes = await db.run(sql`
      UPDATE users
      SET
        referral_points = referral_points - ${threshold},
        free_cert_vouchers = free_cert_vouchers + 1,
        updated_at = ${nowSec}
      WHERE telegram_id = ${referrerId}
        AND referral_points >= ${threshold}
      RETURNING referral_points, free_cert_vouchers
    `);
    if (mintRes.rows?.[0]) {
      points = Number(mintRes.rows[0].referral_points);
      mintedVoucher = true;
    }
  }

  const miniAppUrl = await getSetting(KV_KEYS.MINI_APP_URL, null);
  const reasonLabel =
    reason === 'unique_udid'
      ? 'verified a real iPhone UDID'
      : 'completed their first purchase';

  const msgText = mintedVoucher
    ? `🎉 <b>You Earned a FREE 1-Year iOS Certificate Voucher!</b>\n\n` +
      `Your invited friend ${reasonLabel}, completing your <b>${threshold}/${threshold}</b> Invite &amp; Earn goal!\n` +
      `Open <b>A7SHOP → Store → iOS Certs</b> to redeem your free voucher now.`
    : `✨ <b>+1 Qualified Referral!</b>\n\n` +
      `An invited friend just ${reasonLabel}.\n` +
      `Progress toward Free 1-Year Certificate: <b>${points}/${threshold}</b>.`;

  await api
    .sendMessage({
      chat_id: referrerId,
      parse_mode: 'HTML',
      text: msgText,
      ...(miniAppUrl
        ? {
            reply_markup: {
              inline_keyboard: [[{ text: '🎁 Open A7SHOP', web_app: { url: String(miniAppUrl) } }]],
            },
          }
        : {}),
    })
    .catch(() => {});

  return { qualified: true, mintedVoucher, points, threshold };
}
