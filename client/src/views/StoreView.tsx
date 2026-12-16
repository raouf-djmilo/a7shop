import { useMemo } from 'react';
import { motion } from 'motion/react';
import {
  ChevronRight,
  Cpu,
  Gamepad2,
  Gift,
  KeyRound,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Ticket,
  Zap,
} from 'lucide-react';
import type { Product, ProductCategory } from '../types/domain';
import { LiquidGlassCard, LIQUID_SPRING } from '../components/LiquidGlassCard';
import { useAppStore } from '../store/useAppStore';

const CATEGORIES: Array<{ id: ProductCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'ios_cert', label: 'iOS Certs' },
  { id: 'gaming', label: 'Gaming' },
  { id: 'software', label: 'Software' },
  { id: 'subscription', label: 'Subscriptions' },
  { id: 'gift_card', label: 'Gift Cards' },
];

function CategoryIcon({ category }: { category: ProductCategory }) {
  switch (category) {
    case 'ios_cert':
      return <ShieldCheck className="h-4 w-4 text-sky-300" />;
    case 'gaming':
      return <Gamepad2 className="h-4 w-4 text-indigo-300" />;
    case 'software':
      return <KeyRound className="h-4 w-4 text-cyan-300" />;
    case 'subscription':
      return <Sparkles className="h-4 w-4 text-violet-300" />;
    case 'gift_card':
      return <Gift className="h-4 w-4 text-emerald-300" />;
  }
}

