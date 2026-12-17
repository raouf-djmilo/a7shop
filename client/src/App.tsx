import { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, CheckCircle2, Info } from 'lucide-react';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { TopHeader } from './components/TopHeader';
import { LiquidGlassDock } from './components/LiquidGlassDock';
import { ProductDetailSheet } from './components/ProductDetailSheet';
import { UdidVerifySheet } from './components/UdidVerifySheet';
import { InviteEarnSheet } from './components/InviteEarnSheet';
import { LIQUID_SPRING, LiquidGlassCard } from './components/LiquidGlassCard';
import { StoreView } from './views/StoreView';
import { SignerView } from './views/SignerView';
import { OrdersView } from './views/OrdersView';
import { AdminView } from './views/AdminView';
import { getTelegramDiagnostics, getTelegramWebApp, initTelegramApp } from './lib/telegram';
import { useAppStore } from './store/useAppStore';

export function App() {
  const activeTab = useAppStore((s) => s.activeTab);
  const bootstrapping = useAppStore((s) => s.bootstrapping);
  const error = useAppStore((s) => s.error);
  const user = useAppStore((s) => s.user);
  const orders = useAppStore((s) => s.orders);
  const selectedProduct = useAppStore((s) => s.selectedProduct);
  const udidSheetOpen = useAppStore((s) => s.udidSheetOpen);
  const inviteSheetOpen = useAppStore((s) => s.inviteSheetOpen);
  const referralThreshold = useAppStore((s) => s.referralThreshold);
  const syncingDevice = useAppStore((s) => s.syncingDevice);
  const toast = useAppStore((s) => s.toast);

  const setTheme = useAppStore((s) => s.setTheme);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setSelectedCategory = useAppStore((s) => s.setSelectedCategory);
  const setSelectedProduct = useAppStore((s) => s.setSelectedProduct);
  const setUdidSheetOpen = useAppStore((s) => s.setUdidSheetOpen);
  const setInviteSheetOpen = useAppStore((s) => s.setInviteSheetOpen);
  const markUdidPending = useAppStore((s) => s.markUdidPending);
  const syncDeviceVerification = useAppStore((s) => s.syncDeviceVerification);
  const showToast = useAppStore((s) => s.showToast);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const refreshOrders = useAppStore((s) => s.refreshOrders);

  useEffect(() => {
    const cleanup = initTelegramApp(setTheme);
    void bootstrap();
    return cleanup;
  }, [bootstrap, setTheme]);

  // Auto-sync UDID whenever Telegram iOS resumes the already-open Mini App from Safari
  useEffect(() => {
    const handleResume = () => {
      const state = useAppStore.getState();
      if (state.bootstrapping) return;
      if (state.pendingUdidSync || state.udidSheetOpen || !state.user?.udid) {
        void state.syncDeviceVerification(true);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') handleResume();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', handleResume);

    const wa = getTelegramWebApp();
    wa?.onEvent?.('activated', handleResume);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', handleResume);
      wa?.offEvent?.('activated', handleResume);
    };
  }, []);

  return (
    <div className="relative min-h-[var(--app-height)] w-full overflow-x-hidden">
      <AmbientBackdrop />

      <div className="relative z-10 flex min-h-[var(--app-height)] flex-col">
        <TopHeader user={user} onOpenDeviceSheet={() => setUdidSheetOpen(true)} />

        {/* Main Mobile-First Viewport with generous pb-36 + safe-area so Dock never overlaps forms */}
        <main
          className="mx-auto w-full max-w-[430px] flex-1 px-4 pt-1 pb-36"
          style={{ paddingBottom: 'calc(var(--safe-bottom) + 152px)' }}
        >
          {bootstrapping ? (
            <div className="space-y-3 pt-2 animate-pulse">
              <div className="liquid-glass h-11 rounded-full" />
              <div className="liquid-glass h-10 rounded-full" />
              <div className="grid grid-cols-2 gap-3">
                <div className="liquid-glass h-44 rounded-[24px]" />
                <div className="liquid-glass h-44 rounded-[24px]" />
                <div className="liquid-glass h-44 rounded-[24px]" />
                <div className="liquid-glass h-44 rounded-[24px]" />
              </div>
            </div>
          ) : error ? (
            <LiquidGlassCard className="p-6 text-center space-y-3 mt-6">
              <AlertCircle className="h-8 w-8 text-rose-400 mx-auto" />
              <p className="text-[14px] font-semibold">{error}</p>
              <button
                type="button"
                onClick={() => void bootstrap()}
                className="rounded-full px-5 py-2 text-[12.5px] font-semibold text-slate-950 bg-sky-400"
              >
                Retry
              </button>
              {(() => {
                const d = getTelegramDiagnostics();
                return (
                  <p
                    className="pt-2 text-[10px] font-mono break-all leading-relaxed"
                    style={{ color: 'var(--lg-text-muted)' }}
                  >
                    tg={String(d.hasTelegram)} wa={String(d.hasWebApp)} srv=
                    {String(d.hasServerless)} init={String(d.hasInitData)} plat={d.platform}{' '}
                    v={d.version}
                  </p>
                );
              })()}
            </LiquidGlassCard>
          ) : (
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              >
                {activeTab === 'store' && <StoreView />}
                {activeTab === 'signer' && <SignerView />}
                {activeTab === 'orders' && <OrdersView />}
                {activeTab === 'admin' && user?.isAdmin && <AdminView />}
              </motion.div>
            </AnimatePresence>
          )}
        </main>

        {/* Floating Liquid Glass Navigation Dock */}
        <LiquidGlassDock
          activeTab={activeTab}
          showAdmin={Boolean(user?.isAdmin)}
          ordersCount={orders.length}
          onSelect={setActiveTab}
        />
      </div>

      {/* Guided iPhone UDID Verification Sheet */}
      <UdidVerifySheet
        open={udidSheetOpen}
        user={user}
        syncing={syncingDevice}
        onClose={() => setUdidSheetOpen(false)}
        onSafariOpened={markUdidPending}
        onSyncNow={() => syncDeviceVerification(false)}
        onToast={showToast}
      />

      {/* Invite & Earn Rewards Sheet */}
      <InviteEarnSheet
        open={inviteSheetOpen}
        user={user}
        fallbackThreshold={referralThreshold}
        onClose={() => setInviteSheetOpen(false)}
        onGoToCerts={() => {
          setSelectedCategory('ios_cert');
          setActiveTab('store');
        }}
        onToast={showToast}
      />

      {/* Product Detail Bottom Sheet */}
      <ProductDetailSheet
        product={selectedProduct}
        user={user}
        onClose={() => setSelectedProduct(null)}
        onOpenDeviceSheet={() => setUdidSheetOpen(true)}
        onPurchased={async () => {
          await Promise.all([bootstrap(), refreshCatalog(), refreshOrders()]);
          setActiveTab('orders');
        }}
        onToast={showToast}
      />

      {/* Floating Glass Toast Notification */}
      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            initial={{ opacity: 0, y: -24, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -16, scale: 0.96 }}
            transition={LIQUID_SPRING}
            className="fixed inset-x-4 z-50 flex justify-center pointer-events-none"
            style={{ top: 'calc(var(--safe-top) + 14px)' }}
          >
            <div className="liquid-glass-elevated pointer-events-auto w-full max-w-[400px] rounded-[22px] px-4 py-3 flex items-start gap-2.5 text-[12.5px] font-medium leading-snug overflow-hidden">
              {toast.tone === 'success' && (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              )}
              {toast.tone === 'error' && (
                <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              {toast.tone === 'info' && (
                <Info className="h-4 w-4 text-sky-400 shrink-0 mt-0.5" />
              )}
              <span className="min-w-0 flex-1 whitespace-normal break-words [overflow-wrap:anywhere]">
                {toast.message}
              </span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
export default App;
