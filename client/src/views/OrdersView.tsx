import { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileText,
  Lock,
  PackageOpen,
  Send,
  ShieldCheck,
  Smartphone,
  Star,
} from 'lucide-react';
import { LiquidGlassCard } from '../components/LiquidGlassCard';
import { callServerless, ServerlessEndpointError } from '../lib/serverlessClient';
import { haptics, openExternalSafariLink } from '../lib/telegram';
import { useAppStore } from '../store/useAppStore';

export function OrdersView() {
  const orders = useAppStore((s) => s.orders);
  const showToast = useAppStore((s) => s.showToast);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const openSignerWithIpa = useAppStore((s) => s.openSignerWithIpa);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [busyOrderId, setBusyOrderId] = useState<number | null>(null);

  const handleCopy = async (value: string, label = 'Copied to clipboard.') => {
    try {
      await navigator.clipboard.writeText(value);
      haptics.notify('success');
      setCopiedKey(value);
      showToast('success', label);
      setTimeout(() => setCopiedKey((curr) => (curr === value ? null : curr)), 2000);
    } catch {
      showToast('error', 'Clipboard access denied.');
    }
  };

  const handleProtectedAction = async (
    orderId: number,
    productTitle: string,
    action: 'free_install' | 'cloud_sign' | 'download'
  ) => {
    if (busyOrderId === orderId) return;
    haptics.impact('light');
    setBusyOrderId(orderId);
    try {
      const res = await callServerless('getOrderInstallUrl', {
        orderId,
        action: action === 'download' ? 'download' : 'install',
      });
      if (action === 'download') {
        openExternalSafariLink(res.url);
      } else {
        openSignerWithIpa({
          url: res.url,
          name: productTitle,
          mode: action === 'free_install' ? 'free' : 'cloud',
        });
      }
    } catch (err) {
      const msg = err instanceof ServerlessEndpointError ? err.message : 'Action unavailable.';
      showToast('error', msg);
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleResendAsset = async (orderId: number) => {
    if (busyOrderId === orderId) return;
    haptics.impact('light');
    setBusyOrderId(orderId);
    try {
      await callServerless('resendOrderAsset', { orderId });
      haptics.notify('success');
      showToast('success', 'Sent to your Telegram chat!');
    } catch (err) {
      const msg = err instanceof ServerlessEndpointError ? err.message : 'Could not send to chat.';
      showToast('error', msg);
    } finally {
      setBusyOrderId(null);
    }
  };

  if (orders.length === 0) {
    return (
      <LiquidGlassCard className="p-8 text-center space-y-3">
        <div className="mx-auto h-12 w-12 rounded-2xl bg-sky-500/12 border border-sky-500/20 flex items-center justify-center">
          <PackageOpen className="h-6 w-6 text-sky-600" />
        </div>
        <h2 className="text-[16px] font-semibold">No Orders Yet</h2>
        <p className="text-[12.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
          Products, IPA apps, files, and license keys you claim or purchase appear here.
        </p>
        <button
          type="button"
          onClick={() => setActiveTab('store')}
          className="rounded-full px-5 py-2.5 text-[12.5px] font-semibold text-white bg-[#007AFF]"
        >
          Browse Store
        </button>
      </LiquidGlassCard>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-[16px] font-bold tracking-tight">My Orders &amp; Vault</h2>
        <span className="text-[11.5px]" style={{ color: 'var(--lg-text-muted)' }}>
          {orders.length} archived
        </span>
      </div>

      {orders.map((order) => {
        const payload = order.deliveredPayload;
        const isIpa = payload?.sourceType === 'ipa_app';
        const isInstallOnly = isIpa && (payload?.ipaDeliveryMode || 'install_only') === 'install_only';
        const hasIpaSource = Boolean(isIpa && (payload?.hasPrivateIpa || payload?.assetUuid || payload?.ipaUrl));
        const hasR2File = Boolean(!isIpa && payload?.assetUuid);
        const hasTelegramFile = Boolean(payload?.telegramFileId);
        const hasDocumentText = Boolean(payload?.documentText);
        const isBusy = busyOrderId === order.id;

        return (
          <LiquidGlassCard key={order.id} className="p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px]" style={{ color: 'var(--lg-accent)' }}>
                    {order.orderCode}
                  </span>
                  {order.quantity > 1 && (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                      style={{ background: 'var(--lg-surface-subtle)', border: '1px solid var(--lg-border)' }}
                    >
                      ×{order.quantity}
                    </span>
                  )}
                </div>
                <h3 className="text-[14.5px] font-semibold mt-0.5 truncate">
                  {order.productTitle}
                </h3>
                <p className="text-[11px]" style={{ color: 'var(--lg-text-muted)' }}>
                  {new Date(order.createdAt).toLocaleString()}
                </p>
              </div>

              {order.amount === 0 ? (
                <span
                  className="rounded-full px-2.5 py-1 text-[11px] font-semibold shrink-0"
                  style={{ background: 'var(--lg-surface-subtle)', border: '1px solid var(--lg-border)' }}
                >
                  Free
                </span>
              ) : (
                <div className="flex items-center gap-1 shrink-0 rounded-full px-2.5 py-1 bg-amber-500/10 border border-amber-500/20">
                  <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500" />
                  <span className="text-[12.5px] font-semibold">{order.amount}</span>
                </div>
              )}
            </div>

            {payload?.keys && payload.keys.length > 0 && (
              <div className="space-y-1.5">
                {payload.keys.map((keyVal) => (
                  <button
                    key={keyVal}
                    type="button"
                    onClick={() => void handleCopy(keyVal, 'Code copied to clipboard.')}
                    className="w-full rounded-[14px] px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-transform active:scale-[0.99]"
                    style={{
                      background: 'var(--lg-input-bg)',
                      border: '1px solid var(--lg-border)',
                    }}
                  >
                    <code className="font-mono text-[12px] truncate" style={{ color: 'var(--lg-accent)' }}>
                      {keyVal}
                    </code>
                    {copiedKey === keyVal ? (
                      <Check className="h-4 w-4 text-sky-500 shrink-0" />
                    ) : (
                      <Copy
                        className="h-4 w-4 shrink-0"
                        style={{ color: 'var(--lg-text-secondary)' }}
                      />
                    )}
                  </button>
                ))}
              </div>
            )}

            {hasDocumentText && (
              <div
                className="rounded-[14px] p-3 space-y-2"
                style={{
                  background: 'var(--lg-input-bg)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
                    <FileText className="h-3.5 w-3.5 text-sky-500" />
                    Document Content
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopy(payload!.documentText!, 'Document text copied.')
                    }
                    className="text-[11px] font-semibold text-sky-600"
                  >
                    {copiedKey === payload!.documentText ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre className="whitespace-pre-wrap break-words text-[11.5px] font-mono leading-relaxed">
                  {payload!.documentText}
                </pre>
              </div>
            )}

            {(hasIpaSource || hasR2File || hasTelegramFile) && (
              <div className="flex flex-wrap gap-2">
                {hasIpaSource && (
                  <>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        void handleProtectedAction(order.id, order.productTitle, 'free_install')
                      }
                      className="flex-1 min-w-[120px] rounded-full py-2 px-3 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold text-white bg-[#007AFF] disabled:opacity-45"
                    >
                      <Smartphone className="h-3.5 w-3.5" />
                      Install (Free)
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        void handleProtectedAction(order.id, order.productTitle, 'cloud_sign')
                      }
                      className="flex-1 min-w-[120px] rounded-full py-2 px-3 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold disabled:opacity-45"
                      style={{
                        background: 'var(--lg-btn-sec-bg)',
                        border: '1px solid var(--lg-btn-sec-border)',
                        color: 'var(--lg-btn-sec-text)',
                      }}
                    >
                      <ShieldCheck className="h-3.5 w-3.5 text-sky-500" />
                      Sign (Cloud)
                    </button>
                    {!isInstallOnly && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void handleProtectedAction(order.id, order.productTitle, 'download')
                        }
                        className="w-full rounded-full py-2 px-3 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold disabled:opacity-45"
                        style={{
                          background: 'var(--lg-btn-sec-bg)',
                          border: '1px solid var(--lg-btn-sec-border)',
                          color: 'var(--lg-btn-sec-text)',
                        }}
                      >
                        <Download className="h-3.5 w-3.5 text-sky-500" />
                        Download {payload?.fileName || '.IPA File'}
                      </button>
                    )}
                    {isInstallOnly && (
                      <div
                        className="w-full flex items-center gap-1.5 text-[11px] px-1"
                        style={{ color: 'var(--lg-text-muted)' }}
                      >
                        <Lock className="h-3 w-3 shrink-0" />
                        <span>Protected Install-Only mode — raw IPA file hidden</span>
                      </div>
                    )}
                  </>
                )}

                {hasR2File && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void handleProtectedAction(order.id, order.productTitle, 'download')
                    }
                    className="w-full rounded-full py-2 px-3 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold text-white bg-[#007AFF] disabled:opacity-45"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download {payload?.fileName || 'File'}
                  </button>
                )}

                {hasTelegramFile && !isInstallOnly && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleResendAsset(order.id)}
                    className="w-full rounded-full py-2 px-3 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold disabled:opacity-45"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    <Send className="h-3.5 w-3.5 text-sky-500" />
                    <span>Send {payload?.fileName || 'File'} to Telegram Chat</span>
                  </button>
                )}
              </div>
            )}

            {payload?.instructions && (
              <p className="text-[11.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                {payload.instructions}
              </p>
            )}
          </LiquidGlassCard>
        );
      })}
    </div>
  );
}
