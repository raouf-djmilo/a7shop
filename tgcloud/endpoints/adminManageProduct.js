/**
 * POST /api/adminManageProduct
 * Strictly server-side verified ADMIN endpoint to update price (including 0 Stars),
 * active visibility, image, or source metadata of an existing product.
 */

import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { products } from '../schema.js';
import { invalidateCatalogCache } from '../lib/config.js';
import { getCatalogWithStock } from '../lib/db-helpers.js';
import { requireAdminUser, serializeProduct } from '../lib/serializers.js';

export default async function (input, ctx) {
  await requireAdminUser(ctx);

  const productId = Number(input?.productId);
  if (!Number.isSafeInteger(productId) || productId <= 0) {
    throw new EndpointError('Invalid product ID.', { code: 'INVALID_PRODUCT' });
  }

  const existing = await db.select().from(products).where(eq(products.id, productId)).get();
  if (!existing) {
    throw new EndpointError('Product not found.', { code: 'PRODUCT_NOT_FOUND' });
  }

  const patch = { updatedAt: new Date() };
  if (typeof input?.isActive === 'boolean') {
    patch.isActive = input.isActive;
  }
  if (input?.priceStars !== undefined) {
    const nextStars = Math.floor(Number(input.priceStars));
    if (!Number.isSafeInteger(nextStars) || nextStars < 0 || nextStars > 100000) {
      throw new EndpointError('Stars price must be between 0 and 100,000.', { code: 'INVALID_PRICE' });
    }
    patch.priceStars = nextStars;
  }
  if (typeof input?.title === 'string' && input.title.trim()) {
    patch.title = input.title.trim().slice(0, 80);
  }
  if (typeof input?.subtitle === 'string') {
    patch.subtitle = input.subtitle.trim() ? input.subtitle.trim().slice(0, 120) : null;
  }
  if (typeof input?.description === 'string' && input.description.trim()) {
    patch.description = input.description.trim().slice(0, 2000);
  }
  if (input?.iconUrl !== undefined) {
    const rawIcon = typeof input.iconUrl === 'string' ? input.iconUrl.trim() : '';
    if (!rawIcon) {
      patch.iconUrl = null;
    } else if (
      (rawIcon.startsWith('https://') && rawIcon.length <= 512) ||
      (/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,/i.test(rawIcon) && rawIcon.length <= 45000)
    ) {
      patch.iconUrl = rawIcon;
    }
  }
  if (input?.metadata && typeof input.metadata === 'object') {
    patch.metadata = {
      ...(existing.metadata && typeof existing.metadata === 'object' ? existing.metadata : {}),
      ...input.metadata,
    };
  }

  await db.update(products).set(patch).where(eq(products.id, productId)).run();
  await invalidateCatalogCache();

  const updatedList = await getCatalogWithStock({ includeInactive: true, bypassCache: true });
  const fresh = updatedList.find((p) => Number(p.id) === productId);

  return {
    ok: true,
    product: fresh ? serializeProduct(fresh) : null,
  };
}
