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
        className="liquid-dock pointer-events-auto relative flex items-center gap-1 rounded-[28px] p-1.5 w-full max-w-[396px] overflow-hidden"
      >
        {/* Top optical glass edge refraction arc */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-5 top-0 h-px bg-gradient-to-r from-transparent via-white/90 to-transparent opacity-80"
        />
        {/* Bottom subtle specular rim */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-8 bottom-0 h-px bg-gradient-to-r from-transparent via-white/40 to-transparent"
        />

        {items.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className="relative flex-1 flex flex-col items-center justify-center gap-0.5 py-2 px-1.5 rounded-[22px] focus:outline-none transition-transform active:scale-95"
            >
              {isActive && (
                <motion.span
                  layoutId="dock-active-pill"
                  transition={LIQUID_SPRING}
                  className="liquid-dock-lens absolute inset-0 rounded-[22px]"
                />
              )}

              <span className="relative z-10 flex items-center justify-center">
                <Icon
                  className="h-[19px] w-[19px] transition-colors duration-150"
                  style={{
                    color: isActive ? 'var(--lg-dock-active-tint)' : 'var(--lg-text-secondary)',
                    strokeWidth: isActive ? 2.2 : 1.8,
                  }}
                />
                {item.id === 'orders' && ordersCount > 0 && (
                  <span className="absolute -top-1 -right-2.5 min-w-[15px] h-[15px] px-1 rounded-full bg-sky-500 text-[9px] font-bold text-white flex items-center justify-center shadow-sm">
                    {ordersCount > 9 ? '9+' : ordersCount}
                  </span>
                )}
              </span>

              <span
                className="relative z-10 text-[10.5px] font-semibold tracking-tight leading-none transition-colors duration-150"
                style={{
                  color: isActive ? 'var(--lg-dock-active-tint)' : 'var(--lg-text-muted)',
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
