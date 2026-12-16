/**
 * Native Telegram WebApp runtime wrapper reading directly from the official
 * `window.Telegram.WebApp` script loaded synchronously in `index.html`.
 *
 * IMPORTANT: Do NOT import `@twa-dev/sdk` at runtime — its bundled copy of
 * `telegram-web-apps.js` overwrites `window.Telegram.WebApp` and strips the
 * `Telegram.WebApp.Serverless` RPC bridge!
 */

export type HapticImpactStyle = 'light' | 'medium' | 'heavy' | 'rigid' | 'soft';
export type HapticNotificationType = 'error' | 'success' | 'warning';

export interface TelegramWebAppInstance {
  initData?: string;
  initDataUnsafe?: {
    user?: {
      id: number;
      first_name?: string;
      last_name?: string;
      username?: string;
      language_code?: string;
    };
  };
  platform?: string;
  version?: string;
  colorScheme?: 'dark' | 'light';
  ready?: () => void;
  expand?: () => void;
  disableVerticalSwipes?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  onEvent?: (eventType: string, cb: () => void) => void;
  offEvent?: (eventType: string, cb: () => void) => void;
  HapticFeedback?: {
    impactOccurred: (style: HapticImpactStyle) => void;
    notificationOccurred: (type: HapticNotificationType) => void;
    selectionChanged: () => void;
  };
  BackButton?: {
    show: () => void;
    hide: () => void;
    onClick: (cb: () => void) => void;
    offClick: (cb: () => void) => void;
  };
  openInvoice?: (url: string, cb: (status: string) => void) => void;
  openLink?: (url: string, options?: { try_instant_view?: boolean }) => void;
  openTelegramLink?: (url: string) => void;
  Serverless?: {
    call<TResult = unknown>(
      endpointName: string,
      input: Record<string, unknown>,
      callback: (
        err: {
          message: string;
          type?: string;
          status?: number;
          parameters?: Record<string, unknown>;
        } | null,
        result: TResult
      ) => void
    ): void;
  };
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebAppInstance;
    };
  }
}

export function getTelegramWebApp(): TelegramWebAppInstance | null {
  if (typeof window === 'undefined') return null;
  return window.Telegram?.WebApp ?? null;
}

export interface TelegramDiagnostics {
  hasTelegram: boolean;
  hasWebApp: boolean;
  hasServerless: boolean;
  hasInitData: boolean;
  platform: string;
  version: string;
}

export function getTelegramDiagnostics(): TelegramDiagnostics {
  const hasTelegram = typeof window !== 'undefined' && Boolean(window.Telegram);
  const wa = getTelegramWebApp();
  return {
    hasTelegram,
    hasWebApp: Boolean(wa),
    hasServerless: Boolean(wa?.Serverless && typeof wa.Serverless.call === 'function'),
    hasInitData: Boolean(wa?.initData && wa.initData.length > 0),
    platform: wa?.platform || 'unknown',
    version: wa?.version || 'unknown',
  };
}

export function isInsideTelegram(): boolean {
  return getTelegramDiagnostics().hasInitData;
}

/**
 * Initialize native Telegram Mini App chrome, expand viewport,
 * bind safe-area & theme CSS tokens.
 */
export function initTelegramApp(onThemeChange?: (scheme: 'dark' | 'light') => void): () => void {
  const applyScheme = (scheme: 'dark' | 'light') => {
    document.documentElement.setAttribute('data-theme', scheme);
    onThemeChange?.(scheme);
  };

  const wa = getTelegramWebApp();
  if (!wa) {
    const prefersDark =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyScheme(prefersDark ? 'dark' : 'light');
    return () => {};
  }

  try {
    wa.ready?.();
    wa.expand?.();
    wa.disableVerticalSwipes?.();

    const syncTheme = () => {
      const scheme: 'dark' | 'light' = wa.colorScheme === 'light' ? 'light' : 'dark';
      applyScheme(scheme);

      const headerColor = scheme === 'dark' ? '#070b14' : '#eef4fb';
      const bgColor = scheme === 'dark' ? '#050811' : '#eaf1fa';
      try {
        wa.setHeaderColor?.(headerColor);
        wa.setBackgroundColor?.(bgColor);
      } catch {
        // Older Telegram clients ignore custom hex header colors
      }
    };

    syncTheme();
    wa.onEvent?.('themeChanged', syncTheme);

    return () => {
      wa.offEvent?.('themeChanged', syncTheme);
    };
  } catch {
    applyScheme('dark');
    return () => {};
  }
}

export const haptics = {
  impact(style: HapticImpactStyle = 'light') {
    try {
      getTelegramWebApp()?.HapticFeedback?.impactOccurred(style);
    } catch {
      // Safe no-op in browser preview
    }
  },
  selection() {
    try {
      getTelegramWebApp()?.HapticFeedback?.selectionChanged();
    } catch {
      // Safe no-op in browser preview
    }
  },
  notify(type: HapticNotificationType) {
    try {
      getTelegramWebApp()?.HapticFeedback?.notificationOccurred(type);
    } catch {
      // Safe no-op in browser preview
    }
  },
};

/**
 * Bind Telegram's native top-left BackButton to an overlay/sheet state.
 */
export function bindTelegramBackButton(visible: boolean, onBack: () => void): () => void {
  const btn = getTelegramWebApp()?.BackButton;
  if (!btn) return () => {};
  if (!visible) {
    btn.hide();
    return () => {};
  }
  btn.onClick(onBack);
  btn.show();
  return () => {
    btn.offClick(onBack);
    btn.hide();
  };
}

/**
 * Open a native Telegram Stars (`XTR`) invoice sheet inside the Mini App.
 */
export function openTelegramInvoice(invoiceUrl: string): Promise<'paid' | 'cancelled' | 'failed' | 'pending'> {
  return new Promise((resolve) => {
    const wa = getTelegramWebApp();
    if (wa?.openInvoice) {
      wa.openInvoice(invoiceUrl, (status) => {
        resolve(status as 'paid' | 'cancelled' | 'failed' | 'pending');
      });
      return;
    }
    resolve('paid');
  });
}

/**
 * Open an external URL (e.g., iOS Safari `.mobileconfig` UDID profile, OTA install page,
 * or custom iOS app schemes such as `ashellmini://` and `sidestore://`).
 * Telegram's `WebApp.openLink` only accepts `http://` and `https://` URLs and silently
 * rejects custom URL schemes, so custom schemes hand off directly via `window.location.href`.
 */
export function openExternalSafariLink(url: string): void {
  const isHttp = /^https?:\/\//i.test(url);
  if (!isHttp) {
    window.location.href = url;
    return;
  }
  const wa = getTelegramWebApp();
  if (wa?.openLink) {
    wa.openLink(url, { try_instant_view: false });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * Open a `https://t.me/...` link natively inside Telegram (e.g. `t.me/share/url`).
 */
export function openTelegramShareLink(url: string): void {
  const wa = getTelegramWebApp();
  if (wa?.openTelegramLink) {
    wa.openTelegramLink(url);
    return;
  }
  openExternalSafariLink(url);
}
