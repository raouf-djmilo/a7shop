/**
 * POST /api/getCatalog
 * Returns KV/cache-backed active products with real-time stock counts.
 */

import { EndpointError } from 'sdk';
import { getCatalogWithStock } from '../lib/db-helpers.js';
import { requireTgUser, serializeProduct } from '../lib/serializers.js';

const VALID_CATEGORIES = new Set([
  'all',
  'ios_cert',
  'gaming',
  'software',
  'subscription',
  'gift_card',
]);

export default async function (input, ctx) {
  requireTgUser(ctx);

  const rawCategory = typeof input?.category === 'string' ? input.category : 'all';
  if (!VALID_CATEGORIES.has(rawCategory)) {
    throw new EndpointError('Invalid product category.', {
      code: 'INVALID_CATEGORY',
    });
  }

  const rows = await getCatalogWithStock({
    category: rawCategory === 'all' ? null : rawCategory,
  });

  return {
    products: rows.map(serializeProduct),
  };
}
