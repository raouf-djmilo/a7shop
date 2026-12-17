import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Search, Sparkles, X } from 'lucide-react';
import { LIQUID_SPRING } from './LiquidGlassCard';
import { bindTelegramBackButton, haptics } from '../lib/telegram';

type IconTuple = [title: string, slug: string, hex: string, ver: '11' | '14'];

interface PlatformIconPickerProps {
  open: boolean;
  onClose: () => void;
  onSelect: (iconDataUrl: string, platformTitle: string) => void;
  onError: (msg: string) => void;
}

const PRESET_FILTERS = [
  { id: 'all', label: 'Popular' },
  { id: 'gaming', label: 'Gaming', terms: ['xbox', 'playstation', 'nintendo', 'steam', 'epic', 'roblox', 'riot', 'valorant', 'twitch', 'ea', 'ubisoft', 'battle'] },
  { id: 'streaming', label: 'Streaming', terms: ['netflix', 'spotify', 'youtube', 'applemusic', 'crunchyroll', 'hbo', 'prime', 'twitch', 'deezer', 'tidal'] },
  { id: 'social', label: 'Social', terms: ['tiktok', 'instagram', 'telegram', 'discord', 'snapchat', 'whatsapp', 'facebook', 'reddit', 'x'] },
  { id: 'ai', label: 'AI & Apps', terms: ['openai', 'gemini', 'anthropic', 'adobe', 'microsoft', 'apple', 'icloud', 'canva', 'figma', 'notion', 'github'] },
];

function cdnUrlForIcon(slug: string, ver: '11' | '14'): string {
  const versionTag = ver === '14' ? '14.15.0' : '11.15.0';
  return `https://cdn.jsdelivr.net/npm/simple-icons@${versionTag}/icons/${slug}.svg`;
}

