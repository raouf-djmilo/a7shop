import { create } from 'zustand';
import type {
  AppTab,
  OrderRecord,
  Product,
  ProductCategory,
  SigningJob,
  UserProfile,
  VaultCertificate,
} from '../types/domain';
import { callServerless } from '../lib/serverlessClient';
import { getTelegramWebApp, haptics } from '../lib/telegram';

export interface ToastNotice {
  id: number;
  tone: 'success' | 'error' | 'info';
  message: string;
}

interface CachedBootSnapshot {
  user: UserProfile | null;
  catalog: Product[];
  maintenanceMode: boolean;
  referralThreshold: number;
}

const BOOT_CACHE_KEY = 'a7pass_boot_cache_v1';

function readBootCache(): CachedBootSnapshot | null {
  try {
    const raw = localStorage.getItem(BOOT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedBootSnapshot;
    if (!parsed || !Array.isArray(parsed.catalog)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeBootCache(snapshot: CachedBootSnapshot): void {
  try {
    const serialized = JSON.stringify(snapshot);
    if (serialized.length < 400_000) {
      localStorage.setItem(BOOT_CACHE_KEY, serialized);
    }
  } catch {
    // ignore storage quota errors
  }
}

function readStartTab(): { tab?: AppTab; signerSub?: 'cloud' | 'free' } {
  const startParam = (
    getTelegramWebApp()?.initDataUnsafe as { start_param?: string } | undefined
  )?.start_param;
  if (typeof startParam !== 'string') return {};
  if (startParam === 'tab_signer_free') return { tab: 'signer', signerSub: 'free' };
  if (startParam === 'tab_signer_cloud' || startParam === 'tab_signer') {
    return { tab: 'signer', signerSub: 'cloud' };
  }
  if (startParam === 'tab_orders') return { tab: 'orders' };
  if (startParam === 'tab_store') return { tab: 'store' };
  if (startParam === 'tab_admin') return { tab: 'admin' };
  return {};
}

interface AppState {
  theme: 'dark' | 'light';
  activeTab: AppTab;
  signerInitialSubTab: 'cloud' | 'free' | null;
  prefillSignerIpa: { url: string; name?: string; mode?: 'free' | 'cloud' } | null;
  bootstrapping: boolean;
  error: string | null;

  user: UserProfile | null;
  catalog: Product[];
  orders: OrderRecord[];
  signingJobs: SigningJob[];
  vaultCerts: VaultCertificate[];
  maintenanceMode: boolean;
  referralThreshold: number;

  selectedCategory: ProductCategory | 'all';
  searchQuery: string;
  selectedProduct: Product | null;
  udidSheetOpen: boolean;
  inviteSheetOpen: boolean;
  pendingUdidSync: boolean;
  syncingDevice: boolean;
  toast: ToastNotice | null;

  setTheme: (theme: 'dark' | 'light') => void;
  setActiveTab: (tab: AppTab) => void;
  openSignerWithIpa: (ipa: { url: string; name?: string; mode?: 'free' | 'cloud' }) => void;
  clearPrefillSignerIpa: () => void;
  clearSignerInitialSubTab: () => void;
  setSelectedCategory: (cat: ProductCategory | 'all') => void;
  setSearchQuery: (q: string) => void;
  setSelectedProduct: (product: Product | null) => void;
  setUdidSheetOpen: (open: boolean) => void;
  setInviteSheetOpen: (open: boolean) => void;
  markUdidPending: () => void;
  syncDeviceVerification: (silent?: boolean) => Promise<boolean>;
  showToast: (tone: ToastNotice['tone'], message: string) => void;
  clearToast: () => void;

  bootstrap: () => Promise<void>;
  refreshCatalog: () => Promise<void>;
  refreshOrders: () => Promise<void>;
  refreshSigningJobs: () => Promise<void>;
  refreshVaultCerts: () => Promise<void>;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
const cachedBoot = readBootCache();
const initialStart = readStartTab();

export const useAppStore = create<AppState>((set, get) => ({
  theme: 'dark',
  activeTab: initialStart.tab && initialStart.tab !== 'admin' ? initialStart.tab : 'store',
  signerInitialSubTab: initialStart.signerSub ?? null,
  prefillSignerIpa: null,
  bootstrapping: !cachedBoot,
  error: null,

  user: cachedBoot?.user ?? null,
  catalog: cachedBoot?.catalog ?? [],
  orders: [],
  signingJobs: [],
  vaultCerts: [],
  maintenanceMode: cachedBoot?.maintenanceMode ?? false,
  referralThreshold: cachedBoot?.referralThreshold ?? 10,

  selectedCategory: 'all',
  searchQuery: '',
  selectedProduct: null,
  udidSheetOpen: false,
  inviteSheetOpen: false,
  pendingUdidSync: false,
  syncingDevice: false,
  toast: null,

  setTheme: (theme) => set({ theme }),

  setActiveTab: (tab) => {
    const { user, activeTab } = get();
    if (tab === 'admin' && !user?.isAdmin) return;
    if (tab !== activeTab) {
      haptics.selection();
      set({ activeTab: tab, selectedProduct: null });
    }
  },

  openSignerWithIpa: (ipa) => {
    haptics.selection();
    set({
      prefillSignerIpa: ipa,
      signerInitialSubTab: ipa.mode ?? 'cloud',
      activeTab: 'signer',
      selectedProduct: null,
    });
  },

  clearPrefillSignerIpa: () => set({ prefillSignerIpa: null }),
  clearSignerInitialSubTab: () => set({ signerInitialSubTab: null }),

  setSelectedCategory: (selectedCategory) => {
    haptics.selection();
    set({ selectedCategory });
  },

  setSearchQuery: (searchQuery) => set({ searchQuery }),

  setSelectedProduct: (selectedProduct) => {
    haptics.impact(selectedProduct ? 'light' : 'soft');
    set({ selectedProduct });
  },

  setUdidSheetOpen: (udidSheetOpen) => {
    haptics.impact(udidSheetOpen ? 'light' : 'soft');
    set({ udidSheetOpen });
  },

  setInviteSheetOpen: (inviteSheetOpen) => {
    haptics.impact(inviteSheetOpen ? 'light' : 'soft');
    set({ inviteSheetOpen });
  },

  markUdidPending: () => set({ pendingUdidSync: true }),

  syncDeviceVerification: async (silent = false) => {
    if (get().syncingDevice) return false;
    set({ syncingDevice: true });
    try {
      const res = await callServerless('completeUdidVerification', {});
      if (res.synced) {
        haptics.notify('success');
        set({
          user: res.user,
          pendingUdidSync: false,
          udidSheetOpen: false,
          syncingDevice: false,
        });
        get().showToast(
          'success',
          `Verified ${res.user.deviceModel || 'iPhone'}${res.user.iosVersion ? ` • ${res.user.iosVersion}` : ''}!`
        );
        return true;
      }

      set({ user: res.user, syncingDevice: false });
      if (!silent) {
        if (res.user.udid) {
          get().showToast('info', `${res.user.deviceModel || 'iPhone'} is already verified.`);
        } else {
          get().showToast(
            'info',
            'No new verification found yet. Install the profile in iOS Settings first.'
          );
        }
      }
      return false;
    } catch {
      set({ syncingDevice: false });
      if (!silent) {
        get().showToast('error', 'Could not sync device verification right now.');
      }
      return false;
    }
  },

  showToast: (tone, message) => {
    if (toastTimer) clearTimeout(toastTimer);
    if (tone === 'success') haptics.notify('success');
    if (tone === 'error') haptics.notify('error');
    const id = Date.now();
    set({ toast: { id, tone, message } });
    toastTimer = setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 3600);
  },

  clearToast: () => set({ toast: null }),

  bootstrap: async () => {
    if (!cachedBoot && !get().user) {
      set({ bootstrapping: true, error: null });
    } else {
      set({ error: null });
    }
    try {
      const boot = await callServerless('getBootstrap', {});
      const startInfo = readStartTab();
      const nextTab =
        startInfo.tab === 'admin' && boot.user.isAdmin
          ? 'admin'
          : get().activeTab;

      set({
        user: boot.user,
        catalog: boot.catalog,
        maintenanceMode: boot.maintenanceMode,
        referralThreshold: boot.referralThreshold ?? 10,
        activeTab: nextTab,
        bootstrapping: false,
      });

      writeBootCache({
        user: boot.user,
        catalog: boot.catalog,
        maintenanceMode: boot.maintenanceMode,
        referralThreshold: boot.referralThreshold ?? 10,
      });

      // Load secondary tabs non-blocking in parallel after UI is already interactive
      void Promise.allSettled([
        callServerless('getUserOrders', { limit: 30 }).then((r) => set({ orders: r.orders })),
        callServerless('getSigningJobs', { limit: 15 }).then((r) => set({ signingJobs: r.jobs })),
        callServerless('getUserCertificates', {}).then((r) =>
          set({ vaultCerts: r.certificates })
        ),
      ]);
    } catch (err) {
      if (!get().user) {
        set({
          error: err instanceof Error ? err.message : 'Failed to initialize A7 Pass',
          bootstrapping: false,
        });
      }
    }
  },

  refreshCatalog: async () => {
    try {
      const res = await callServerless('getCatalog', { category: 'all' });
      set({ catalog: res.products });
    } catch {
      // Keep existing catalog
    }
  },

  refreshOrders: async () => {
    try {
      const res = await callServerless('getUserOrders', { limit: 30 });
      set({ orders: res.orders });
    } catch {
      // Keep existing orders
    }
  },

  refreshSigningJobs: async () => {
    try {
      const res = await callServerless('getSigningJobs', { limit: 15 });
      set({ signingJobs: res.jobs });
    } catch {
      // Keep existing jobs
    }
  },

  refreshVaultCerts: async () => {
    try {
      const res = await callServerless('getUserCertificates', {});
      set({ vaultCerts: res.certificates });
    } catch {
      // Keep existing certs
    }
  },
}));