export function StoreView() {
  const user = useAppStore((s) => s.user);
  const referralThreshold = useAppStore((s) => s.referralThreshold);
  const catalog = useAppStore((s) => s.catalog);
  const selectedCategory = useAppStore((s) => s.selectedCategory);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const setSelectedCategory = useAppStore((s) => s.setSelectedCategory);
  const setSearchQuery = useAppStore((s) => s.setSearchQuery);
  const setSelectedProduct = useAppStore((s) => s.setSelectedProduct);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setInviteSheetOpen = useAppStore((s) => s.setInviteSheetOpen);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return catalog.filter((p) => {
      const matchesCat =
        selectedCategory === 'all' || p.category === selectedCategory;
      const matchesQuery =
        !q ||
        p.title.toLowerCase().includes(q) ||
        (p.subtitle?.toLowerCase().includes(q) ?? false) ||
        p.description.toLowerCase().includes(q);
      return matchesCat && matchesQuery;
    });
  }, [catalog, selectedCategory, searchQuery]);

  const vipCertProduct = useMemo(
    () => catalog.find((p) => p.category === 'ios_cert') ?? null,
    [catalog]
  );

  return (
    <div className="space-y-4">
      {/* Flagship Hero Card */}
      <LiquidGlassCard elevated className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-sky-400/15 border border-sky-300/30 px-2.5 py-0.5 text-[10.5px] font-semibold text-sky-300 mb-2">
              <Cpu className="h-3 w-3" />
              <span>A7SHOP CLOUD SIGNER</span>
            </div>
            <h1 className="text-[19px] font-bold tracking-tight leading-snug">
              Sign Any iOS IPA Over-The-Air
            </h1>
            <p
              className="text-[12.5px] mt-1 leading-relaxed"
              style={{ color: 'var(--lg-text-secondary)' }}
            >
              Cloud OTA signing, custom Bundle ID, tweak injection, and instant Telegram Stars vault keys.
            </p>
          </div>
        </div>

        <div className="mt-3.5 flex items-center gap-2">
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            transition={LIQUID_SPRING}
            onClick={() => setActiveTab('signer')}
            className="flex-1 rounded-full py-2.5 px-4 text-[12.5px] font-semibold text-slate-950 bg-gradient-to-r from-sky-300 via-sky-400 to-cyan-300 shadow-[0_8px_20px_-6px_rgba(56,189,248,0.65)]"
          >
            Open iOS Signer
          </motion.button>
          {vipCertProduct && (
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              transition={LIQUID_SPRING}
              onClick={() => setSelectedProduct(vipCertProduct)}
              className="rounded-full py-2.5 px-3.5 text-[12.5px] font-semibold"
              style={{
                background: 'var(--lg-surface-subtle)',
                border: '1px solid var(--lg-border-strong)',
              }}
            >
              Get VIP Cert
            </motion.button>
          )}
        </div>
      </LiquidGlassCard>

      {/* Invite & Earn Free Certificate Strip */}
      <LiquidGlassCard
        interactive
        ariaLabel="Open Invite and Earn rewards"
        onClick={() => setInviteSheetOpen(true)}
        className="px-3.5 py-3 flex items-center justify-between gap-3"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-[13px] bg-gradient-to-br from-emerald-400/20 to-sky-400/20 border border-emerald-300/30 flex items-center justify-center shrink-0">
            {(user?.freeCertVouchers ?? 0) > 0 ? (
              <Ticket className="h-4.5 w-4.5 text-emerald-300" />
            ) : (
              <Gift className="h-4.5 w-4.5 text-emerald-300" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <p className="text-[13px] font-semibold truncate">
                {(user?.freeCertVouchers ?? 0) > 0
                  ? `${user?.freeCertVouchers} Free Cert Voucher Ready!`
                  : 'Invite Friends • Free 1-Year Cert'}
              </p>
            </div>
            <p className="text-[11px] truncate" style={{ color: 'var(--lg-text-secondary)' }}>
              {user?.referralPoints ?? 0}/{referralThreshold} verified iPhones • Tap to share link
            </p>
          </div>
        </div>
        <ChevronRight className="h-4 w-4 shrink-0" style={{ color: 'var(--lg-text-muted)' }} />
      </LiquidGlassCard>

      {/* Search Bar */}
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4"
          style={{ color: 'var(--lg-text-muted)' }}
        />
        <input
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search certificates, licenses, gaming keys..."
          className="liquid-input w-full rounded-full py-2.5 pl-10 pr-4 text-[13.5px]"
        />
      </div>

      {/* Category Pills */}
      <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-0.5 -mx-4 px-4">
        {CATEGORIES.map((cat) => {
          const active = selectedCategory === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategory(cat.id)}
              className="relative shrink-0 rounded-full px-3.5 py-1.5 text-[12px] font-medium transition-colors"
              style={{
                color: active ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
                border: `1px solid ${active ? 'var(--lg-border-strong)' : 'var(--lg-border)'}`,
                background: active ? 'var(--lg-pill-active)' : 'var(--lg-surface)',
              }}
            >
              {cat.label}
            </button>
          );
        })}
      </div>

      {/* Product Grid */}
      {filteredProducts.length === 0 ? (
        <LiquidGlassCard className="p-8 text-center">
          <p className="text-[14px] font-medium">No matching products found</p>
          <p className="text-[12px] mt-1" style={{ color: 'var(--lg-text-muted)' }}>
            Try another category or clear your search filter.
          </p>
        </LiquidGlassCard>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {filteredProducts.map((product: Product) => (
            <LiquidGlassCard
              key={product.id}
              interactive
              ariaLabel={`Inspect ${product.title}`}
              onClick={() => setSelectedProduct(product)}
              className="p-3.5 flex flex-col justify-between min-h-[172px]"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <div
                    className="h-8 w-8 rounded-[12px] flex items-center justify-center"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border)',
                    }}
                  >
                    <CategoryIcon category={product.category} />
                  </div>
                  {product.badge && (
                    <span className="rounded-full bg-sky-400/15 border border-sky-300/30 px-2 py-0.5 text-[9.5px] font-bold tracking-wider text-sky-300 uppercase">
                      {product.badge}
                    </span>
                  )}
                </div>

                <h3 className="text-[14px] font-semibold tracking-tight leading-snug line-clamp-2">
                  {product.title}
                </h3>
                {product.subtitle && (
                  <p
                    className="text-[11px] mt-1 line-clamp-2 leading-snug"
                    style={{ color: 'var(--lg-text-secondary)' }}
                  >
                    {product.subtitle}
                  </p>
                )}
              </div>

              <div className="mt-3 pt-2.5 border-t border-white/10 flex items-center justify-between gap-1">
                <div className="flex items-center gap-1">
                  <Star className="h-3.5 w-3.5 text-amber-400 fill-amber-400 shrink-0" />
                  <span className="text-[13.5px] font-bold">
                    {product.priceStars.toLocaleString()}
                  </span>
                </div>
                <span
                  className="inline-flex items-center gap-0.5 text-[10.5px] font-medium"
                  style={{ color: product.inStock ? '#34d399' : '#fb7185' }}
                >
                  <Zap className="h-3 w-3" />
                  {product.inStock ? 'Instant' : 'Sold out'}
                </span>
              </div>
            </LiquidGlassCard>
          ))}
        </div>
      )}
    </div>
  );
}
