/**
 * Typed wrapper around Telegram Serverless Mini App RPC:
 *   Telegram.WebApp.Serverless.call('<name>', input, (err, result) => ...)
 *
 * Includes a short iOS WKWebView bridge readiness wait and clean Vite dev fallback.
 */

import type {
  AdminStats,
  BootstrapApp,
  BotVaultFile,
  CertOrderRecord,
  CertSource,
  CertSupplier,
  CuratedRepo,
  OcspCheckResult,
  OrderRecord,
  PatcherPlatform,
  PatcherTweak,
  PatcherTweakCategory,
  Product,
  ProductCategory,
  ProductMetadata,
  PromoCodeRecord,
  PromoValidationResult,
  ReferralStats,
  ReferralSummary,
  RepoApp,
  RepoAppAdminRecord,
  RepoAppCategory,
  SigningJob,
  TopReferrer,
  UserProfile,
  VaultCertificate,
} from '../types/domain';
import { getTelegramWebApp } from './telegram';

interface TelegramServerlessErrorPayload {
  message: string;
  type?: string;
  status?: number;
  parameters?: Record<string, unknown>;
}

export class ServerlessEndpointError extends Error {
  readonly type: string;
  readonly parameters: Record<string, unknown>;
  readonly code: string;

  constructor(payload: TelegramServerlessErrorPayload) {
    super(payload.message || 'Serverless endpoint error');
    this.name = 'ServerlessEndpointError';
    this.type = payload.type || 'INTERNAL';
    this.parameters = payload.parameters || {};
    this.code =
      typeof payload.parameters?.code === 'string'
        ? payload.parameters.code
        : this.type;
  }
}

