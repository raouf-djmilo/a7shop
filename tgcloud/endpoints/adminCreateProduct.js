/**
 * POST /api/adminCreateProduct
 * Strictly server-side verified ADMIN endpoint to publish a new digital product
 * or iOS Developer Certificate tier and invalidate the hot catalog cache.
 */

import { db, EndpointError } from 'sdk';
import { products } from '../schema.js';
import { invalidateCatalogCache, randomHex } from '../lib/config.js';
import { requireAdminUser, serializeProduct } from '../lib/serializers.js';

const VALID_CATEGORIES = new Set([
  'ios_cert',
  'gaming',
  'software',
  'subscription',
  'gift_card',
]);

const VALID_FULFILLMENT = new Set([
  'local_stock',
  'supplier_api',
  'ios_cert_queue',
]);

export default async function (input, ctx) {
  await requireAdminUser(ctx);

  const title = String(input?.title || '').trim();
  const subtitle = typeof input?.subtitle === 'string' && input.subtitle.trim()
    ? input.subtitle.trim().slice(0, 120)
    : null;
  const description = String(input?.description || '').trim();
  const category = String(input?.category || '');
  const badge = typeof input?.badge === 'string' && input.badge.trim()
    ? input.badge.trim().slice(0, 20).toUpperCase()
    : 'NEW';
  const priceStars = Math.floor(Number(input?.priceStars || 0));
  const priceUsdCents = Math.max(0, Math.floor(Number(input?.priceUsdCents || 0)));
  const fulfillmentType = String(input?.fulfillmentType || 'local_stock');

  if (!title || title.length > 80) {
    throw new EndpointError('Product title must be 1-80 characters.', { code: 'INVALID_TITLE' });
  }
  if (!description || description.length > 2000) {
    throw new EndpointError('Product description must be 1-2000 characters.', {
      code: 'INVALID_DESCRIPTION',
    });
  }
  if (!VALID_CATEGORIES.has(category)) {
    throw new EndpointError('Invalid product category.', { code: 'INVALID_CATEGORY' });
  }
  if (!VALID_FULFILLMENT.has(fulfillmentType)) {
    throw new EndpointError('Invalid fulfillment type.', { code: 'INVALID_FULFILLMENT' });
  }
  if (!Number.isSafeInteger(priceStars) || priceStars <= 0) {
    throw new EndpointError('Stars price must be a positive integer.', { code: 'INVALID_PRICE' });
  }

  const slugBase = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const slug = `${slugBase || 'product'}-${randomHex(3)}`;

  const [created] = await db
    .insert(products)
    .values({
      slug,
      title,
      subtitle,
      description,
      category,
      badge,
      priceStars,
      priceUsdCents,
      fulfillmentType,
      metadata: input?.metadata && typeof input.metadata === 'object' ? input.metadata : null,
      isActive: true,
    })
    .returning();

  await invalidateCatalogCache();

  return {
    product: serializeProduct({
      ...created,
      availableStock: fulfillmentType === 'local_stock' ? 0 : 999,
      inStock: fulfillmentType !== 'local_stock',
    }),
  };
}
