/**
 * POST /api/getBootstrap
 * Upserts the verified Telegram caller, checks server-side Admin privileges,
 * automatically consumes any pending verified UDID claim from Edge Worker,
 * and returns the hot-cached active catalog + runtime feature flags.
 */

import { KV_KEYS, getSetting } from '../lib/config.js';
import { getCatalogWithStock, isAdminUser, upsertUser, userExists } from '../lib/db-helpers.js';
import {
  getReferralThreshold,
  parseReferrerParam,
  recordPendingReferral,
} from '../lib/referrals.js';
import { consumeLatestUdidForUser } from '../lib/udid-sync.js';
import {
  requireTgUser,
  serializeProduct,
  serializeUser,
} from '../lib/serializers.js';

export default async function (_input, ctx) {
  const tgUser = requireTgUser(ctx);

  // Check existence before upsert so existing users cannot retroactively claim referral links
  const startParam = ctx?.initData?.start_param;
  const referrerId = parseReferrerParam(startParam);
  const existedBefore = referrerId ? await userExists(tgUser.id) : true;

  const [initialUser, isAdmin, catalog, maintenanceMode, paypalEnabled, referralThreshold] =
    await Promise.all([
      upsertUser(tgUser),
      isAdminUser(tgUser.id),
      getCatalogWithStock(),
      getSetting(KV_KEYS.MAINTENANCE_MODE, false),
      getSetting(KV_KEYS.PAYPAL_ENABLED, false),
      getReferralThreshold(),
    ]);

  if (referrerId && !existedBefore) {
    await recordPendingReferral({
      referrerId,
      referredId: Number(tgUser.id),
      isNewUser: true,
    }).catch((err) => {
      console.warn('getBootstrap: recordPendingReferral skipped', { err: err?.message });
    });
  }

  // Only check pending Edge UDID profile when user has no UDID yet or returned from `startapp=udid_*`
  let userRow = initialUser;
  const shouldSyncUdid =
    !userRow.udid || (typeof startParam === 'string' && startParam.startsWith('udid_'));
  if (shouldSyncUdid) {
    try {
      const { synced, userRow: updated } = await consumeLatestUdidForUser(tgUser.id);
      if (synced && updated) {
        userRow = updated;
      }
    } catch (err) {
      console.warn('getBootstrap: udid auto-consume skipped', { err: err?.message });
    }
  }

  return {
    user: serializeUser(userRow, isAdmin),
    catalog: catalog.map(serializeProduct),
    maintenanceMode: Boolean(maintenanceMode),
    paypalEnabled: Boolean(paypalEnabled),
    referralThreshold,
  };
}
