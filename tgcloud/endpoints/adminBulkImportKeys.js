/**
 * POST /api/adminBulkImportKeys
 * Strictly server-side verified ADMIN endpoint to bulk-paste digital keys
 * (G2G / Eneba / manual) with SHA-256 deduplication and cache invalidation.
 */

import { EndpointError } from 'sdk';
import { bulkImportInventory } from '../lib/db-helpers.js';
import { requireAdminUser } from '../lib/serializers.js';

const VALID_SOURCES = new Set(['manual', 'g2g', 'eneba', 'api']);

export default async function (input, ctx) {
  await requireAdminUser(ctx);

  const productId = Number(input?.productId);
  const rawKeys = Array.isArray(input?.rawKeys) ? input.rawKeys : [];
  const supplierSource = String(input?.supplierSource || 'manual');
  const costUsdCents =
    input?.costUsdCents !== undefined && input?.costUsdCents !== null
      ? Math.max(0, Math.floor(Number(input.costUsdCents)))
      : null;

  if (!Number.isSafeInteger(productId) || productId <= 0) {
    throw new EndpointError('Invalid product ID.', { code: 'INVALID_PRODUCT' });
  }
  if (rawKeys.length === 0 || rawKeys.length > 2000) {
    throw new EndpointError('Provide between 1 and 2,000 keys per import batch.', {
      code: 'INVALID_BATCH_SIZE',
    });
  }
  if (!VALID_SOURCES.has(supplierSource)) {
    throw new EndpointError('Invalid supplier source.', { code: 'INVALID_SOURCE' });
  }

  try {
    return await bulkImportInventory({
      productId,
      rawKeys,
      supplierSource,
      costUsdCents,
    });
  } catch (err) {
    throw new EndpointError(
      err instanceof Error ? err.message : 'Bulk import failed.',
      { code: 'IMPORT_FAILED' }
    );
  }
}
