/**
 * Telegram Update Handler: `pre_checkout_query` (`tgcloud/handlers/pre_checkout_query.js`)
 *
 * Telegram requires an answer within 10 seconds.
 * Performs strict server-side checks: maintenance mode, order ownership, exact Stars
 * price match, product active state, and real-time available stock count.
 */

import { api } from 'sdk';
import { KV_KEYS, getSetting } from '../lib/config.js';
import { isAdminUser } from '../lib/db-helpers.js';
import { TelegramStarsAdapter } from '../lib/payments/adapter.js';

export default async function (preCheckoutQuery, _ctx) {
  if (!preCheckoutQuery || !preCheckoutQuery.id) return;

  try {
    const buyerId = Number(preCheckoutQuery.from?.id || 0);
    const maintenanceMode = await getSetting(KV_KEYS.MAINTENANCE_MODE, false);

    if (maintenanceMode && !(await isAdminUser(buyerId))) {
      await api.answerPreCheckoutQuery({
        pre_checkout_query_id: preCheckoutQuery.id,
        ok: false,
        error_message: 'A7SHOP is temporarily in maintenance mode. No Stars were charged.',
      });
      return;
    }

    const starsAdapter = new TelegramStarsAdapter();
    const verdict = await starsAdapter.validatePreCheckout(preCheckoutQuery);

    if (!verdict.ok) {
      await api.answerPreCheckoutQuery({
        pre_checkout_query_id: preCheckoutQuery.id,
        ok: false,
        error_message: verdict.errorMessage || 'Order validation failed.',
      });
      return;
    }

    await api.answerPreCheckoutQuery({
      pre_checkout_query_id: preCheckoutQuery.id,
      ok: true,
    });
  } catch (err) {
    console.error('pre_checkout_query error:', err);
    await api.answerPreCheckoutQuery({
      pre_checkout_query_id: preCheckoutQuery.id,
      ok: false,
      error_message: 'Temporary verification error. Please retry your purchase.',
    });
  }
}
