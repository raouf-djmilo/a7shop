import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { haptics } from '../lib/telegram';

export const LIQUID_SPRING = {
  type: 'spring' as const,
  stiffness: 380,
  damping: 30,
  mass: 0.8,
};

interface LiquidGlassCardProps {
  children: ReactNode;
  className?: string;
  elevated?: boolean;
  interactive?: boolean;
  onClick?: () => void;
  ariaLabel?: string;
}

/**
 * Core Apple Liquid Glass surface component.
 * Animates strictly GPU-composited `transform` and `opacity` at 60fps.
 */
export function LiquidGlassCard({
  children,
  className = '',
  elevated = false,
  interactive = false,
  onClick,
  ariaLabel,
}: LiquidGlassCardProps) {
  const surfaceClass = elevated ? 'liquid-glass-elevated' : 'liquid-glass';

  if (interactive || onClick) {
    return (
      <motion.div
        role={onClick ? 'button' : undefined}
        tabIndex={onClick ? 0 : undefined}
        aria-label={ariaLabel}
        whileTap={{ scale: 0.975 }}
        transition={LIQUID_SPRING}
        onClick={() => {
          haptics.impact('light');
          onClick?.();
        }}
        onKeyDown={(e) => {
          if (onClick && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            haptics.impact('light');
            onClick();
          }
        }}
        className={`${surfaceClass} rounded-[24px] overflow-hidden cursor-pointer select-none ${className}`}
      >
        {/* Top refractive specular rim */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-white/55 to-transparent opacity-80"
        />
        {children}
      </motion.div>
    );
  }

  return (
    <div className={`${surfaceClass} rounded-[24px] overflow-hidden ${className}`}>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-white/50 to-transparent opacity-75"
      />
      {children}
    </div>
  );
}
