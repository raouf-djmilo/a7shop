/**
 * Scheduled Background Task: `check_udid_certs` (`tgcloud/tasks/check_udid_certs.js`)
 * Cron: every 30 minutes (UTC, configured in `tgcloud.jsonc`).
 *
 * Polls pending `cert_orders` (`processing_72h` / `submitting`), passes ready bundles
 * through the Rust Live Apple OCSP Quality Gate (`verifyAndDeliverCertOrder`),
 * marks expired active certificates, and sends instant Telegram delivery notices.
 */

import { db } from 'sdk';
import { and, asc, eq, lte, sql } from 'sdk/db';
import { certOrders, certSuppliers, users } from '../schema.js';
import {
  buildAdapterForSupplierRow,
  submitCertOrderWithFailover,
  verifyAndDeliverCertOrder,
} from '../lib/certs/provider.js';

export default async function (_input, _ctx) {
  const now = new Date();

  // 1. Mark expired active user certificates
  const expiredUsers = await db
    .update(users)
    .set({ certStatus: 'expired', updatedAt: now })
    .where(and(eq(users.certStatus, 'active'), lte(users.certExpiresAt, now)))
    .returning();

  // 2. Poll pending wholesale `cert_orders`
  const pendingOrders = await db
    .select()
    .from(certOrders)
    .where(sql`${certOrders.status} IN ('submitting', 'processing_72h')`)
    .orderBy(asc(certOrders.lastCheckedAt))
    .limit(20)
    .all();

  let issuedCount = 0;
  let failedCount = 0;

  for (const order of pendingOrders) {
    try {
      if (!order.supplierId || !order.supplierOrderId) {
        const res = await submitCertOrderWithFailover(order);
        if (res.status === 'issued') issuedCount++;
        continue;
      }

      const supplierRow = await db
        .select()
        .from(certSuppliers)
        .where(eq(certSuppliers.id, order.supplierId))
        .get();

      if (!supplierRow) continue;

      const adapter = await buildAdapterForSupplierRow(supplierRow);
      if (typeof adapter.pollOrderStatus !== 'function') continue;

      const poll = await adapter.pollOrderStatus({
        supplierOrderId: order.supplierOrderId,
        udid: order.udid,
      });

      if (poll.status === 'verifying' && poll.bundle) {
        const gateRes = await verifyAndDeliverCertOrder(order, poll.bundle);
        if (gateRes.status === 'issued') issuedCount++;
        else if (gateRes.status === 'failed') failedCount++;
      } else if (poll.status === 'failed') {
        await db
          .update(certOrders)
          .set({
            status: 'failed',
            lastError: String(poll.error || 'Supplier marked order failed').slice(0, 300),
            lastCheckedAt: now,
            updatedAt: now,
          })
          .where(eq(certOrders.id, order.id))
          .run();
        failedCount++;
      } else {
        await db
          .update(certOrders)
          .set({ lastCheckedAt: now, updatedAt: now })
          .where(eq(certOrders.id, order.id))
          .run();
      }
    } catch (err) {
      console.warn('check_udid_certs: poll error', {
        orderCode: order.orderCode,
        err: err?.message,
      });
      await db
        .update(certOrders)
        .set({
          lastError: String(err?.message || 'Poll error').slice(0, 250),
          lastCheckedAt: now,
          updatedAt: now,
        })
        .where(eq(certOrders.id, order.id))
        .run();
    }
  }

  console.info('check_udid_certs: tick complete', {
    expiredCount: expiredUsers.length,
    polledOrders: pendingOrders.length,
    issuedCount,
    failedCount,
  });
}
