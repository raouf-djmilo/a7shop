/**
 * POST /api/adminDeleteProduct
 * Strictly server-side verified ADMIN endpoint to delete (or archive if orders exist) a product.
 */

import { EndpointError } from 'sdk';
import { deleteOrArchiveProduct } from '../lib/db-helpers.js';
import { requireAdminUser } from '../lib/serializers.js';

export default async function (input, ctx) {
  await requireAdminUser(ctx);

  const productId = Number(input?.productId);
  if (!Number.isSafeInteger(productId) || productId <= 0) {
    throw new EndpointError('Invalid product ID.', { code: 'INVALID_PRODUCT' });
  }

  const result = await deleteOrArchiveProduct(productId);
  return { ok: true, productId, action: result.action };
}