export interface EndpointContracts {
  getBootstrap: {
    input: Record<string, never>;
    output: {
      user: UserProfile;
      catalog: Product[];
      maintenanceMode: boolean;
      paypalEnabled: boolean;
      referralThreshold?: number;
    };
  };
  getCatalog: {
    input: { category?: ProductCategory | 'all' };
    output: { products: Product[] };
  };
  createStarsInvoice: {
    input: { productId: number; quantity?: number; promoCode?: string };
    output: {
      orderId: number;
      orderCode: string;
      invoiceUrl: string;
      amountStars: number;
      promoCode?: string | null;
      discountStars?: number;
    };
  };
  validatePromoCode: {
    input: { code: string; productId: number; quantity?: number };
    output: PromoValidationResult;
  };
  redeemFreeCertVoucher: {
    input: { productId: number };
    output: {
      ok: boolean;
      order: OrderRecord;
      remainingVouchers: number;
    };
  };
  getReferralStats: {
    input: Record<string, never>;
    output: ReferralStats;
  };
  getUserOrders: {
    input: { limit?: number };
    output: { orders: OrderRecord[] };
  };
  createSigningJob: {
    input: {
      filename?: string;
      sourceIpaUrl?: string;
      fileSizeBytes?: number;
      certSource: CertSource;
      vaultCertId?: number;
      customAppName?: string;
      customBundleId?: string;
      tweakFilenames?: string[];
      hasCustomIcon?: boolean;
    };
    output: {
      job: SigningJob;
      uploadUrls: {
        ipaUploadUrl?: string;
        p12UploadUrl?: string;
        mobileprovisionUploadUrl?: string;
        iconUploadUrl?: string;
      };
    };
  };
  getSigningJobs: {
    input: { limit?: number };
    output: { jobs: SigningJob[] };
  };
  triggerSigningJob: {
    input: { jobUuid: string; p12Password?: string };
    output: { job: SigningJob; async?: boolean };
  };
  getRepos: {
    input: Record<string, never>;
    output: {
      a7shopRepoUrl: string;
      a7passShortcutUrl?: string | null;
      repos: CuratedRepo[];
      bootstrapApps: BootstrapApp[];
    };
  };
  fetchRepoApps: {
    input: { repoUrl: string };
    output: {
      repoName: string;
      repoSubtitle: string | null;
      apps: RepoApp[];
    };
  };
  getUdidProfileUrl: {
    input: Record<string, never>;
    output: { profileUrl: string; nonce: string; expiresInSec: number };
  };
  completeUdidVerification: {
    input: { nonce?: string };
    output: { synced: boolean; user: UserProfile };
  };
  getUserCertificates: {
    input: Record<string, never>;
    output: { certificates: VaultCertificate[] };
  };
  saveUserCertificate: {
    input: {
      label: string;
      p12Password: string;
      commonName?: string;
      teamId?: string;
      isDefault?: boolean;
    };
    output: {
      certificate: VaultCertificate;
      uploadUrls: {
        p12UploadUrl: string;
        mobileprovisionUploadUrl: string;
      };
    };
  };
  deleteUserCertificate: {
    input: { certId: number };
    output: { deleted: boolean; certId: number };
  };
  checkCertificateOcsp: {
    input: {
      vaultCertId?: number;
      p12Base64?: string;
      p12Password?: string;
      mobileprovisionBase64?: string;
    };
    output: OcspCheckResult;
  };
  adminGetDashboard: {
    input: Record<string, never>;
    output: {
      stats: AdminStats;
      recentJobs: SigningJob[];
      products?: Product[];
    };
  };
  adminCreateProduct: {
    input: {
      title: string;
      subtitle?: string;
      description: string;
      category: ProductCategory;
      badge?: string;
      iconUrl?: string | null;
      priceStars: number;
      priceUsdCents: number;
      fulfillmentType: 'local_stock' | 'supplier_api' | 'ios_cert_queue' | 'digital_asset';
      metadata?: ProductMetadata;
      initialKeys?: string[];
    };
    output: { product: Product };
  };
  adminManageProduct: {
    input: {
      productId: number;
      isActive?: boolean;
      priceStars?: number;
      title?: string;
      subtitle?: string;
      description?: string;
      iconUrl?: string | null;
      metadata?: ProductMetadata;
    };
    output: { ok: boolean; product: Product | null };
  };
  adminListBotFiles: {
    input: Record<string, never>;
    output: { files: BotVaultFile[] };
  };
  claimFreeProduct: {
    input: { productId: number; promoCode?: string; quantity?: number };
    output: { ok: boolean; order: OrderRecord };
  };
  resendOrderAsset: {
    input: { orderId: number };
    output: { ok: boolean; orderId: number };
  };
  adminManageProductAsset: {
    input: {
      kind: 'ipa' | 'file' | 'document';
      filename: string;
      fileSizeBytes: number;
    };
    output: {
      assetUuid: string;
      r2Key: string;
      safeFilename: string;
      uploadUrl: string;
      maxBytes: number;
    };
  };
  getOrderInstallUrl: {
    input: {
      orderId: number;
      action?: 'install' | 'download';
    };
    output: {
      url: string;
      fileName: string;
      deliveryMode: string;
    };
  };
  adminBulkImportKeys: {
    input: {
      productId: number;
      rawKeys: string[];
      supplierSource: 'manual' | 'g2g' | 'eneba' | 'api';
    };
    output: {
      batchId: string;
      inserted: number;
      duplicates: number;
      invalid: number;
    };
  };
  adminAssignCertificate: {
    input: {
      targetTelegramId: number;
      label: string;
      p12Password: string;
      tier?: 'basic' | 'vip';
      warrantyDays?: number;
    };
    output: {
      certificate: VaultCertificate;
      uploadUrls: {
        p12UploadUrl: string;
        mobileprovisionUploadUrl: string;
      };
    };
  };
  adminDeleteProduct: {
    input: { productId: number };
    output: { ok: boolean; productId: number; action: 'deleted' | 'archived' };
  };
  adminManageCertSuppliers: {
    input: {
      action: 'list' | 'create' | 'toggle' | 'delete' | 'test';
      supplierId?: number;
      name?: string;
      adapterType?: 'generic_rest' | 'apple_asc_p8';
      baseUrl?: string;
      apiKey?: string;
      priority?: number;
      tierMappingJson?: Record<string, unknown>;
    };
    output: {
      suppliers?: CertSupplier[];
      supplier?: CertSupplier;
      ok?: boolean;
      error?: string;
      deleted?: boolean;
    };
  };
  adminCertOrders: {
    input: {
      action: 'list' | 'retry';
      certOrderId?: number;
    };
    output: {
      certOrders?: CertOrderRecord[];
      certOrder?: CertOrderRecord;
      status?: string;
    };
  };
  adminManageRepoApps: {
    input: {
      action: 'list' | 'create' | 'publish' | 'update' | 'toggle' | 'delete';
      appId?: number;
      name?: string;
      bundleId?: string;
      developerName?: string;
      version?: string;
      subtitle?: string;
      localizedDescription?: string;
      sizeBytes?: number;
      minIos?: string;
      category?: RepoAppCategory;
      hasIcon?: boolean;
    };
    output: {
      apps?: RepoAppAdminRecord[];
      app?: RepoAppAdminRecord;
      repoUrl?: string | null;
      uploadUrls?: {
        ipaUploadUrl: string;
        iconUploadUrl?: string;
      };
      ok?: boolean;
      activeAppsCount?: number;
      deleted?: boolean;
    };
  };
  adminManagePromos: {
    input: {
      action: 'list' | 'create' | 'toggle' | 'delete' | 'setThreshold';
      id?: number;
      code?: string;
      discountType?: 'percent' | 'fixed_stars';
      discountValue?: number;
      maxUses?: number | null;
      minStars?: number;
      applicableCategory?: ProductCategory | '';
      expiresInDays?: number | null;
      threshold?: number;
    };
    output: {
      promos: PromoCodeRecord[];
      referralThreshold: number;
      topReferrers: TopReferrer[];
      referralSummary: ReferralSummary;
    };
  };
  getPatcherCatalog: {
    input: Record<string, never>;
    output: {
      platforms: PatcherPlatform[];
      isAdmin?: boolean;
    };
  };
  adminManagePatcher: {
    input: {
      action:
        | 'list'
        | 'presignBaseIpa'
        | 'savePlatform'
        | 'presignTweak'
        | 'createTweak'
        | 'toggleTweak'
        | 'deleteTweak';
      platformSlug?: string;
      filename?: string;
      fileSizeBytes?: number;
      baseIpaR2Key?: string | null;
      baseIpaUrl?: string | null;
      baseVersion?: string | null;
      baseSizeBytes?: number;
      iconUrl?: string | null;
      isActive?: boolean;
      highBanRisk?: boolean;
      riskNote?: string | null;
      tweakId?: number;
      name?: string;
      description?: string;
      category?: PatcherTweakCategory;
      tweakR2Key?: string;
      tweakFilename?: string;
      tweakSizeBytes?: number;
      version?: string;
      defaultEnabled?: boolean;
    };
    output: {
      platforms?: PatcherPlatform[];
      tweak?: PatcherTweak;
      uploadUrl?: string;
      r2Key?: string;
      safeFilename?: string;
      maxBytes?: number;
    };
  };
  buildPatchedApp: {
    input: {
      action?: 'presignIcon' | 'build';
      fileSizeBytes?: number;
      platformSlug?: string;
      tweakIds?: number[];
      customAppName?: string;
      customIconR2Key?: string | null;
      cloneMode?: boolean;
      installMode?: 'livecontainer' | 'free' | 'cloud';
      vaultCertId?: number;
    };
    output: {
      // presignIcon response
      r2Key?: string;
      uploadUrl?: string;
      iconUrl?: string;
      // livecontainer / free build response
      mode?: 'livecontainer' | 'free' | 'cloud';
      platformSlug?: string;
      bundleId?: string;
      bundleAliases?: string[];
      displayName?: string;
      ipaUrl?: string;
      tweakUrls?: Array<{ url: string; filename: string }>;
      liveContainerIpaUrl?: string;
      customName?: string;
      customIconUrl?: string;
      cloneMode?: boolean;
      appliedTweaks?: string[];
      // cloud build response
      async?: boolean;
      job?: SigningJob;
    };
  };
}

