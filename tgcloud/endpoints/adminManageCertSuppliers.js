/**
 * POST /api/adminManageCertSuppliers
 * Strictly server-side verified ADMIN endpoint to list, create, toggle, test, or delete
 * Wholesale Certificate API suppliers in `cert_suppliers` (API keys stored AES-256-GCM encrypted).
 */

import { db, EndpointError } from 'sdk';
import { asc, eq } from 'sdk/db';
import { certSuppliers } from '../schema.js';
import { parseSafeHttpsUrl } from '../lib/config.js';
import { buildAdapterForSupplierRow } from '../lib/certs/provider.js';
import { encryptVaultSecret } from '../lib/vault-crypto.js';
import { requireAdminUser, toIso } from '../lib/serializers.js';

function serializeSupplier(row) {
  return {
    id: Number(row.id),
    name: String(row.name),
    adapterType: row.adapterType,
    baseUrl: String(row.baseUrl),
    priority: Number(row.priority || 10),
    tierMappingJson: row.tierMappingJson ?? null,
    isActive: Boolean(row.isActive),
    lastBalance: row.lastBalance ?? null,
    lastError: row.lastError ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export default async function (input, ctx) {
  await requireAdminUser(ctx);

  const action = String(input?.action || 'list');

  if (action === 'list') {
    const rows = await db
      .select()
      .from(certSuppliers)
      .orderBy(asc(certSuppliers.priority), asc(certSuppliers.id))
      .all();
    return { suppliers: rows.map(serializeSupplier) };
  }

  if (action === 'create') {
    const name = String(input?.name || '').trim().slice(0, 64);
    const adapterType = input?.adapterType === 'apple_asc_p8' ? 'apple_asc_p8' : 'generic_rest';
    const rawUrl = String(input?.baseUrl || '').trim();
    const apiKey = String(input?.apiKey || '').trim();
    const priority = Math.max(1, Math.min(999, Math.floor(Number(input?.priority ?? 10))));

    if (!name) throw new EndpointError('Supplier name is required.', { code: 'INVALID_NAME' });
    if (!apiKey) throw new EndpointError('API key / credential is required.', { code: 'INVALID_KEY' });

    const parsed = parseSafeHttpsUrl(rawUrl);
    if (!parsed.ok) {
      throw new EndpointError(parsed.reason, { code: 'INVALID_URL' });
    }

    const encryptedApiKey = await encryptVaultSecret(apiKey);
    const tierMappingJson =
      input?.tierMappingJson && typeof input.tierMappingJson === 'object'
        ? input.tierMappingJson
        : null;

    const [created] = await db
      .insert(certSuppliers)
      .values({
        name,
        adapterType,
        baseUrl: parsed.url.replace(/\/+$/, ''),
        encryptedApiKey,
        priority,
        tierMappingJson,
        isActive: true,
      })
      .returning();

    return { supplier: serializeSupplier(created) };
  }

  const supplierId = Number(input?.supplierId);
  if (!Number.isSafeInteger(supplierId) || supplierId <= 0) {
    throw new EndpointError('Invalid supplierId.', { code: 'INVALID_ID' });
  }

  if (action === 'toggle') {
    const existing = await db
      .select()
      .from(certSuppliers)
      .where(eq(certSuppliers.id, supplierId))
      .get();
    if (!existing) throw new EndpointError('Supplier not found.', { code: 'NOT_FOUND' });

    const [updated] = await db
      .update(certSuppliers)
      .set({ isActive: !existing.isActive, updatedAt: new Date() })
      .where(eq(certSuppliers.id, supplierId))
      .returning();
    return { supplier: serializeSupplier(updated) };
  }

  if (action === 'delete') {
    await db.delete(certSuppliers).where(eq(certSuppliers.id, supplierId)).run();
    return { deleted: true, supplierId };
  }

  if (action === 'test') {
    const existing = await db
      .select()
      .from(certSuppliers)
      .where(eq(certSuppliers.id, supplierId))
      .get();
    if (!existing) throw new EndpointError('Supplier not found.', { code: 'NOT_FOUND' });

    try {
      const adapter = await buildAdapterForSupplierRow(existing);
      const balance =
        typeof adapter.checkBalance === 'function' ? await adapter.checkBalance() : 'Configured';
      const [updated] = await db
        .update(certSuppliers)
        .set({ lastBalance: balance, lastError: null, updatedAt: new Date() })
        .where(eq(certSuppliers.id, supplierId))
        .returning();
      return { ok: true, supplier: serializeSupplier(updated) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection test failed';
      const [updated] = await db
        .update(certSuppliers)
        .set({ lastError: msg.slice(0, 250), updatedAt: new Date() })
        .where(eq(certSuppliers.id, supplierId))
        .returning();
      return { ok: false, error: msg, supplier: serializeSupplier(updated) };
    }
  }

  throw new EndpointError(`Unknown action: ${action}`, { code: 'INVALID_ACTION' });
}
