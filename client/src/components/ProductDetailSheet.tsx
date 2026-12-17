import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  CheckCircle2,
  ChevronDown,
  Minus,
  Plus,
  ShieldCheck,
  Sparkles,
  Star,
  Tag,
  Ticket,
  X,
} from 'lucide-react';
import type { Product, PromoValidationResult, UserProfile } from '../types/domain';
import { bindTelegramBackButton, haptics, openTelegramInvoice } from '../lib/telegram';
import { callServerless, ServerlessEndpointError } from '../lib/serverlessClient';
import { LIQUID_SPRING } from './LiquidGlassCard';

interface ProductDetailSheetProps {
  product: Product | null;
  user: UserProfile | null;
  onClose: () => void;
  onOpenDeviceSheet: () => void;
  onPurchased: () => Promise<void>;
  onToast: (tone: 'success' | 'error' | 'info', msg: string) => void;
}

export function ProductDetailSheet({
  product,
  user,
  onClose,
  onOpenDeviceSheet,
  onPurchased,
  onToast,
}: ProductDetailSheetProps) {
  const [paying, setPaying] = useState(false);
  const [redeemingVoucher, setRedeemingVoucher] = useState(false);
  const [quantity, setQuantity] = useState(1);

  const [promoOpen, setPromoOpen] = useState(false);
  const [promoInput, setPromoInput] = useState('');
  const [validatingPromo, setValidatingPromo] = useState(false);
  const [appliedPromo, setAppliedPromo] = useState<PromoValidationResult | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);

  useEffect(() => {
    setQuantity(1);
    setPromoOpen(false);
    setPromoInput('');
    setAppliedPromo(null);
    setPromoError(null);
  }, [product?.id]);

  useEffect(() => {
    return bindTelegramBackButton(Boolean(product), onClose);
  }, [product, onClose]);

  const canUseFreeVoucher =
    Boolean(product && product.category === 'ios_cert') &&
    (user?.freeCertVouchers ?? 0) > 0;

  const isLocalStock = product?.fulfillmentType === 'local_stock';
  const maxQty = isLocalStock ? Math.max(1, Math.min(10, product?.availableStock ?? 1)) : 1;
  const safeQty = Math.min(quantity, maxQty);
  const baseSubtotalStars = (product?.priceStars ?? 0) * safeQty;
  const finalStars = appliedPromo ? appliedPromo.finalStars : baseSubtotalStars;

  const handleChangeQuantity = (delta: number) => {
    const next = Math.max(1, Math.min(maxQty, safeQty + delta));
    if (next === safeQty) return;
    haptics.selection();
    setQuantity(next);
    if (appliedPromo) {
      setAppliedPromo(null);
      setPromoError('Promo cleared after quantity change. Re-apply if needed.');
    }
  };

  const handleApplyPromo = async () => {
    if (!product || validatingPromo) return;
    const trimmed = promoInput.trim().toUpperCase();
    if (!trimmed) {
      setPromoError('Enter a promo code first.');
      return;
    }

    haptics.impact('light');
    setValidatingPromo(true);
    setPromoError(null);

    try {
      const res = await callServerless('validatePromoCode', {
        code: trimmed,
        productId: product.id,
        quantity: safeQty,
      });
      setAppliedPromo(res);
      setPromoInput(res.code);
      haptics.notify('success');
      onToast('success', `Code ${res.code} applied! Saved ${res.discountStars} Stars.`);
    } catch (err) {
      setAppliedPromo(null);
      const message =
        err instanceof ServerlessEndpointError ? err.message : 'Invalid promo code.';
      setPromoError(message);
      haptics.notify('error');
    } finally {
      setValidatingPromo(false);
    }
  };

  const handleRedeemVoucher = async () => {
    if (!product || redeemingVoucher) return;
    if (!user?.udid) {
      haptics.notify('warning');
      onToast('info', 'Verify your iPhone UDID first so we can bind your free certificate.');
      onClose();
      onOpenDeviceSheet();
      return;
    }

    haptics.impact('medium');
    setRedeemingVoucher(true);
    try {
      const res = await callServerless('redeemFreeCertVoucher', { productId: product.id });
      haptics.notify('success');
      onToast('success', `Voucher redeemed! Order ${res.order.orderCode} queued.`);
      await onPurchased();
      onClose();
    } catch (err) {
      const message =
        err instanceof ServerlessEndpointError
          ? err.message
          : 'Could not redeem free certificate voucher.';
      onToast('error', message);
    } finally {
      setRedeemingVoucher(false);
    }
  };

  const handleCheckoutStars = async () => {
    if (!product || paying) return;
    haptics.impact('medium');
    setPaying(true);

    try {
      if (finalStars <= 0) {
        await callServerless('claimFreeProduct', {
          productId: product.id,
          quantity: safeQty,
          ...(appliedPromo ? { promoCode: appliedPromo.code } : {}),
        });
        haptics.notify('success');
        onToast('success', `${product.title} delivered to Telegram & Orders!`);
        await onPurchased();
        onClose();
        return;
      }

      const invoice = await callServerless('createStarsInvoice', {
        productId: product.id,
        quantity: safeQty,
        ...(appliedPromo ? { promoCode: appliedPromo.code } : {}),
      });

      const status = await openTelegramInvoice(invoice.invoiceUrl);

      if (status === 'paid') {
        haptics.notify('success');
        onToast('success', `Order ${invoice.orderCode} confirmed!`);
        await onPurchased();
        onClose();
      } else if (status === 'cancelled') {
        onToast('info', 'Checkout cancelled.');
      } else {
        haptics.notify('error');
        onToast('error', `Payment ${status}. Please try again.`);
      }
    } catch (err) {
      const message =
        err instanceof ServerlessEndpointError ? err.message : 'Could not complete order.';
      onToast('error', message);
    } finally {
      setPaying(false);
    }
  };

  const ipaDeliveryMode =
    product?.metadata?.sourceType === 'ipa_app'
      ? product.metadata.ipaDeliveryMode || 'install_only'
      : null;

  return (
    <AnimatePresence>
      {product && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-950/60 backdrop-blur-md"
          />

          <motion.div
            initial={{ scale: 0.94, opacity: 0, y: 12 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.94, opacity: 0, y: 12 }}
            transition={LIQUID_SPRING}
            className="liquid-glass-modal relative z-10 w-full max-w-sm rounded-[28px] p-5 max-h-[85dvh] overflow-y-auto space-y-3.5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                {product.iconUrl && (
                  <img
                    src={product.iconUrl}
                    alt={product.title}
                    className="h-12 w-12 rounded-[14px] object-cover shrink-0 shadow-sm"
                  />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap mb-0.5">
                    {product.metadata?.sourceType && (
                      <span
                        className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={{
                          background: 'var(--lg-surface-subtle)',
                          border: '1px solid var(--lg-border)',
                          color: 'var(--lg-text-secondary)',
                        }}
                      >
                        {product.metadata.sourceType === 'ipa_app'
                          ? `iOS App${product.metadata.version ? ` • v${product.metadata.version}` : ''}`
                          : product.metadata.sourceType === 'codes'
                            ? 'License / Code'
                            : product.metadata.sourceType === 'file'
                              ? 'Downloadable File'
                              : 'Document'}
                      </span>
                    )}
                    <span
                      className="text-[11px] font-medium"
                      style={{ color: product.inStock ? 'var(--lg-text-secondary)' : '#e11d48' }}
                    >
                      {product.inStock
                        ? isLocalStock
                          ? `${product.availableStock} in stock`
                          : 'Instant'
                        : 'Out of stock'}
                    </span>
                  </div>
                  <h2 className="text-[17.5px] font-bold tracking-tight leading-snug">
                    {product.title}
                  </h2>
                  {product.subtitle && (
                    <p className="text-[12px] mt-0.5" style={{ color: 'var(--lg-text-secondary)' }}>
                      {product.subtitle}
                    </p>
                  )}
                </div>
              </div>

              <button
                type="button"
                aria-label="Close product details"
                onClick={() => {
                  haptics.impact('soft');
                  onClose();
                }}
                className="h-8 w-8 rounded-full flex items-center justify-center shrink-0"
                style={{
                  background: 'var(--lg-btn-sec-bg)',
                  border: '1px solid var(--lg-btn-sec-border)',
                  color: 'var(--lg-btn-sec-text)',
                }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-[13px] leading-relaxed" style={{ color: 'var(--lg-text-secondary)' }}>
              {product.description}
            </p>

            {ipaDeliveryMode && (
              <div
                className="rounded-[14px] px-3 py-2 text-[11.5px] flex items-center gap-2"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                  color: 'var(--lg-text-secondary)',
                }}
              >
                <ShieldCheck className="h-4 w-4 text-sky-500 shrink-0" />
                <span>
                  {ipaDeliveryMode === 'install_only'
                    ? 'Protected Install: installs on iPhone via A7 Pass without exposing the raw IPA file.'
                    : 'Full Access: install on iPhone + download the raw .ipa file.'}
                </span>
              </div>
            )}

            {product.metadata?.features && product.metadata.features.length > 0 && (
              <ul className="space-y-1.5">
                {product.metadata.features.map((feat) => (
                  <li key={feat} className="flex items-center gap-2 text-[12px]">
                    <CheckCircle2 className="h-4 w-4 text-sky-500 shrink-0" />
                    <span>{feat}</span>
                  </li>
                ))}
              </ul>
            )}

            {/* Quantity Stepper for Coded Stock Products */}
            {isLocalStock && product.inStock && (
              <div
                className="rounded-[16px] px-3.5 py-2.5 flex items-center justify-between"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <span className="text-[12.5px] font-semibold">Quantity</span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    aria-label="Decrease quantity"
                    disabled={safeQty <= 1}
                    onClick={() => handleChangeQuantity(-1)}
                    className="h-7 w-7 rounded-full flex items-center justify-center disabled:opacity-35"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                    }}
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-6 text-center text-[13.5px] font-bold">{safeQty}</span>
                  <button
                    type="button"
                    aria-label="Increase quantity"
                    disabled={safeQty >= maxQty}
                    onClick={() => handleChangeQuantity(1)}
                    className="h-7 w-7 rounded-full flex items-center justify-center disabled:opacity-35"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {canUseFreeVoucher && (
              <div
                className="rounded-[16px] p-3 space-y-2"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2 text-[12px] font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    <Ticket className="h-4 w-4 text-sky-500" />
                    {user?.freeCertVouchers} Free Cert Voucher
                  </span>
                  <span style={{ color: 'var(--lg-accent)' }}>0 Stars</span>
                </div>
                <button
                  type="button"
                  disabled={redeemingVoucher || !product.inStock}
                  onClick={() => void handleRedeemVoucher()}
                  className="w-full rounded-full py-2 px-4 text-[12.5px] font-semibold text-white bg-sky-600 disabled:opacity-45"
                >
                  {redeemingVoucher ? 'Redeeming...' : 'Redeem Voucher'}
                </button>
              </div>
            )}

            {baseSubtotalStars > 0 && (
              <div>
                {appliedPromo ? (
                  <div
                    className="rounded-[14px] px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border)',
                    }}
                  >
                    <span className="font-semibold truncate">
                      {appliedPromo.code} • -{appliedPromo.discountStars.toLocaleString()} Stars
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setAppliedPromo(null);
                        setPromoError(null);
                        setPromoInput('');
                      }}
                      className="text-[11px] font-semibold text-sky-600 shrink-0"
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        haptics.selection();
                        setPromoOpen((v) => !v);
                      }}
                      className="inline-flex items-center gap-1.5 text-[12px] font-medium"
                      style={{ color: 'var(--lg-text-secondary)' }}
                    >
                      <Tag className="h-3.5 w-3.5 text-sky-500" />
                      <span>Promo code</span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform ${promoOpen ? 'rotate-180' : ''}`}
                      />
                    </button>
                    {promoOpen && (
                      <div className="mt-2 space-y-1.5">
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={promoInput}
                            onChange={(e) => {
                              setPromoInput(e.target.value.toUpperCase());
                              setPromoError(null);
                            }}
                            placeholder="CODE"
                            className="liquid-input flex-1 rounded-[12px] px-3 py-2 text-[12px] font-mono uppercase"
                          />
                          <button
                            type="button"
                            disabled={validatingPromo || !promoInput.trim()}
                            onClick={() => void handleApplyPromo()}
                            className="rounded-[12px] px-3.5 py-2 text-[12px] font-semibold text-white bg-sky-600 disabled:opacity-45 shrink-0"
                          >
                            {validatingPromo ? '...' : 'Apply'}
                          </button>
                        </div>
                        {promoError && <p className="text-[11px] text-rose-500">{promoError}</p>}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Clean Apple Checkout Bar (Zero Neon Glow) */}
            <div
              className="rounded-[18px] p-3 flex items-center justify-between gap-3"
              style={{
                background: 'var(--lg-surface-subtle)',
                border: '1px solid var(--lg-border)',
              }}
            >
              <div>
                <div className="flex items-center gap-1.5">
                  {finalStars > 0 && <Star className="h-4 w-4 text-amber-500 fill-amber-500" />}
                  {appliedPromo && appliedPromo.discountStars > 0 && (
                    <span className="text-[12px] line-through" style={{ color: 'var(--lg-text-muted)' }}>
                      {baseSubtotalStars.toLocaleString()}
                    </span>
                  )}
                  <span className="text-[18px] font-bold tracking-tight">
                    {finalStars === 0 ? 'Free' : finalStars.toLocaleString()}
                  </span>
                  {finalStars > 0 && (
                    <span className="text-[11.5px] font-medium" style={{ color: 'var(--lg-text-muted)' }}>
                      Stars
                    </span>
                  )}
                </div>
                {safeQty > 1 && (
                  <p className="text-[10.5px]" style={{ color: 'var(--lg-text-muted)' }}>
                    {safeQty} items selected
                  </p>
                )}
              </div>

              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                transition={LIQUID_SPRING}
                disabled={!product.inStock || paying}
                onClick={handleCheckoutStars}
                className="flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-[13px] font-semibold text-white bg-[#007AFF] shadow-sm disabled:opacity-45"
              >
                {paying ? (
                  <>
                    <Sparkles className="h-4 w-4 animate-spin" />
                    <span>{finalStars === 0 ? 'Delivering...' : 'Opening...'}</span>
                  </>
                ) : (
                  <span>{finalStars === 0 ? 'Get Free' : 'Pay with Stars'}</span>
                )}
              </motion.button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