export type EndpointName = keyof EndpointContracts;

export function isServerlessBridgeAvailable(): boolean {
  const wa = getTelegramWebApp();
  return Boolean(wa?.Serverless && typeof wa.Serverless.call === 'function');
}

async function waitForServerlessBridge(timeoutMs = 600): Promise<boolean> {
  if (isServerlessBridgeAvailable()) return true;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 40));
    if (isServerlessBridgeAvailable()) return true;
  }
  return false;
}

export async function callServerless<K extends EndpointName>(
  name: K,
  input: EndpointContracts[K]['input']
): Promise<EndpointContracts[K]['output']> {
  const ready = await waitForServerlessBridge();
  const wa = getTelegramWebApp();

  if (ready && wa?.Serverless) {
    return new Promise((resolve, reject) => {
      try {
        wa.Serverless!.call<EndpointContracts[K]['output']>(
          name,
          input as Record<string, unknown>,
          (err, result) => {
            if (err) {
              reject(new ServerlessEndpointError(err));
              return;
            }
            resolve(result);
          }
        );
      } catch (syncErr) {
        reject(
          new ServerlessEndpointError({
            message:
              syncErr instanceof Error
                ? syncErr.message
                : 'Please open A7SHOP inside Telegram.',
            type: 'PLATFORM_UNAVAILABLE',
            parameters: { code: 'BRIDGE_CALL_THREW' },
          })
        );
      }
    });
  }

  if (import.meta.env.DEV) {
    return runLocalDevPreviewFallback(name, input);
  }

  throw new ServerlessEndpointError({
    message: 'Please open A7SHOP inside Telegram.',
    type: 'PLATFORM_UNAVAILABLE',
    parameters: { code: 'NOT_IN_TELEGRAM' },
  });
}

