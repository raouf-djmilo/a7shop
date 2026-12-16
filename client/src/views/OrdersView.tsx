import { useState } from 'react';
import { Check, Copy, PackageOpen, Star } from 'lucide-react';
import { LiquidGlassCard } from '../components/LiquidGlassCard';
import { haptics } from '../lib/telegram';
import { useAppStore } from '../store/useAppStore';

export function OrdersView() {
  const orders = useAppStore((s) => s.orders);
  const showToast = useAppStore((s) => s.showToast);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = async (keyValue: string) => {
    try {
      await navigator.clipboard.writeText(keyValue);
      haptics.notify('success');
      setCopiedKey(keyValue);
      showToast('success', 'License key copied to clipboard.');
      setTimeout(() => setCopiedKey((curr) => (curr === keyValue ? null : curr)), 2000);
    } catch {
      showToast('error', 'Clipboard access denied.');
    }
  };

  if (orders.length === 0) {
    return (
      <LiquidGlassCard className="p-8 text-center space-y-3">
        <div className="mx-auto h-12 w-12 rounded-2xl bg-sky-400/15 border border-sky-300/30 flex items-center justify-center">
          <PackageOpen className="h-6 w-6 text-sky-300" />
        </div>
        <h2 className="text-[16px] font-semibold">No Orders Yet</h2>
        <p className="text-[12.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
          Digital keys and iOS certificates you purchase will appear here instantly.
        </p>
        <button
          type="button"
          onClick={() => setActiveTab('store')}
          className="rounded-full px-5 py-2.5 text-[12.5px] font-semibold text-slate-950 bg-sky-400"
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

      {orders.map((order) => (
        <LiquidGlassCard key={order.id} className="p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px]" style={{ color: 'var(--lg-accent)' }}>
                  {order.orderCode}
                </span>
                <span className="rounded-full bg-emerald-400/15 border border-emerald-300/30 px-2 py-0.5 text-[9.5px] font-semibold uppercase text-emerald-300">
                  {order.status}
                </span>
              </div>
              <h3 className="text-[14.5px] font-semibold mt-1 truncate">
                {order.productTitle}
              </h3>
              <p className="text-[11px]" style={{ color: 'var(--lg-text-muted)' }}>
                {new Date(order.createdAt).toLocaleString()}
              </p>
            </div>

            <div className="flex items-center gap-1 shrink-0 rounded-full px-2.5 py-1 bg-amber-400/12 border border-amber-300/25">
              <Star className="h-3.5 w-3.5 text-amber-400 fill-amber-400" />
              <span className="text-[12.5px] font-bold">{order.amount}</span>
            </div>
          </div>

          {order.deliveredPayload?.keys && order.deliveredPayload.keys.length > 0 && (
            <div className="space-y-1.5">
              {order.deliveredPayload.keys.map((keyVal) => (
                <button
                  key={keyVal}
                  type="button"
                  onClick={() => handleCopy(keyVal)}
                  className="w-full rounded-[14px] px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-transform active:scale-[0.99]"
                  style={{
                    background: 'var(--lg-input-bg)',
                    border: '1px solid var(--lg-border)',
                  }}
                >
                  <code className="font-mono text-[12px] text-sky-300 truncate">
                    {keyVal}
                  </code>
                  {copiedKey === keyVal ? (
                    <Check className="h-4 w-4 text-emerald-400 shrink-0" />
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

          {order.deliveredPayload?.instructions && (
            <p className="text-[11.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
              {order.deliveredPayload.instructions}
            </p>
          )}
        </LiquidGlassCard>
      ))}
    </div>
  );
}
