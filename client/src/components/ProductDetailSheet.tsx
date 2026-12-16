import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  CheckCircle2,
  ChevronDown,
  ShieldCheck,
  Sparkles,
  Star,
  Tag,
  Ticket,
  X,
  Zap,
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

  // Collapsible promo code state
  const [promoOpen, setPromoOpen] = useState(false);
  const [promoInput, setPromoInput] = useState('');
  const [validatingPromo, setValidatingPromo] = useState(false);
  const [appliedPromo, setAppliedPromo] = useState<PromoValidationResult | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);

  // Reset promo state whenever product changes or sheet closes
  useEffect(() => {
    setPromoOpen(false);
    setPromoInput('');
    setAppliedPromo(null);
    setPromoError(null);
  }, [product?.id]);

  // Wire native Telegram BackButton while sheet is open
  useEffect(() => {
    return bindTelegramBackButton(Boolean(product), onClose);
  }, [product, onClose]);

  const canUseFreeVoucher =
    Boolean(product && product.category === 'ios_cert') &&
    (user?.freeCertVouchers ?? 0) > 0;

  const finalStars = appliedPromo ? appliedPromo.finalStars : (product?.priceStars ?? 0);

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
        quantity: 1,
      });
      setAppliedPromo(res);
      setPromoInput(res.code);
      haptics.notify('success');
      onToast('success', `Code ${res.code} applied! You save ${res.discountStars} Stars.`);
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

  const handleClearPromo = () => {
    haptics.impact('soft');
    setAppliedPromo(null);
    setPromoError(null);
    setPromoInput('');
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
      const res = await callServerless('redeemFreeCertVoucher', {
        productId: product.id,
      });
      haptics.notify('success');
      onToast(
        'success',
        `Free voucher redeemed! Order ${res.order.orderCode} queued for your iPhone.`
      );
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
      const invoice = await callServerless('createStarsInvoice', {
        productId: product.id,
        quantity: 1,
        ...(appliedPromo ? { promoCode: appliedPromo.code } : {}),
      });

      const status = await openTelegramInvoice(invoice.invoiceUrl);

      if (status === 'paid') {
        haptics.notify('success');
        onToast('success', `Order ${invoice.orderCode} confirmed! Key delivered.`);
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
        err instanceof ServerlessEndpointError
          ? err.message
          : 'Could not start Stars checkout.';
      onToast('error', message);
    } finally {
      setPaying(false);
    }
  };

  return (
    <AnimatePresence>
      {product && (
        <div className="fixed inset-0 z-50 flex items-end justify-center">
          {/* Dimmed backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
          />

          {/* Liquid Glass Bottom Sheet */}
          <motion.div
            initial={{ y: '100%', opacity: 0.85 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: '100%', opacity: 0.85 }}
            transition={LIQUID_SPRING}
            className="liquid-glass-elevated relative z-10 w-full max-w-[430px] rounded-t-[32px] px-5 pt-3 max-h-[88vh] overflow-y-auto"
            style={{ paddingBottom: 'calc(var(--safe-bottom) + 20px)' }}
          >
            {/* Drag handle */}
            <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-white/30" />

            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  {product.badge && (
                    <span className="rounded-full bg-sky-400/20 border border-sky-300/35 px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-sky-300 uppercase">
                      {product.badge}
                    </span>
                  )}
                  <span
                    className="text-[11px] font-medium"
                    style={{ color: product.inStock ? '#34d399' : '#fb7185' }}
                  >
                    {product.inStock
                      ? product.fulfillmentType === 'local_stock'
                        ? `${product.availableStock} in vault`
                        : 'Ready to activate'
                      : 'Out of stock'}
                  </span>
                </div>
                <h2 className="text-[20px] font-bold tracking-tight leading-snug">
                  {product.title}
                </h2>
                {product.subtitle && (
                  <p
                    className="text-[13px] mt-0.5"
                    style={{ color: 'var(--lg-text-secondary)' }}
                  >
                    {product.subtitle}
                  </p>
                )}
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
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p
              className="mt-3.5 text-[13.5px] leading-relaxed"
              style={{ color: 'var(--lg-text-secondary)' }}
            >
              {product.description}
            </p>

            {product.metadata?.features && product.metadata.features.length > 0 && (
              <ul className="mt-4 space-y-2">
                {product.metadata.features.map((feat) => (
                  <li key={feat} className="flex items-center gap-2 text-[12.5px]">
                    <CheckCircle2 className="h-4 w-4 text-sky-400 shrink-0" />
                    <span>{feat}</span>
                  </li>
                ))}
              </ul>
            )}

            {/* Earned Free Certificate Voucher Redemption */}
            {canUseFreeVoucher && (
              <div className="mt-4 rounded-[20px] p-3.5 bg-emerald-400/12 border border-emerald-400/35 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Ticket className="h-4 w-4 text-emerald-300 shrink-0" />
                    <span className="text-[12.5px] font-bold text-emerald-300">
                      You have {user?.freeCertVouchers} Free Cert Voucher
                      {(user?.freeCertVouchers ?? 0) > 1 ? 's' : ''}
                    </span>
                  </div>
                  <span className="rounded-full bg-emerald-400/20 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                    0 XTR
                  </span>
                </div>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  transition={LIQUID_SPRING}
                  disabled={redeemingVoucher || !product.inStock}
                  onClick={() => void handleRedeemVoucher()}
                  className="w-full rounded-full py-2.5 px-4 text-[13px] font-semibold text-slate-950 bg-gradient-to-r from-emerald-300 via-teal-300 to-sky-300 shadow-[0_8px_20px_-6px_rgba(52,211,153,0.65)] disabled:opacity-45"
                >
                  {redeemingVoucher
                    ? 'Redeeming Voucher...'
                    : 'Redeem Free 1-Year Cert Voucher'}
                </motion.button>
              </div>
            )}

            {/* Collapsible Promo Code Input */}
            <div className="mt-4">
              {appliedPromo ? (
                <div className="rounded-[16px] px-3.5 py-2.5 bg-emerald-400/12 border border-emerald-400/30 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Tag className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
                    <span className="text-[12px] font-semibold text-emerald-300 truncate">
                      {appliedPromo.code} • -{appliedPromo.discountStars.toLocaleString()} XTR
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label="Remove promo code"
                    onClick={handleClearPromo}
                    className="text-[11px] font-semibold text-emerald-200 hover:underline shrink-0"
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
                    <Tag className="h-3.5 w-3.5 text-sky-400" />
                    <span>Have a promo code?</span>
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
                          placeholder="ENTER CODE (e.g. A7VIP20)"
                          className="liquid-input flex-1 rounded-[14px] px-3 py-2 text-[12.5px] font-mono uppercase"
                        />
                        <button
                          type="button"
                          disabled={validatingPromo || !promoInput.trim()}
                          onClick={() => void handleApplyPromo()}
                          className="rounded-[14px] px-4 py-2 text-[12px] font-semibold text-slate-950 bg-sky-400 disabled:opacity-45 shrink-0"
                        >
                          {validatingPromo ? '...' : 'Apply'}
                        </button>
                      </div>
                      {promoError && (
                        <p className="text-[11px] text-rose-400">{promoError}</p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Pricing & Checkout Bar */}
            <div
              className="mt-4 rounded-[20px] p-3.5 flex items-center justify-between gap-3"
              style={{
                background: 'var(--lg-surface-subtle)',
                border: '1px solid var(--lg-border)',
              }}
            >
              <div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Star className="h-4 w-4 text-amber-400 fill-amber-400" />
                  {appliedPromo && appliedPromo.discountStars > 0 && (
                    <span
                      className="text-[13.5px] line-through"
                      style={{ color: 'var(--lg-text-muted)' }}
                    >
                      {product.priceStars.toLocaleString()}
                    </span>
                  )}
                  <span className="text-[19px] font-bold tracking-tight">
                    {finalStars.toLocaleString()}
                  </span>
                  <span
                    className="text-[12px] font-medium"
                    style={{ color: 'var(--lg-text-muted)' }}
                  >
                    XTR
                  </span>
                </div>
                {product.priceUsdCents > 0 && (
                  <p
                    className="text-[11px] mt-0.5"
                    style={{ color: 'var(--lg-text-muted)' }}
                  >
                    ≈ ${(product.priceUsdCents / 100).toFixed(2)} USD • Instant Bot Delivery
                  </p>
                )}
              </div>

              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                transition={LIQUID_SPRING}
                disabled={!product.inStock || paying}
                onClick={handleCheckoutStars}
                className="flex items-center justify-center gap-2 rounded-full px-5 py-3 text-[13.5px] font-semibold text-slate-950 bg-gradient-to-r from-sky-300 via-sky-400 to-cyan-300 shadow-[0_8px_24px_-6px_rgba(56,189,248,0.75)] disabled:opacity-45"
              >
                {paying ? (
                  <>
                    <Sparkles className="h-4 w-4 animate-spin" />
                    <span>Opening...</span>
                  </>
                ) : (
                  <>
                    <Zap className="h-4 w-4 fill-slate-950" />
                    <span>Pay with Stars</span>
                  </>
                )}
              </motion.button>
            </div>

            <div
              className="mt-3 flex items-center justify-center gap-1.5 text-[11px]"
              style={{ color: 'var(--lg-text-muted)' }}
            >
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              <span>Atomic inventory lock • Delivered in Telegram &amp; archived in Orders</span>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
