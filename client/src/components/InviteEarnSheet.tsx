import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  Copy,
  Gift,
  Send,
  ShieldCheck,
  Sparkles,
  Ticket,
  Users,
  X,
} from 'lucide-react';
import type { ReferralStats, UserProfile } from '../types/domain';
import {
  bindTelegramBackButton,
  haptics,
  openTelegramShareLink,
} from '../lib/telegram';
import { callServerless } from '../lib/serverlessClient';
import { LIQUID_SPRING } from './LiquidGlassCard';

interface InviteEarnSheetProps {
  open: boolean;
  user: UserProfile | null;
  fallbackThreshold: number;
  onClose: () => void;
  onGoToCerts: () => void;
  onToast: (tone: 'success' | 'error' | 'info', msg: string) => void;
}

export function InviteEarnSheet({
  open,
  user,
  fallbackThreshold,
  onClose,
  onGoToCerts,
  onToast,
}: InviteEarnSheetProps) {
  const [stats, setStats] = useState<ReferralStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    return bindTelegramBackButton(open, onClose);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    callServerless('getReferralStats', {})
      .then((res) => setStats(res))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [open]);

  const points = stats?.referralPoints ?? user?.referralPoints ?? 0;
  const threshold = stats?.threshold ?? fallbackThreshold ?? 10;
  const vouchers = stats?.freeCertVouchers ?? user?.freeCertVouchers ?? 0;
  const qualifiedCount = stats?.qualifiedCount ?? 0;
  const pendingCount = stats?.pendingCount ?? 0;
  const referralLink =
    stats?.referralLink ??
    (user ? `https://t.me/A7Pass_bot?start=ref_${user.telegramId}` : 'https://t.me/A7Pass_bot');

  const progressPct = Math.min(100, Math.round((points / Math.max(1, threshold)) * 100));
  const remaining = Math.max(0, threshold - points);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(referralLink);
      haptics.notify('success');
      setCopied(true);
      onToast('success', 'Referral link copied!');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast('info', referralLink);
    }
  };

  const handleShareTelegram = () => {
    haptics.impact('medium');
    const shareText =
      'Sign & install iOS .ipa apps Over-The-Air on A7 Pass! Join with my invite link and verify your iPhone:';
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(referralLink)}&text=${encodeURIComponent(shareText)}`;
    openTelegramShareLink(shareUrl);
  };

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
          />

          <motion.div
            initial={{ y: '100%', opacity: 0.85 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: '100%', opacity: 0.85 }}
            transition={LIQUID_SPRING}
            className="liquid-glass-elevated relative z-10 w-full max-w-[430px] rounded-t-[32px] px-5 pt-3 max-h-[88vh] overflow-y-auto"
            style={{ paddingBottom: 'calc(var(--safe-bottom) + 22px)' }}
          >
            <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-white/30" />

            {/* Header */}
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-11 w-11 rounded-[16px] bg-gradient-to-br from-emerald-400/25 via-sky-400/20 to-indigo-400/25 border border-emerald-300/35 flex items-center justify-center shrink-0">
                  <Gift className="h-5 w-5 text-emerald-300" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-[18px] font-bold tracking-tight leading-snug">
                    Invite &amp; Earn Free Cert
                  </h2>
                  <p
                    className="text-[12px] mt-0.5 leading-snug"
                    style={{ color: 'var(--lg-text-secondary)' }}
                  >
                    Unlock a 1-Year iOS Developer Certificate for 0 Stars
                  </p>
                </div>
              </div>

              <button
                type="button"
                aria-label="Close Invite and Earn"
                onClick={() => {
                  haptics.impact('soft');
                  onClose();
                }}
                className="h-8 w-8 rounded-full flex items-center justify-center shrink-0"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Active Free Voucher Banner */}
            {vouchers > 0 && (
              <div className="mt-4 rounded-[20px] p-3.5 bg-emerald-400/12 border border-emerald-400/35 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Ticket className="h-4 w-4 text-emerald-300 shrink-0" />
                    <span className="text-[13px] font-bold text-emerald-300">
                      {vouchers} Free 1-Year Cert Voucher{vouchers > 1 ? 's' : ''} Ready!
                    </span>
                  </div>
                  <Sparkles className="h-4 w-4 text-emerald-300" />
                </div>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  transition={LIQUID_SPRING}
                  onClick={() => {
                    haptics.impact('medium');
                    onClose();
                    onGoToCerts();
                  }}
                  className="w-full rounded-full py-2.5 px-4 text-[12.5px] font-semibold text-slate-950 bg-gradient-to-r from-emerald-300 via-teal-300 to-sky-300 shadow-[0_8px_20px_-6px_rgba(52,211,153,0.65)]"
                >
                  Redeem on iOS Certs Now
                </motion.button>
              </div>
            )}

            {/* Progress Card */}
            <div
              className="mt-4 rounded-[22px] p-4 space-y-3"
              style={{
                background: 'var(--lg-surface-subtle)',
                border: '1px solid var(--lg-border)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold">Progress to Next Free Cert</span>
                <span className="text-[13px] font-bold text-sky-300">
                  {points} / {threshold}
                </span>
              </div>

              <div className="h-2.5 w-full rounded-full overflow-hidden bg-slate-900/50 border border-white/10">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${progressPct}%` }}
                  transition={LIQUID_SPRING}
                  className="h-full rounded-full bg-gradient-to-r from-sky-400 via-cyan-300 to-emerald-300"
                />
              </div>

              <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--lg-text-secondary)' }}>
                {remaining === 0
                  ? 'Goal reached! Your voucher has been credited.'
                  : `Invite ${remaining} more friend${remaining > 1 ? 's' : ''} who verif${remaining > 1 ? 'y' : 'ies'} a real iPhone UDID (or completes a purchase) to unlock 1 Free Certificate Voucher.`}
              </p>

              {/* Compact Telemetry Pills */}
              <div className="grid grid-cols-3 gap-2 pt-1">
                <div className="rounded-[14px] py-2 px-2.5 text-center bg-black/15 border border-white/10">
                  <p className="text-[15px] font-bold text-emerald-300">
                    {loading ? '…' : qualifiedCount}
                  </p>
                  <p className="text-[10px]" style={{ color: 'var(--lg-text-muted)' }}>
                    Qualified
                  </p>
                </div>
                <div className="rounded-[14px] py-2 px-2.5 text-center bg-black/15 border border-white/10">
                  <p className="text-[15px] font-bold text-amber-300">
                    {loading ? '…' : pendingCount}
                  </p>
                  <p className="text-[10px]" style={{ color: 'var(--lg-text-muted)' }}>
                    Pending
                  </p>
                </div>
                <div className="rounded-[14px] py-2 px-2.5 text-center bg-black/15 border border-white/10">
                  <p className="text-[15px] font-bold text-sky-300">{vouchers}</p>
                  <p className="text-[10px]" style={{ color: 'var(--lg-text-muted)' }}>
                    Vouchers
                  </p>
                </div>
              </div>
            </div>

            {/* Personal Invite Link */}
            <div className="mt-4 space-y-2.5">
              <div
                className="rounded-[16px] px-3.5 py-2.5 flex items-center justify-between gap-2"
                style={{
                  background: 'var(--lg-input-bg)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <span className="text-[11.5px] font-mono truncate select-all">
                  {referralLink}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="shrink-0 rounded-full px-3 py-1.5 text-[11.5px] font-semibold bg-sky-400/15 text-sky-300 inline-flex items-center gap-1"
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>

              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                transition={LIQUID_SPRING}
                onClick={handleShareTelegram}
                className="w-full rounded-full py-3 px-4 text-[13.5px] font-semibold text-slate-950 bg-gradient-to-r from-sky-300 via-sky-400 to-cyan-300 shadow-[0_8px_24px_-6px_rgba(56,189,248,0.75)] flex items-center justify-center gap-2"
              >
                <Send className="h-4 w-4" />
                <span>Share Invite Link in Telegram</span>
              </motion.button>
            </div>

            {/* Anti-Abuse Transparency Notice */}
            <div
              className="mt-4 rounded-[16px] p-3 flex items-start gap-2.5 text-[11px] leading-relaxed"
              style={{
                background: 'var(--lg-surface-subtle)',
                border: '1px solid var(--lg-border)',
                color: 'var(--lg-text-muted)',
              }}
            >
              <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>
                <strong style={{ color: 'var(--lg-text-secondary)' }}>Hardware Anti-Abuse:</strong>{' '}
                Each invited friend qualifies only after verifying a unique iPhone UDID never linked
                to another account, or completing a Telegram Stars order.
              </span>
            </div>

            <div
              className="mt-2.5 flex items-center justify-center gap-1.5 text-[10.5px]"
              style={{ color: 'var(--lg-text-muted)' }}
            >
              <Users className="h-3 w-3" />
              <span>Instant bot alerts whenever a friend qualifies</span>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