function buildBrandedSvgDataUrl(rawSvg: string, hex: string): string {
  const innerMatch = rawSvg.match(/<svg[^>]*>([\s\S]*?)<\/svg>/i);
  const inner = (innerMatch?.[1] || '')
    .replace(/<title>[\s\S]*?<\/title>/gi, '')
    .replace(/\bfill="(?!none)[^"]*"/gi, 'fill="#ffffff"');

  const safeHex = /^[0-9a-f]{6}$/i.test(hex) ? hex.toUpperCase() : '0F172A';
  // Ensure bright yellows/whites still keep clear contrast with dark inner icon if ultra-light
  const r = parseInt(safeHex.slice(0, 2), 16);
  const g = parseInt(safeHex.slice(2, 4), 16);
  const b = parseInt(safeHex.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const fg = luminance > 0.78 ? '#0F172A' : '#FFFFFF';
  const bg = safeHex === '000000' ? '#111827' : `#${safeHex}`;

  const wrapped =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
    `<rect width="64" height="64" rx="16" fill="${bg}"/>` +
    `<g transform="translate(14,14) scale(1.5)" fill="${fg}">${inner}</g>` +
    `</svg>`;

  const bytes = new TextEncoder().encode(wrapped);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `data:image/svg+xml;base64,${btoa(bin)}`;
}

export function PlatformIconPicker({
  open,
  onClose,
  onSelect,
  onError,
}: PlatformIconPickerProps) {
  const [icons, setIcons] = useState<IconTuple[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [preset, setPreset] = useState('all');
  const [pickingSlug, setPickingSlug] = useState<string | null>(null);

  useEffect(() => {
    return bindTelegramBackButton(open, onClose);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || icons.length > 0 || loading) return;
    setLoading(true);
    import('../data/platformIcons.json')
      .then((mod) => {
        const list = (mod.default || mod) as IconTuple[];
        setIcons(Array.isArray(list) ? list : []);
      })
      .catch(() => onError('Could not load platform icon catalog.'))
      .finally(() => setLoading(false));
  }, [open, icons.length, loading, onError]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      return icons
        .filter(([title, slug]) => title.toLowerCase().includes(q) || slug.includes(q))
        .slice(0, 96);
    }
    if (preset !== 'all') {
      const rule = PRESET_FILTERS.find((p) => p.id === preset);
      if (rule?.terms) {
        return icons
          .filter(([, slug, ,]) => rule.terms!.some((t) => slug.includes(t)))
          .slice(0, 96);
      }
    }
    return icons.slice(0, 80);
  }, [icons, query, preset]);

  const handleChooseIcon = async (tuple: IconTuple) => {
    const [title, slug, hex, ver] = tuple;
    if (pickingSlug) return;
    haptics.impact('light');
    setPickingSlug(slug);
    try {
      const res = await fetch(cdnUrlForIcon(slug, ver));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const svgText = await res.text();
      const dataUrl = buildBrandedSvgDataUrl(svgText, hex);
      onSelect(dataUrl, title);
      onClose();
    } catch {
      onError(`Could not download logo for ${title}.`);
    } finally {
      setPickingSlug(null);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-950/60 backdrop-blur-md"
          />

          <motion.div
            initial={{ scale: 0.94, opacity: 0, y: 12 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.94, opacity: 0, y: 12 }}
            transition={LIQUID_SPRING}
            className="liquid-glass-modal relative z-10 w-full max-w-sm rounded-[28px] p-4 max-h-[84dvh] flex flex-col gap-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-[16px] font-bold tracking-tight">Platform Logos</h3>
                <p className="text-[11px]" style={{ color: 'var(--lg-text-secondary)' }}>
                  {icons.length > 0 ? `${icons.length.toLocaleString()} official platforms` : 'Loading catalog...'}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close icon picker"
                onClick={onClose}
                className="h-8 w-8 rounded-full flex items-center justify-center"
                style={{ background: 'var(--lg-btn-sec-bg)', color: 'var(--lg-btn-sec-text)' }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4"
                style={{ color: 'var(--lg-text-muted)' }}
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search Xbox, PlayStation, TikTok, Netflix..."
                className="liquid-input w-full rounded-full py-2 pl-9 pr-3.5 text-[12.5px]"
              />
            </div>

            {!query.trim() && (
              <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {PRESET_FILTERS.map((f) => {
                  const active = preset === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        haptics.selection();
                        setPreset(f.id);
                      }}
                      className="shrink-0 rounded-full px-3 py-1 text-[11px] font-semibold"
                      style={{
                        background: active ? 'var(--lg-pill-active)' : 'var(--lg-surface-subtle)',
                        border: `1px solid ${active ? 'var(--lg-accent-solid)' : 'var(--lg-border)'}`,
                      }}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex-1 overflow-y-auto min-h-[240px]">
              {loading ? (
                <div className="py-12 flex flex-col items-center gap-2">
                  <Sparkles className="h-5 w-5 text-sky-500 animate-spin" />
                  <p className="text-[12px]" style={{ color: 'var(--lg-text-secondary)' }}>
                    Loading 3,400+ platforms...
                  </p>
                </div>
              ) : filtered.length === 0 ? (
                <p className="py-10 text-center text-[12px]" style={{ color: 'var(--lg-text-secondary)' }}>
                  No platform matched &quot;{query}&quot;
                </p>
              ) : (
                <div className="grid grid-cols-4 gap-2 pb-1">
                  {filtered.map((item) => {
                    const [title, slug, , ver] = item;
                    const busy = pickingSlug === slug;
                    return (
                      <button
                        key={slug}
                        type="button"
                        disabled={Boolean(pickingSlug)}
                        onClick={() => void handleChooseIcon(item)}
                        className="rounded-[14px] p-2 flex flex-col items-center gap-1.5 transition-transform active:scale-95 disabled:opacity-50"
                        style={{
                          background: 'var(--lg-surface-subtle)',
                          border: '1px solid var(--lg-border)',
                        }}
                      >
                        <div className="h-9 w-9 rounded-[10px] bg-white flex items-center justify-center p-1.5 shrink-0">
                          {busy ? (
                            <Sparkles className="h-4 w-4 text-sky-600 animate-spin" />
                          ) : (
                            <img
                              src={cdnUrlForIcon(slug, ver)}
                              alt={title}
                              loading="lazy"
                              className="h-full w-full object-contain"
                            />
                          )}
                        </div>
                        <span className="text-[10px] font-medium truncate w-full text-center">
                          {title}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
