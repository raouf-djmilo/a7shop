import { useMemo } from 'react';
import {
  ChevronRight,
  FileArchive,
  FileText,
  Gamepad2,
  Gift,
  KeyRound,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
} from 'lucide-react';
import type { Product, ProductCategory } from '../types/domain';
import { LiquidGlassCard } from '../components/LiquidGlassCard';
import { useAppStore } from '../store/useAppStore';

const CATEGORIES: Array<{ id: ProductCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'software', label: 'Apps & Tools' },
  { id: 'ios_cert', label: 'iOS Certs' },
  { id: 'gaming', label: 'Gaming' },
  { id: 'subscription', label: 'Subscriptions' },
  { id: 'gift_card', label: 'Gift Cards' },
];

function CategoryIcon({ product }: { product: Product }) {
  const sourceType = product.metadata?.sourceType;
  if (sourceType === 'ipa_app') return <FileArchive className="h-5 w-5 text-sky-600" />;
  if (sourceType === 'document' || sourceType === 'file') {
    return <FileText className="h-5 w-5 text-slate-500" />;
  }
  switch (product.category) {
    case 'ios_cert':
      return <ShieldCheck className="h-5 w-5 text-sky-600" />;
    case 'gaming':
      return <Gamepad2 className="h-5 w-5 text-indigo-500" />;
    case 'software':
      return <KeyRound className="h-5 w-5 text-sky-600" />;
    case 'subscription':
      return <Sparkles className="h-5 w-5 text-violet-500" />;
    case 'gift_card':
      return <Gift className="h-5 w-5 text-slate-500" />;
  }
}

export function StoreView() {
  const catalog = useAppStore((s) => s.catalog);
  const selectedCategory = useAppStore((s) => s.selectedCategory);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const setSelectedCategory = useAppStore((s) => s.setSelectedCategory);
  const setSearchQuery = useAppStore((s) => s.setSearchQuery);
  const setSelectedProduct = useAppStore((s) => s.setSelectedProduct);
  const setActiveTab = useAppStore((s) => s.setActiveTab);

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

  return (
    <div className="space-y-3">
      {/* Subtle 1-line Apple Glass Sponsor Strip */}
      <button
        type="button"
        onClick={() => setActiveTab('signer')}
        className="liquid-glass w-full rounded-full px-3.5 py-2 flex items-center justify-between gap-2 text-left"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-2 w-2 rounded-full bg-sky-500 shrink-0" />
          <p className="text-[11.5px] font-medium truncate">
            <span className="font-semibold">A7 Pass Signer</span>
            <span style={{ color: 'var(--lg-text-secondary)' }}>
              {' '}• Free 7-Day (No PC) &amp; Cloud OTA
            </span>
          </p>
        </div>
        <ChevronRight className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--lg-text-muted)' }} />
      </button>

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
          placeholder="Search products..."
          className="liquid-input w-full rounded-full py-2.5 pl-10 pr-4 text-[13px]"
        />
      </div>

      {/* Category Pills */}
      <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5 -mx-4 px-4">
        {CATEGORIES.map((cat) => {
          const active = selectedCategory === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategory(cat.id)}
              className="relative shrink-0 rounded-full px-3.5 py-1.5 text-[11.5px] font-medium transition-colors"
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

      {/* Clean Non-Neon Product Grid */}
      {filteredProducts.length === 0 ? (
        <LiquidGlassCard className="p-8 text-center">
          <p className="text-[14px] font-medium">No products found</p>
        </LiquidGlassCard>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {filteredProducts.map((product: Product) => {
            const isFree = product.priceStars === 0;
            const sourceLabel =
              product.metadata?.sourceType === 'ipa_app'
                ? 'iOS App'
                : product.metadata?.sourceType === 'file'
                  ? 'File'
                  : product.metadata?.sourceType === 'document'
                    ? 'Doc'
                    : product.fulfillmentType === 'local_stock'
                      ? `${product.availableStock} left`
                      : 'Instant';

            return (
              <LiquidGlassCard
                key={product.id}
                interactive
                ariaLabel={`Inspect ${product.title}`}
                onClick={() => setSelectedProduct(product)}
                className="p-3.5 flex flex-col justify-between min-h-[164px]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-2.5">
                    {product.iconUrl ? (
                      <img
                        src={product.iconUrl}
                        alt={product.title}
                        className="h-11 w-11 rounded-[14px] object-cover shrink-0 shadow-sm"
                      />
                    ) : (
                      <div
                        className="h-11 w-11 rounded-[14px] flex items-center justify-center shrink-0"
                        style={{
                          background: 'var(--lg-surface-subtle)',
                          border: '1px solid var(--lg-border)',
                        }}
                      >
                        <CategoryIcon product={product} />
                      </div>
                    )}

                    <span
                      className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                      style={{
                        background: 'var(--lg-surface-subtle)',
                        border: '1px solid var(--lg-border)',
                        color: product.inStock ? 'var(--lg-text-secondary)' : '#e11d48',
                      }}
                    >
                      {product.inStock ? sourceLabel : 'Sold out'}
                    </span>
                  </div>

                  <h3 className="text-[13.5px] font-semibold tracking-tight leading-snug line-clamp-2">
                    {product.title}
                  </h3>
                  {product.subtitle && (
                    <p
                      className="text-[11px] mt-0.5 line-clamp-1"
                      style={{ color: 'var(--lg-text-secondary)' }}
                    >
                      {product.subtitle}
                    </p>
                  )}
                </div>

                <div className="mt-3 pt-2 border-t border-slate-400/15 flex items-center justify-between gap-1">
                  {isFree ? (
                    <span
                      className="text-[12.5px] font-semibold"
                      style={{ color: 'var(--lg-accent)' }}
                    >
                      Free
                    </span>
                  ) : (
                    <div className="flex items-center gap-1">
                      <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500 shrink-0" />
                      <span className="text-[13px] font-semibold">
                        {product.priceStars.toLocaleString()}
                      </span>
                    </div>
                  )}

                  <span
                    className="text-[10.5px] font-medium"
                    style={{ color: 'var(--lg-text-muted)' }}
                  >
                    Details ›
                  </span>
                </div>
              </LiquidGlassCard>
            );
          })}
        </div>
      )}
    </div>
  );
}
