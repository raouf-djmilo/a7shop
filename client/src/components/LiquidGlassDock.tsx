import { motion } from 'motion/react';
import { Store, Cpu, PackageCheck, ShieldCheck } from 'lucide-react';
import type { AppTab } from '../types/domain';
import { LIQUID_SPRING } from './LiquidGlassCard';

interface LiquidGlassDockProps {
  activeTab: AppTab;
  showAdmin: boolean;
  ordersCount: number;
  onSelect: (tab: AppTab) => void;
}

interface DockItem {
  id: AppTab;
  label: string;
  icon: typeof Store;
}

export function LiquidGlassDock({
  activeTab,
  showAdmin,
  ordersCount,
  onSelect,
}: LiquidGlassDockProps) {
  const items: DockItem[] = [
    { id: 'store', label: 'Store', icon: Store },
    { id: 'signer', label: 'iOS Signer', icon: Cpu },
    { id: 'orders', label: 'Orders', icon: PackageCheck },
    ...(showAdmin ? [{ id: 'admin' as const, label: 'Admin', icon: ShieldCheck }] : []),
  ];

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-40 flex justify-center px-4 pointer-events-none"
      style={{ paddingBottom: 'calc(var(--safe-bottom) + 12px)' }}
    >
      <nav
        aria-label="Primary Navigation"
        className="liquid-dock pointer-events-auto relative flex items-center gap-1 rounded-full p-1.5 w-full max-w-[400px]"
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-white/60 to-transparent"
        />

        {items.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className="relative flex-1 flex flex-col items-center justify-center gap-0.5 py-2 px-1.5 rounded-full focus:outline-none"
            >
              {isActive && (
                <motion.span
                  layoutId="dock-active-pill"
                  transition={LIQUID_SPRING}
                  className="absolute inset-0 rounded-full"
                  style={{
                    background: 'var(--lg-pill-active)',
                    boxShadow:
                      'inset 0 1px 0 0 rgba(255,255,255,0.4), 0 4px 14px -4px rgba(56,189,248,0.35)',
                  }}
                />
              )}

              <span className="relative z-10 flex items-center justify-center">
                <Icon
                  className="h-[19px] w-[19px] transition-opacity duration-150"
                  style={{
                    color: isActive ? 'var(--lg-accent)' : 'var(--lg-text-secondary)',
                    strokeWidth: isActive ? 2.25 : 1.85,
                  }}
                />
                {item.id === 'orders' && ordersCount > 0 && (
                  <span className="absolute -top-1 -right-2.5 min-w-[15px] h-[15px] px-1 rounded-full bg-sky-400 text-[9px] font-bold text-slate-950 flex items-center justify-center">
                    {ordersCount > 9 ? '9+' : ordersCount}
                  </span>
                )}
              </span>

              <span
                className="relative z-10 text-[10.5px] font-medium tracking-tight leading-none"
                style={{
                  color: isActive ? 'var(--lg-text-primary)' : 'var(--lg-text-muted)',
                }}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
