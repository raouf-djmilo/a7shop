import { CheckCircle2, Smartphone } from 'lucide-react';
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
      className="px-4 pb-2"
      style={{ paddingTop: 'calc(var(--safe-top) + 10px)' }}
    >
      <div className="mx-auto max-w-[430px] flex items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="text-[16px] font-semibold tracking-tight truncate"
            style={{ color: 'var(--lg-text-primary)' }}
          >
            {user ? user.firstName : 'Guest'}
          </span>
          {isLocalPreview && (
            <span className="rounded-full bg-amber-400/20 border border-amber-300/40 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-amber-400">
              Preview
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenDeviceSheet}
          className="flex items-center gap-1.5 text-[12px] font-medium shrink-0 max-w-[210px] transition-opacity active:opacity-70"
          style={{
            color: isVerified ? 'var(--lg-text-secondary)' : 'var(--lg-accent)',
          }}
        >
          {isVerified ? (
            <>
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
              <span className="truncate">{deviceLabel}</span>
            </>
          ) : (
            <>
              <Smartphone className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Link Device</span>
            </>
          )}
        </button>
      </div>
    </header>
  );
}
