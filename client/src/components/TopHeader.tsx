import { CheckCircle2, Smartphone, Sparkles } from 'lucide-react';
import type { UserProfile } from '../types/domain';
import { isServerlessBridgeAvailable } from '../lib/serverlessClient';

interface TopHeaderProps {
  user: UserProfile | null;
  onOpenDeviceSheet: () => void;
}

export function TopHeader({ user, onOpenDeviceSheet }: TopHeaderProps) {
  const isLocalPreview = import.meta.env.DEV && !isServerlessBridgeAvailable();
  const isVerified = Boolean(user?.udid);
  const deviceLabel = user?.deviceModel || 'Verified';

  return (
    <header
      className="sticky top-0 z-30 px-4 pb-3"
      style={{ paddingTop: 'calc(var(--safe-top) + 12px)' }}
    >
      <div className="liquid-glass mx-auto max-w-[430px] rounded-full px-3.5 py-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-8 w-8 rounded-full bg-gradient-to-br from-sky-300 via-sky-500 to-indigo-500 flex items-center justify-center shadow-[0_0_18px_rgba(56,189,248,0.45)] shrink-0">
            <Sparkles className="h-4 w-4 text-slate-950 stroke-[2.4]" />
          </div>
          <div className="leading-tight truncate">
            <div className="flex items-center gap-1.5">
              <span className="text-[14px] font-semibold tracking-tight">A7SHOP</span>
              {isLocalPreview && (
                <span className="rounded-full bg-amber-400/20 border border-amber-300/40 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-amber-400">
                  Preview
                </span>
              )}
            </div>
            <p
              className="text-[11px] truncate"
              style={{ color: 'var(--lg-text-secondary)' }}
            >
              {user ? `Hi, ${user.firstName}` : 'iOS Signer & Vault'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenDeviceSheet}
          className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] font-medium shrink-0 max-w-[205px] transition-transform active:scale-95"
          style={{
            background: 'var(--lg-surface-subtle)',
            border: '1px solid var(--lg-border)',
            color: isVerified ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
          }}
        >
          {isVerified ? (
            <>
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
              <span className="truncate">{deviceLabel}</span>
            </>
          ) : (
            <>
              <Smartphone className="h-3.5 w-3.5 text-sky-400 shrink-0" />
              <span className="truncate">Link Device</span>
            </>
          )}
        </button>
      </div>
    </header>
  );
}
