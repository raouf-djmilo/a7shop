/**
 * A7SHOP — Payment Architecture (`tgcloud/lib/payments/adapter.js`)
 *
 * Pure Modern JS + Telegram Serverless `sdk` ONLY (zero npm imports).
 * - Active Now: `TelegramStarsAdapter` (`XTR`) via native Bot API `createInvoiceLink`,
 *   `answerPreCheckoutQuery`, and `refundStarPayment`.
 * - Future-Ready: `PayPalAdapter` skeleton implementing the exact same interface so
 *   PayPal REST API + Cloudflare Edge Worker Webhook can be enabled via KV without refactoring.
 */

import { api, fetch, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { db } from 'sdk';
import { products } from '../../schema.js';
import {
  KV_KEYS,
  getSetting,
  signHmacSha256,
  verifyHmacSha256,
} from '../config.js';
import {
  getAvailableStockCount,
  getOrderByInvoicePayload,
} from '../db-helpers.js';

/**
 * Base PaymentAdapter contract.
 */
export class PaymentAdapter {
  /** @param {string} providerName */
  constructor(providerName) {
    this.providerName = providerName;
  }

  /**
   * @param {{ order: object, product: object, telegramId: number }} _params
   * @returns {Promise<{ invoiceUrl: string, currency: string, amount: number }>}
   */
  async createCheckout(_params) {
    throw new Error(`${this.providerName}.createCheckout() not implemented`);
  }
}

/**
 * Native Telegram Stars (`XTR`) Payment Adapter.
 * Uses zero provider_token per Telegram Bot API Digital Goods specification.
 */
export class TelegramStarsAdapter extends PaymentAdapter {
  constructor() {
    super('telegram_stars');
  }

  /**
   * Generate a native Telegram Stars (`XTR`) invoice link via Bot API.
   * @param {{ order: object, product: object, telegramId: number }} params
   */
  async createCheckout({ order, product }) {
    const title = String(product.title).slice(0, 32);
    const description = String(
      product.subtitle || product.description || 'A7SHOP Digital Product'
    ).slice(0, 255);

    const invoiceUrl = await api.createInvoiceLink({
      title,
      description,
      payload: order.invoicePayload,
      provider_token: '', // Must be empty string for Telegram Stars (XTR)
      currency: 'XTR',
      prices: [
        {
          label: `${title} ×${order.quantity}`,
          amount: Number(order.amount),
        },
      ],
    });

    return {
      invoiceUrl,
      currency: 'XTR',
      amount: Number(order.amount),
    };
  }

  /**
   * Fast (<10s) server-side verification for `pre_checkout_query`.
   * Prevents out-of-stock captures, duplicate captures, or price tampering.
   *
   * @param {object} preCheckoutQuery
   * @returns {Promise<{ ok: boolean, errorMessage?: string, order?: object }>}
   */
  async validatePreCheckout(preCheckoutQuery) {
    const payload = String(preCheckoutQuery.invoice_payload || '');
    const currency = String(preCheckoutQuery.currency || '');
    const totalAmount = Number(preCheckoutQuery.total_amount || 0);
    const buyerId = Number(preCheckoutQuery.from?.id || 0);

    if (currency !== 'XTR') {
      return { ok: false, errorMessage: 'Unsupported payment currency.' };
    }

    const order = await getOrderByInvoicePayload(payload);
    if (!order) {
      return { ok: false, errorMessage: 'Order session expired. Please try again.' };
    }

    if (order.telegramId !== buyerId) {
      return { ok: false, errorMessage: 'Order does not belong to this Telegram account.' };
    }

    if (order.status !== 'pending') {
      return { ok: false, errorMessage: 'This order has already been processed.' };
    }

    if (order.amount !== totalAmount) {
      return { ok: false, errorMessage: 'Price mismatch detected. Please refresh the store.' };
    }

    const product = await db
      .select()
      .from(products)
      .where(eq(products.id, order.productId))
      .get();

    if (!product || !product.isActive) {
      return { ok: false, errorMessage: 'This product is no longer available.' };
    }

    if (product.fulfillmentType === 'local_stock') {
      const available = await getAvailableStockCount(product.id);
      if (available < order.quantity) {
        return {
          ok: false,
          errorMessage: 'Sorry, this item just sold out! No Stars were charged.',
        };
      }
    }

    return { ok: true, order };
  }

  /**
   * Automatic safety refund for Telegram Stars if post-payment fulfillment fails.
   *
   * @param {{ telegramId: number, telegramPaymentChargeId: string }} params
   */
  async refundPayment({ telegramId, telegramPaymentChargeId }) {
    return api.refundStarPayment({
      user_id: Number(telegramId),
      telegram_payment_charge_id: String(telegramPaymentChargeId),
    });
  }
}

/**
 * Future-Ready PayPal REST API Adapter Skeleton.
 * Routes checkout creation & webhook verification through Cloudflare Edge Worker (`edge-worker/`)
 * using HMAC-SHA256 authenticated server-to-server calls.
 */
export class PayPalAdapter extends PaymentAdapter {
  constructor() {
    super('paypal');
  }

  /**
   * Create a PayPal external checkout session via Edge Worker.
   * @param {{ order: object, product: object, telegramId: number }} params
   */
  async createCheckout({ order, product, telegramId }) {
    const enabled = await getSetting(KV_KEYS.PAYPAL_ENABLED, false);
    if (!enabled) {
      throw new EndpointError(
        'PayPal checkout is currently disabled. Please pay with Telegram Stars.',
        { code: 'PROVIDER_DISABLED' }
      );
    }

    const edgeUrl = await getSetting(KV_KEYS.EDGE_WORKER_URL, null);
    const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);
    if (!edgeUrl || !hmacSecret) {
      throw new EndpointError('PayPal edge gateway is not configured.', {
        code: 'EDGE_NOT_CONFIGURED',
      });
    }

    const bodyObj = {
      orderCode: order.orderCode,
      invoicePayload: order.invoicePayload,
      telegramId,
      title: product.title,
      amountUsdCents: Number(order.amount),
      quantity: Number(order.quantity),
    };
    const bodyText = JSON.stringify(bodyObj);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = await signHmacSha256(hmacSecret, `${timestamp}.${bodyText}`);

    const res = await fetch(`${String(edgeUrl).replace(/\/+$/, '')}/internal/paypal/create-order`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-A7-Timestamp': timestamp,
        'X-A7-Signature': signature,
      },
      body: bodyText,
    });

    if (!res.ok) {
      throw new EndpointError('Failed to initialize PayPal checkout session.', {
        code: 'PAYPAL_INIT_FAILED',
        status: res.status,
      });
    }

    const data = await res.json();
    return {
      invoiceUrl: String(data.approveUrl),
      currency: 'USD',
      amount: Number(order.amount),
    };
  }

  /**
   * Verify an HMAC-signed PayPal webhook event forwarded by Cloudflare Edge Worker.
   * @param {{ rawBody: string, timestamp: string, signature: string }} params
   */
  async verifyForwardedWebhook({ rawBody, timestamp, signature }) {
    const hmacSecret = await getSetting(KV_KEYS.HMAC_SECRET, null);
    if (!hmacSecret) return false;

    const ageSec = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
    if (!Number.isFinite(ageSec) || ageSec > 300) return false;

    return verifyHmacSha256(hmacSecret, `${timestamp}.${rawBody}`, signature);
  }
}

/**
 * Factory returning the active PaymentAdapter instance by provider key.
 * @param {'telegram_stars' | 'paypal'} provider
 */
export function getPaymentAdapter(provider = 'telegram_stars') {
  switch (provider) {
    case 'telegram_stars':
      return new TelegramStarsAdapter();
    case 'paypal':
      return new PayPalAdapter();
    default:
      throw new EndpointError(`Unsupported payment provider: ${provider}`, {
        code: 'INVALID_PROVIDER',
      });
  }
}
