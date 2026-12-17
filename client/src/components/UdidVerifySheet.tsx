import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  CheckCircle2,
  ChevronDown,
  Compass,
  ExternalLink,
  Fingerprint,
  RefreshCw,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { UserProfile } from '../types/domain';
import { bindTelegramBackButton, haptics, openExternalSafariLink } from '../lib/telegram';
import { parseIosBuildInfo } from '../lib/iosVersion';
import { callServerless, ServerlessEndpointError } from '../lib/serverlessClient';
import { LIQUID_SPRING } from './LiquidGlassCard';

interface UdidVerifySheetProps {
  open: boolean;
  user: UserProfile | null;
  syncing: boolean;
  onClose: () => void;
  onSafariOpened: () => void;
  onSyncNow: () => Promise<boolean>;
  onToast: (tone: 'success' | 'error' | 'info', msg: string) => void;
}

export function UdidVerifySheet({
  open,
  user,
  syncing,
  onClose,
  onSafariOpened,
  onSyncNow,
  onToast,
}: UdidVerifySheetProps) {
  const [loading, setLoading] = useState(false);
  const [showReverifyFlow, setShowReverifyFlow] = useState(false);

  const isLinked = Boolean(user?.udid);

  useEffect(() => {
    if (!open) setShowReverifyFlow(false);
  }, [open]);

  useEffect(() => {
    return bindTelegramBackButton(open, onClose);
  }, [open, onClose]);

  const handleStartVerification = async () => {
    if (loading) return;
    haptics.impact('medium');
    setLoading(true);
    try {
      const { profileUrl } = await callServerless('getUdidProfileUrl', {});
      onSafariOpened();
      openExternalSafariLink(profileUrl);
      onToast('info', 'Safari opened. Tap Allow, then install the profile in iOS Settings.');
    } catch (err) {
      onToast(
        'error',
        err instanceof ServerlessEndpointError
          ? err.message
          : 'Device verification is not configured yet.'
      );
    } finally {
      setLoading(false);
    }
  };

  const instructionsVisible = !isLinked || showReverifyFlow;

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
          />

          <motion.div
            initial={{ y: '100%', opacity: 0.85 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: '100%', opacity: 0.85 }}
            transition={LIQUID_SPRING}
            className="liquid-glass-elevated relative z-10 w-full max-w-[430px] rounded-t-[32px] px-5 pt-3"
            style={{ paddingBottom: 'calc(var(--safe-bottom) + 24px)' }}
          >
            <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-white/30" />

            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-11 w-11 rounded-[16px] bg-sky-400/15 border border-sky-300/30 flex items-center justify-center shrink-0">
                  <Fingerprint className="h-5 w-5 text-sky-400" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-[18px] font-bold tracking-tight">
                    {isLinked ? 'Device Verified' : 'Link Your iPhone'}
                  </h2>
                  <p className="text-[12.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                    {isLinked
                      ? `${user?.deviceModel || 'iOS Device'}${user?.iosVersion ? ` • ${parseIosBuildInfo(user.iosVersion).displayLabel}` : ''}`
                      : 'Verify your iPhone UDID via Safari'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                aria-label="Close device sheet"
                onClick={onClose}
                className="h-8 w-8 rounded-full flex items-center justify-center shrink-0"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isLinked && user?.udid && (
              <div
                className="mt-4 rounded-[20px] p-4 space-y-2"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <div className="flex items-center justify-between text-[12px]">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" />
                    Verified Hardware UDID
                  </span>
                  <span className="font-medium" style={{ color: 'var(--lg-text-secondary)' }}>
                    {user.deviceModel || 'iPhone'}
                  </span>
                </div>
                <code className="block font-mono text-[12px] text-sky-400 break-all">
                  {user.udid}
                </code>
              </div>
            )}

            {/* When verified, collapse 2-step guide behind a clean expandable toggle */}
            {isLinked && (
              <button
                type="button"
                onClick={() => {
                  haptics.selection();
                  setShowReverifyFlow((v) => !v);
                }}
                className="mt-3.5 w-full rounded-full py-2.5 px-4 flex items-center justify-between text-[12.5px] font-semibold"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                  color: 'var(--lg-text-secondary)',
                }}
              >
                <span>Switch or Re-verify Device</span>
                <ChevronDown
                  className={`h-4 w-4 transition-transform duration-200 ${showReverifyFlow ? 'rotate-180' : ''}`}
                />
              </button>
            )}

            <AnimatePresence initial={false}>
              {instructionsVisible && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden"
                >
                  <div className="mt-3.5 space-y-2.5">
                    <div
                      className="rounded-[18px] p-3.5 flex items-start gap-3"
                      style={{
                        background: 'var(--lg-surface-subtle)',
                        border: '1px solid var(--lg-border)',
                      }}
                    >
                      <div className="h-7 w-7 rounded-full bg-sky-400/20 text-sky-400 text-[12px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                        1
                      </div>
                      <div className="text-[12.5px] leading-snug">
                        <p className="font-semibold flex items-center gap-1.5">
                          <Compass className="h-3.5 w-3.5 text-sky-400" />
                          Download Profile in Safari
                        </p>
                        <p className="mt-0.5" style={{ color: 'var(--lg-text-secondary)' }}>
                          Tap below to open Safari (outside Telegram) and tap <strong>Allow</strong>.
                        </p>
                      </div>
                    </div>

                    <div
                      className="rounded-[18px] p-3.5 flex items-start gap-3"
                      style={{
                        background: 'var(--lg-surface-subtle)',
                        border: '1px solid var(--lg-border)',
                      }}
                    >
                      <div className="h-7 w-7 rounded-full bg-sky-400/20 text-sky-400 text-[12px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                        2
                      </div>
                      <div className="text-[12.5px] leading-snug">
                        <p className="font-semibold flex items-center gap-1.5">
                          <Settings className="h-3.5 w-3.5 text-sky-400" />
                          Install in iOS Settings
                        </p>
                        <p className="mt-0.5" style={{ color: 'var(--lg-text-secondary)' }}>
                          Open <strong>Settings → Profile Downloaded → Install</strong>. Return to
                          A7 Pass to finish automatically.
                        </p>
                      </div>
                    </div>
                  </div>

                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    transition={LIQUID_SPRING}
                    disabled={loading}
                    onClick={handleStartVerification}
                    className="mt-4 w-full rounded-full py-3.5 px-5 flex items-center justify-center gap-2 text-[14px] font-semibold text-slate-950 bg-gradient-to-r from-sky-300 via-sky-400 to-cyan-300 shadow-[0_10px_28px_-8px_rgba(56,189,248,0.75)] disabled:opacity-50"
                  >
                    <ExternalLink className="h-4 w-4" />
                    <span>
                      {loading
                        ? 'Preparing Safari Profile...'
                        : isLinked
                          ? 'Re-Verify Device in Safari'
                          : 'Open in Safari to Verify'}
                    </span>
                  </motion.button>

                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    transition={LIQUID_SPRING}
                    disabled={syncing}
                    onClick={() => {
                      haptics.impact('light');
                      void onSyncNow();
                    }}
                    className="mt-2.5 w-full rounded-full py-2.5 px-4 flex items-center justify-center gap-2 text-[13px] font-semibold disabled:opacity-50"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border-strong)',
                      color: 'var(--lg-text-primary)',
                    }}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 text-sky-400 ${syncing ? 'animate-spin' : ''}`} />
                    <span>{syncing ? 'Checking Verification...' : 'I installed it — Sync Now'}</span>
                  </motion.button>
                </motion.div>
              )}
            </AnimatePresence>

            <p
              className="mt-3.5 flex items-center justify-center gap-1.5 text-[11px]"
              style={{ color: 'var(--lg-text-muted)' }}
            >
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              <span>Read-only Apple profile • Safe hardware verification</span>
            </p>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