// ============================================================================
// LOCAL VITE DEV PREVIEW FALLBACK (never used in production builds)
// ============================================================================

let devProducts: Product[] = [
  {
    id: 1,
    slug: 'ios-dev-cert-vip',
    title: 'iOS Dev Cert — VIP',
    subtitle: 'Instant UDID • 365-Day Revoke Shield',
    description:
      'Apple Developer signing certificate bound to your iPhone UDID with automatic revoke replacement and unlimited cloud OTA signing.',
    category: 'ios_cert',
    badge: 'VIP',
    iconUrl: null,
    priceStars: 750,
    priceUsdCents: 1499,
    fulfillmentType: 'ios_cert_queue',
    metadata: {
      warrantyDays: 365,
      revokeProtection: true,
      region: 'Global',
      features: [
        '365-day free revoke replacement',
        'Push Notifications & App Groups entitlements',
        'Unlimited A7SHOP Cloud OTA Signing',
      ],
    },
    availableStock: 999,
    inStock: true,
    isActive: true,
  },
  {
    id: 2,
    slug: 'windows-11-pro-retail',
    title: 'Windows 11 Pro OEM',
    subtitle: 'Lifetime Retail Activation Key',
    description: 'Genuine 1-PC lifetime activation key delivered instantly via Telegram Bot.',
    category: 'software',
    badge: 'INSTANT',
    iconUrl: null,
    priceStars: 290,
    priceUsdCents: 599,
    fulfillmentType: 'local_stock',
    metadata: {
      region: 'Global',
      features: ['Lifetime activation', 'Instant vault delivery'],
    },
    availableStock: 24,
    inStock: true,
    isActive: true,
  },
];

let devOrders: OrderRecord[] = [];
let devSigningJobs: SigningJob[] = [];
let devVaultCerts: VaultCertificate[] = [
  {
    id: 1,
    certUuid: 'c7f1b920-61aa-45e0-9f88-112233445566',
    label: 'A7 Labs Developer Team',
    commonName: 'Apple Distribution: A7 Labs LLC',
    teamId: 'A7X9K2M4P8',
    sha1Fingerprint: '9F3A2B1C4D5E6F708192A3B4C5D6E7F8091A2B3C',
    entitlements: ['Push Notifications', 'App Groups', 'Increased Memory'],
    provisionedUdidCount: 42,
    udidMatched: true,
    ocspStatus: 'valid',
    expiresAt: new Date(Date.now() + 312 * 86400 * 1000).toISOString(),
    lastCheckedAt: new Date().toISOString(),
    isDefault: true,
    createdAt: new Date().toISOString(),
  },
];

