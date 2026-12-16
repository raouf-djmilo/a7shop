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

interface AppState {
  theme: 'dark' | 'light';
  activeTab: AppTab;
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

export const useAppStore = create<AppState>((set, get) => ({
  theme: 'dark',
  activeTab: 'store',
  bootstrapping: true,
  error: null,

  user: null,
  catalog: [],
  orders: [],
  signingJobs: [],
  vaultCerts: [],
  maintenanceMode: false,
  referralThreshold: 10,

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
    set({ bootstrapping: true, error: null });
    try {
      const [boot, ordersRes, jobsRes, vaultRes] = await Promise.all([
        callServerless('getBootstrap', {}),
        callServerless('getUserOrders', { limit: 30 }),
        callServerless('getSigningJobs', { limit: 15 }),
        callServerless('getUserCertificates', {}).catch(() => ({ certificates: [] })),
      ]);

      let activeUser = boot.user;

      // Closed-loop UDID verification: detect `startapp=udid_<nonce>` deep link from iOS Safari
      const startParam = (
        getTelegramWebApp()?.initDataUnsafe as { start_param?: string } | undefined
      )?.start_param;

      if (typeof startParam === 'string' && startParam.startsWith('udid_')) {
        try {
          const verified = await callServerless('completeUdidVerification', {
            nonce: startParam,
          });
          activeUser = verified.user;
          if (verified.synced) {
            get().showToast(
              'success',
              `Verified ${verified.user.deviceModel || 'iPhone'}${verified.user.iosVersion ? ` • ${verified.user.iosVersion}` : ''}!`
            );
          }
        } catch {
          // Nonce already claimed or expired; ignore cleanly
        }
      }

      set({
        user: activeUser,
        catalog: boot.catalog,
        maintenanceMode: boot.maintenanceMode,
        referralThreshold: boot.referralThreshold ?? 10,
        orders: ordersRes.orders,
        signingJobs: jobsRes.jobs,
        vaultCerts: vaultRes.certificates,
        bootstrapping: false,
      });
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : 'Failed to initialize A7SHOP',
        bootstrapping: false,
      });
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
