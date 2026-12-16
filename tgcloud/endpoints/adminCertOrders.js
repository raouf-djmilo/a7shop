/**
 * POST /api/adminCertOrders
 * Strictly server-side verified ADMIN endpoint to view the live `cert_orders` queue
 * and manually trigger a "Re-check / Retry" on any pending or failed order.
 */

import { db, EndpointError } from 'sdk';
import { desc, eq } from 'sdk/db';
import { certOrders, certSuppliers } from '../schema.js';
import {
  buildAdapterForSupplierRow,
  submitCertOrderWithFailover,
  verifyAndDeliverCertOrder,
} from '../lib/certs/provider.js';
import { requireAdminUser, toIso } from '../lib/serializers.js';

function serializeCertOrder(row) {
  return {
    id: Number(row.id),
    orderCode: String(row.orderCode),
    telegramId: Number(row.telegramId),
    udid: String(row.udid),
    deviceModel: row.deviceModel ?? null,
    supplierId: row.supplierId ? Number(row.supplierId) : null,
    supplierOrderId: row.supplierOrderId ?? null,
    tier: row.tier,
    status: row.status,
    attempts: Number(row.attempts || 0),
    lastError: row.lastError ?? null,
    warrantyExpiresAt: toIso(row.warrantyExpiresAt),
    lastCheckedAt: toIso(row.lastCheckedAt),
    createdAt: toIso(row.createdAt),
  };
}

export default async function (input, ctx) {
  await requireAdminUser(ctx);

  const action = String(input?.action || 'list');

  if (action === 'list') {
    const rows = await db
      .select()
      .from(certOrders)
      .orderBy(desc(certOrders.createdAt))
      .limit(30)
      .all();
    return { certOrders: rows.map(serializeCertOrder) };
  }

  if (action === 'retry') {
    const certOrderId = Number(input?.certOrderId);
    if (!Number.isSafeInteger(certOrderId) || certOrderId <= 0) {
      throw new EndpointError('Invalid certOrderId.', { code: 'INVALID_ID' });
    }

    const row = await db
      .select()
      .from(certOrders)
      .where(eq(certOrders.id, certOrderId))
      .get();
    if (!row) throw new EndpointError('Certificate order not found.', { code: 'NOT_FOUND' });

    if (row.status === 'issued') {
      return { status: 'issued', certOrder: serializeCertOrder(row) };
    }

    if (row.supplierId && row.supplierOrderId && row.status === 'processing_72h') {
      const sup = await db
        .select()
        .from(certSuppliers)
        .where(eq(certSuppliers.id, row.supplierId))
        .get();
      if (sup) {
        const adapter = await buildAdapterForSupplierRow(sup);
        if (typeof adapter.pollOrderStatus === 'function') {
          const poll = await adapter.pollOrderStatus({
            supplierOrderId: row.supplierOrderId,
            udid: row.udid,
          });
          if (poll.status === 'verifying' && poll.bundle) {
            await verifyAndDeliverCertOrder(row, poll.bundle);
          } else {
            await db
              .update(certOrders)
              .set({
                status: poll.status,
                lastError: poll.error ? String(poll.error).slice(0, 250) : null,
                lastCheckedAt: new Date(),
                updatedAt: new Date(),
              })
              .where(eq(certOrders.id, row.id))
              .run();
          }
        }
      }
    } else {
      await submitCertOrderWithFailover(row);
    }

    const refreshed = await db
      .select()
      .from(certOrders)
      .where(eq(certOrders.id, row.id))
      .get();

    return {
      status: refreshed?.status || row.status,
      certOrder: serializeCertOrder(refreshed || row),
    };
  }

  throw new EndpointError(`Unknown action: ${action}`, { code: 'INVALID_ACTION' });
}
