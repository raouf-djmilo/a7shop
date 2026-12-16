import { memo } from 'react';

/**
 * Lightweight GPU-only ambient light field behind Liquid Glass layers
 * so `backdrop-filter: blur(24px) saturate(180%)` produces authentic optical refraction.
 */
export const AmbientBackdrop = memo(function AmbientBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 overflow-hidden z-0"
    >
      <div
        className="ambient-orb absolute -top-24 -left-16 h-72 w-72 rounded-full blur-3xl opacity-90"
        style={{ background: 'radial-gradient(circle, var(--lg-orb-a) 0%, transparent 72%)' }}
      />
      <div
        className="ambient-orb absolute top-1/3 -right-24 h-80 w-80 rounded-full blur-3xl opacity-85"
        style={{ background: 'radial-gradient(circle, var(--lg-orb-b) 0%, transparent 72%)' }}
      />
      <div
        className="ambient-orb absolute -bottom-24 left-1/4 h-72 w-72 rounded-full blur-3xl opacity-80"
        style={{ background: 'radial-gradient(circle, var(--lg-orb-c) 0%, transparent 72%)' }}
      />
    </div>
  );
});