const devUser: UserProfile = {
  telegramId: 8299630774,
  username: 'a7_admin',
  firstName: 'Admin',
  lastName: null,
  role: 'admin',
  isAdmin: true,
  udid: '00008140-001A2C4E1234801E',
  deviceModel: 'iPhone 16 Pro',
  iosVersion: 'iOS 18.2',
  activeCertTier: 'vip',
  certStatus: 'active',
  certExpiresAt: new Date(Date.now() + 340 * 86400 * 1000).toISOString(),
  totalSpentStars: 0,
  referredBy: null,
  referralPoints: 4,
  freeCertVouchers: 1,
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runLocalDevPreviewFallback<K extends EndpointName>(
  name: K,
  input: EndpointContracts[K]['input']
): Promise<EndpointContracts[K]['output']> {
  await wait(160);

  switch (name) {
    case 'getBootstrap':
      return {
        user: devUser,
        catalog: devProducts,
        maintenanceMode: false,
        paypalEnabled: false,
        referralThreshold: 10,
      } as EndpointContracts[K]['output'];
    case 'getCatalog':
      return { products: devProducts } as EndpointContracts[K]['output'];
    case 'getUserOrders':
      return { orders: devOrders } as EndpointContracts[K]['output'];
    case 'getSigningJobs':
      return { jobs: devSigningJobs } as EndpointContracts[K]['output'];
    case 'triggerSigningJob': {
      const { jobUuid } = input as EndpointContracts['triggerSigningJob']['input'];
      const found = devSigningJobs.find((j) => j.jobUuid === jobUuid) ?? devSigningJobs[0];
      return { job: found } as EndpointContracts[K]['output'];
    }
    case 'getRepos':
      return {
        a7shopRepoUrl: 'https://a7shop-edge-worker.a7flowdzd.workers.dev/repo/a7shop.json',
        repos: [
          {
            name: 'Feather Official Repo',
            url: 'https://raw.githubusercontent.com/khcrysalis/Feather/main/app-repo.json',
            description: 'On-device iOS IPA signer & repo manager',
          },
          {
            name: 'LiveContainer Repo',
            url: 'https://raw.githubusercontent.com/khanhduytran0/LiveContainer/main/apps.json',
            description: 'Run unlimited apps inside one signed slot',
          },
        ],
        bootstrapApps: [
          {
            id: 'feather',
            name: 'Feather Signer',
            subtitle: 'On-device IPA signer & repo browser',
            bundleId: 'kh.crysalis.feather',
            downloadUrl: 'https://github.com/khcrysalis/Feather/releases/latest/download/Feather.ipa',
          },
          {
            id: 'livecontainer',
            name: 'LiveContainer',
            subtitle: 'Run multiple apps inside 1 signed slot',
            bundleId: 'com.kdt.livecontainer',
            downloadUrl: 'https://github.com/khanhduytran0/LiveContainer/releases/latest/download/LiveContainer.ipa',
          },
        ],
      } as EndpointContracts[K]['output'];
    case 'fetchRepoApps':
      return {
        repoName: 'Feather Official Repo',
        repoSubtitle: 'On-device signing utility',
        apps: [
          {
            name: 'Feather',
            bundleId: 'kh.crysalis.feather',
            developerName: 'khcrysalis',
            version: '1.4.0',
            sizeBytes: 18_500_000,
            iconUrl: null,
            description: 'Free on-device iOS application manager & signer.',
            downloadUrl: 'https://github.com/khcrysalis/Feather/releases/latest/download/Feather.ipa',
          },
        ],
      } as EndpointContracts[K]['output'];
    case 'getUserCertificates':
      return { certificates: devVaultCerts } as EndpointContracts[K]['output'];
    case 'getUdidProfileUrl':
      return {
        profileUrl: 'https://edge.a7shop.dev/udid/profile?nonce=devpreview',
        nonce: 'devpreview',
        expiresInSec: 600,
      } as EndpointContracts[K]['output'];
    case 'completeUdidVerification':
      return { synced: true, user: devUser } as EndpointContracts[K]['output'];
    case 'saveUserCertificate': {
      const p = input as EndpointContracts['saveUserCertificate']['input'];
      const created: VaultCertificate = {
        id: devVaultCerts.length + 1,
        certUuid: crypto.randomUUID(),
        label: p.label,
        commonName: p.commonName || p.label,
        teamId: p.teamId || 'PENDING',
        sha1Fingerprint: null,
        entitlements: ['Push Notifications', 'App Groups'],
        provisionedUdidCount: 1,
        udidMatched: true,
        ocspStatus: 'valid',
        expiresAt: new Date(Date.now() + 365 * 86400 * 1000).toISOString(),
        lastCheckedAt: new Date().toISOString(),
        isDefault: true,
        createdAt: new Date().toISOString(),
      };
      devVaultCerts = [created, ...devVaultCerts];
      return {
        certificate: created,
        uploadUrls: {
          p12UploadUrl: 'https://r2-presigned.a7shop.dev/vault/cert.p12',
          mobileprovisionUploadUrl: 'https://r2-presigned.a7shop.dev/vault/profile.mobileprovision',
        },
      } as EndpointContracts[K]['output'];
    }
    case 'deleteUserCertificate': {
      const { certId } = input as EndpointContracts['deleteUserCertificate']['input'];
      devVaultCerts = devVaultCerts.filter((c) => c.id !== certId);
      return { deleted: true, certId } as EndpointContracts[K]['output'];
    }
    case 'checkCertificateOcsp':
      return {
        status: 'valid',
        revocationTime: null,
        revocationReason: null,
        commonName: 'Apple Distribution: A7 Labs LLC',
        teamName: 'A7 Labs LLC',
        teamId: 'A7X9K2M4P8',
        sha1Fingerprint: '9F3A2B1C4D5E6F708192A3B4C5D6E7F8091A2B3C',
        passwordValid: true,
        certMatchesProfile: true,
        udidMatched: true,
        provisionsAllDevices: false,
        provisionedUdidCount: 42,
        entitlements: ['Push Notifications', 'App Groups', 'Increased Memory'],
        daysRemaining: 312,
        expiresAt: new Date(Date.now() + 312 * 86400 * 1000).toISOString(),
        checkedAt: new Date().toISOString(),
      } as EndpointContracts[K]['output'];
    case 'createSigningJob': {
      const p = input as EndpointContracts['createSigningJob']['input'];
      const jobUuid = crypto.randomUUID();
      const job: SigningJob = {
        id: devSigningJobs.length + 1,
        jobUuid,
        certSource: p.certSource,
        status: 'ready',
        originalFilename: p.filename || 'RemoteApp.ipa',
        sourceIpaUrl: p.sourceIpaUrl || null,
        fileSizeBytes: p.fileSizeBytes || 0,
        customAppName: p.customAppName || null,
        customBundleId: p.customBundleId || null,
        otaInstallUrl: `https://edge.a7shop.dev/ota/${jobUuid}`,
        errorMessage: null,
        expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        createdAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      };
      devSigningJobs = [job, ...devSigningJobs];
      return {
        job,
        uploadUrls: p.sourceIpaUrl
          ? {}
          : { ipaUploadUrl: `https://r2-presigned.a7shop.dev/${jobUuid}.ipa` },
      } as EndpointContracts[K]['output'];
    }
    case 'createStarsInvoice': {
      const { productId, quantity = 1 } = input as EndpointContracts['createStarsInvoice']['input'];
      const product = devProducts.find((x) => x.id === productId)!;
      const orderCode = `A7-DEV-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
      return {
        orderId: devOrders.length + 1,
        orderCode,
        invoiceUrl: `https://t.me/$mock_${orderCode}`,
        amountStars: product.priceStars * quantity,
      } as EndpointContracts[K]['output'];
    }
    case 'adminGetDashboard':
      return {
        stats: {
          totalUsers: 1,
          totalOrders: devOrders.length,
          totalRevenueStars: 0,
          activeSigningJobs: devSigningJobs.length,
          lowStockProducts: 0,
          maintenanceMode: false,
        },
        recentJobs: devSigningJobs,
      } as EndpointContracts[K]['output'];
    case 'adminCreateProduct': {
      const p = input as EndpointContracts['adminCreateProduct']['input'];
      const created: Product = {
        id: devProducts.length + 1,
        slug: `prod-${Date.now()}`,
        title: p.title,
        subtitle: p.subtitle || null,
        description: p.description,
        category: p.category,
        badge: p.badge || 'NEW',
        iconUrl: null,
        priceStars: p.priceStars,
        priceUsdCents: p.priceUsdCents,
        fulfillmentType: p.fulfillmentType,
        metadata: null,
        availableStock: p.fulfillmentType === 'local_stock' ? 0 : 999,
        inStock: p.fulfillmentType !== 'local_stock',
        isActive: true,
      };
      devProducts = [created, ...devProducts];
      return { product: created } as EndpointContracts[K]['output'];
    }
    case 'adminBulkImportKeys': {
      const p = input as EndpointContracts['adminBulkImportKeys']['input'];
      return {
        batchId: `batch_${Date.now()}`,
        inserted: p.rawKeys.length,
        duplicates: 0,
        invalid: 0,
      } as EndpointContracts[K]['output'];
    }
    case 'adminAssignCertificate': {
      const p = input as EndpointContracts['adminAssignCertificate']['input'];
      const created: VaultCertificate = {
        id: devVaultCerts.length + 1,
        certUuid: crypto.randomUUID(),
        label: p.label,
        commonName: p.label,
        teamId: p.tier === 'basic' ? 'A7-BASIC' : 'A7-VIP',
        sha1Fingerprint: null,
        entitlements: ['Push Notifications', 'App Groups'],
        provisionedUdidCount: 1,
        udidMatched: true,
        ocspStatus: 'valid',
        expiresAt: new Date(Date.now() + 365 * 86400 * 1000).toISOString(),
        lastCheckedAt: new Date().toISOString(),
        isDefault: true,
        createdAt: new Date().toISOString(),
      };
      devVaultCerts = [created, ...devVaultCerts];
      return {
        certificate: created,
        uploadUrls: {
          p12UploadUrl: 'https://r2-presigned.a7shop.dev/vault/cert.p12',
          mobileprovisionUploadUrl: 'https://r2-presigned.a7shop.dev/vault/profile.mobileprovision',
        },
      } as EndpointContracts[K]['output'];
    }
    case 'adminDeleteProduct': {
      const { productId } = input as EndpointContracts['adminDeleteProduct']['input'];
      devProducts = devProducts.filter((x) => x.id !== productId);
      return { ok: true, productId, action: 'deleted' } as EndpointContracts[K]['output'];
    }
    case 'adminManageCertSuppliers':
      return { suppliers: [] } as EndpointContracts[K]['output'];
    case 'adminCertOrders':
      return { certOrders: [] } as EndpointContracts[K]['output'];
    case 'adminManageRepoApps':
      return {
        apps: [],
        ok: true,
        repoUrl: 'https://a7shop-edge-worker.a7flowdzd.workers.dev/repo/a7shop.json',
      } as EndpointContracts[K]['output'];
    case 'validatePromoCode': {
      const p = input as EndpointContracts['validatePromoCode']['input'];
      const prod = devProducts.find((x) => x.id === p.productId) ?? devProducts[0];
      const sub = prod.priceStars * (p.quantity ?? 1);
      const disc = Math.floor(sub * 0.2);
      return {
        valid: true,
        code: p.code.trim().toUpperCase(),
        discountType: 'percent',
        discountValue: 20,
        subtotalStars: sub,
        discountStars: disc,
        finalStars: Math.max(1, sub - disc),
      } as EndpointContracts[K]['output'];
    }
    case 'redeemFreeCertVoucher': {
      const p = input as EndpointContracts['redeemFreeCertVoucher']['input'];
      const prod = devProducts.find((x) => x.id === p.productId) ?? devProducts[0];
      const order: OrderRecord = {
        id: devOrders.length + 1,
        orderCode: `A7-VOUCHER-${Date.now().toString(36).toUpperCase()}`,
        productId: prod.id,
        productTitle: prod.title,
        quantity: 1,
        paymentProvider: 'telegram_stars',
        currency: 'XTR',
        amount: prod.priceStars,
        promoCode: 'FREE_CERT_VOUCHER',
        discountStars: prod.priceStars,
        status: 'delivered',
        deliveredPayload: {
          keys: [`VOUCHER-REDEEMED (${devUser.udid})`],
          instructions: 'Free Certificate Voucher redeemed.',
        },
        createdAt: new Date().toISOString(),
        deliveredAt: new Date().toISOString(),
      };
      devOrders = [order, ...devOrders];
      devUser.freeCertVouchers = Math.max(0, devUser.freeCertVouchers - 1);
      return {
        ok: true,
        order,
        remainingVouchers: devUser.freeCertVouchers,
      } as EndpointContracts[K]['output'];
    }
    case 'getReferralStats':
      return {
        botUsername: 'A7Pass_bot',
        referralLink: `https://t.me/A7Pass_bot?start=ref_${devUser.telegramId}`,
        miniAppReferralLink: `https://t.me/A7Pass_bot/app?startapp=ref_${devUser.telegramId}`,
        referralPoints: devUser.referralPoints,
        threshold: 10,
        freeCertVouchers: devUser.freeCertVouchers,
        qualifiedCount: 4,
        pendingCount: 2,
        rejectedCount: 0,
      } as EndpointContracts[K]['output'];
    case 'adminManagePromos':
      return {
        promos: [],
        referralThreshold: 10,
        topReferrers: [],
        referralSummary: { totalQualified: 0, totalPending: 0, totalRejected: 0 },
      } as EndpointContracts[K]['output'];
    default:
      throw new ServerlessEndpointError({ message: `Unknown endpoint ${String(name)}` });
  }
}
