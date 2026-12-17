/**
 * POST /api/adminGetDashboard
 * Strictly server-side verified ADMIN endpoint returning marketplace KPIs and recent signing jobs.
 */

import { db } from 'sdk';
import { desc, eq, sql } from 'sdk/db';
import { orders, signingJobs, users } from '../schema.js';
import { KV_KEYS, getSetting } from '../lib/config.js';
import { getCatalogWithStock } from '../lib/db-helpers.js';
import { requireAdminUser, serializeProduct, serializeSigningJob } from '../lib/serializers.js';

export default async function (_input, ctx) {
  await requireAdminUser(ctx);

  const [
    totalUsers,
    totalOrders,
    revenueRow,
    activeSigningJobs,
    catalog,
    recentJobs,
    maintenanceMode,
  ] = await Promise.all([
    db.$count(users),
    db.$count(orders, eq(orders.status, 'delivered')),
    db.get(sql`
      SELECT COALESCE(SUM(amount), 0) AS total_stars
      FROM orders
      WHERE status = 'delivered' AND currency = 'XTR'
    `),
    db.$count(
      signingJobs,
      sql`${signingJobs.status} IN ('uploading', 'queued', 'signing', 'ready')`
    ),
    getCatalogWithStock({ includeInactive: true, bypassCache: true }),
    db
      .select()
      .from(signingJobs)
      .orderBy(desc(signingJobs.createdAt))
      .limit(15)
      .all(),
    getSetting(KV_KEYS.MAINTENANCE_MODE, false),
  ]);

  const lowStockProducts = catalog.filter(
    (p) => p.isActive && p.fulfillmentType === 'local_stock' && p.availableStock < 10
  ).length;

  return {
    stats: {
      totalUsers,
      totalOrders,
      totalRevenueStars: Number(revenueRow?.total_stars ?? 0),
      activeSigningJobs,
      lowStockProducts,
      maintenanceMode: Boolean(maintenanceMode),
    },
    recentJobs: recentJobs.map(serializeSigningJob),
    products: catalog.map(serializeProduct),
  };
}
