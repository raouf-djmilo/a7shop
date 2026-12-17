/**
 * A7SHOP — Wholesale Supplier Adapter Interface (`tgcloud/lib/suppliers/adapter.js`)
 *
 * Pure Modern JS + `sdk` ONLY.
 * Keeps fulfillment cleanly abstracted so external wholesale APIs (G2G, Eneba, etc.)
 * can be plugged in later without refactoring checkout or order delivery logic.
 */

import { fetch } from 'sdk';
import { KV_KEYS, getSetting } from '../config.js';
import { claimMultipleKeysAtomically } from '../db-helpers.js';

/**
 * Local SQLite Vault Supplier (bulk-imported G2G / Eneba / manual keys).
 */
export class LocalVaultSupplierAdapter {
  /**
   * Atomically claim N keys from local `inventory`.
   * @param {{ product: object, order: object }} params
   * @returns {Promise<{ ok: boolean, keys?: string[], primaryInventoryId?: number | null, instructions?: string, reason?: string }>}
   */
  async fulfill({ product, order }) {
    const claimed = await claimMultipleKeysAtomically({
      productId: product.id,
      orderId: order.id,
      telegramId: order.telegramId,
      quantity: order.quantity,
    });

    if (!claimed || claimed.length === 0) {
      return { ok: false, reason: 'OUT_OF_STOCK' };
    }

    return {
      ok: true,
      keys: claimed.map((k) => k.keyValue),
      primaryInventoryId: claimed[0].id,
      instructions:
        product.metadata?.deliveryNote ||
        'Keep your code private. Archived permanently inside A7SHOP -> Orders.',
    };
  }
}

/**
 * iOS Developer Certificate Activation Queue Supplier.
 */
export class IosCertQueueSupplierAdapter {
  /**
   * @param {{ product: object, order: object }} params
   */
  async fulfill({ product, order }) {
    const isVip = product.slug.includes('vip') || Boolean(product.metadata?.revokeProtection);
    const tierTag = isVip ? 'VIP-365D' : 'BASIC-180D';
    return {
      ok: true,
      keys: [`CERT-ORDER-${order.orderCode}-${tierTag}`],
      primaryInventoryId: null,
      instructions:
        'Open the iOS Signer tab and tap "Get UDID" if not already linked. Your certificate activation will sync automatically.',
    };
  }
}

/**
 * External Wholesale API Supplier Skeleton (plug-in ready for G2G / Eneba / custom REST).
 */
export class ExternalApiSupplierAdapter {
  /**
   * @param {{ product: object, order: object }} params
   */
  async fulfill({ product, order }) {
    const suppliers = await getSetting(KV_KEYS.SUPPLIER_SETTINGS, {});
    const cfg = product.supplierCode ? suppliers?.[product.supplierCode] : null;

    if (!cfg || !cfg.enabled || !cfg.endpoint) {
      return { ok: false, reason: 'SUPPLIER_API_NOT_CONFIGURED' };
    }

    const res = await fetch(cfg.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({
        sku: product.supplierSku,
        quantity: order.quantity,
        referenceOrderCode: order.orderCode,
      }),
    });

    if (!res.ok) {
      return { ok: false, reason: `SUPPLIER_HTTP_${res.status}` };
    }

    const data = await res.json();
    const keys = Array.isArray(data.keys) ? data.keys.map(String) : [];
    if (keys.length === 0) {
      return { ok: false, reason: 'SUPPLIER_EMPTY_KEYS' };
    }

    return {
      ok: true,
      keys,
      primaryInventoryId: null,
      supplierOrderId: data.supplierOrderId ? String(data.supplierOrderId) : undefined,
      instructions: product.metadata?.deliveryNote || 'Delivered via automated wholesale partner.',
    };
  }
}

/**
 * Digital Asset Supplier (Documents, Any Uploaded File, or Protected `.ipa` Apps).
 */
export class DigitalAssetSupplierAdapter {
  /**
   * @param {{ product: object, order: object }} params
   */
  async fulfill({ product }) {
    const meta = product.metadata && typeof product.metadata === 'object' ? product.metadata : {};
    const sourceType = String(
      meta.sourceType || (meta.ipaUrl || meta.assetUuid ? 'ipa_app' : meta.telegramFileId ? 'file' : 'document')
    );
    const ipaDeliveryMode =
      sourceType === 'ipa_app'
        ? String(meta.ipaDeliveryMode || 'install_only')
        : 'install_and_file';
    const assetUuid = typeof meta.assetUuid === 'string' && meta.assetUuid.trim() ? meta.assetUuid.trim() : null;
    const ipaUrl =
      typeof meta.ipaUrl === 'string' && meta.ipaUrl.startsWith('https://') ? meta.ipaUrl : null;
    const telegramFileId =
      typeof meta.telegramFileId === 'string' && meta.telegramFileId.trim()
        ? meta.telegramFileId.trim()
        : null;
    const documentText =
      typeof meta.documentText === 'string' && meta.documentText.trim()
        ? meta.documentText.trim()
        : null;

    // Protect install-only IPAs: never leak raw URL inside `keys` or chat
    const exposeRawIpa = sourceType !== 'ipa_app' || ipaDeliveryMode === 'install_and_file';

    return {
      ok: true,
      keys: [],
      primaryInventoryId: null,
      sourceType,
      ipaDeliveryMode,
      assetUuid,
      documentText,
      telegramFileId: exposeRawIpa ? telegramFileId : null,
      fileName: typeof meta.fileName === 'string' ? meta.fileName : null,
      ipaUrl: exposeRawIpa ? ipaUrl : null,
      hasPrivateIpa: Boolean(sourceType === 'ipa_app' && (assetUuid || ipaUrl)),
      bundleId: typeof meta.bundleId === 'string' ? meta.bundleId : null,
      version: typeof meta.version === 'string' ? meta.version : null,
      instructions:
        meta.deliveryNote ||
        (sourceType === 'ipa_app' && ipaDeliveryMode === 'install_only'
          ? 'Protected Install-Only App: tap Install in Orders to sideload on iPhone.'
          : telegramFileId || assetUuid
            ? 'Ready inside Orders and delivered in Telegram chat.'
            : 'Available immediately in Telegram chat and Orders.'),
    };
  }
}

/**
 * Resolve the right SupplierAdapter for a product's `fulfillmentType`.
 * @param {'local_stock' | 'supplier_api' | 'ios_cert_queue' | 'digital_asset'} fulfillmentType
 */
export function getSupplierAdapter(fulfillmentType) {
  switch (fulfillmentType) {
    case 'local_stock':
      return new LocalVaultSupplierAdapter();
    case 'digital_asset':
      return new DigitalAssetSupplierAdapter();
    case 'ios_cert_queue':
      return new IosCertQueueSupplierAdapter();
    case 'supplier_api':
      return new ExternalApiSupplierAdapter();
    default:
      return new LocalVaultSupplierAdapter();
  }
}
