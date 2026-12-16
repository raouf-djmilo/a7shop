export type AppTab = 'store' | 'signer' | 'orders' | 'admin';

export type ProductCategory =
  | 'ios_cert'
  | 'gaming'
  | 'software'
  | 'subscription'
  | 'gift_card';

export type FulfillmentType =
  | 'local_stock'
  | 'supplier_api'
  | 'ios_cert_queue';

export type CertSource = 'byoc' | 'vault' | 'managed_basic' | 'managed_vip';

export type SigningJobStatus =
  | 'uploading'
  | 'queued'
  | 'signing'
  | 'ready'
  | 'failed'
  | 'expired';

export type OrderStatus =
  | 'pending'
  | 'paid'
  | 'delivered'
  | 'failed'
  | 'refunded';

export interface UserProfile {
  telegramId: number;
  username: string | null;
  firstName: string;
  lastName: string | null;
  role: 'customer' | 'admin';
  isAdmin: boolean;
  udid: string | null;
  deviceModel: string | null;
  iosVersion: string | null;
  activeCertTier: 'basic' | 'vip' | null;
  certStatus: 'none' | 'pending_72h' | 'active' | 'revoked' | 'expired';
  certExpiresAt: string | null;
  totalSpentStars: number;
  referredBy: number | null;
  referralPoints: number;
  freeCertVouchers: number;
}

export interface ProductMetadata {
  warrantyDays?: number;
  revokeProtection?: boolean;
  region?: string;
  deliveryNote?: string;
  features?: string[];
}

export interface Product {
  id: number;
  slug: string;
  title: string;
  subtitle: string | null;
  description: string;
  category: ProductCategory;
  badge: string | null;
  iconUrl: string | null;
  priceStars: number;
  priceUsdCents: number;
  fulfillmentType: FulfillmentType;
  metadata: ProductMetadata | null;
  availableStock: number;
  inStock: boolean;
  isActive: boolean;
}

export interface DeliveredPayload {
  keys?: string[];
  instructions?: string;
  supplierOrderId?: string;
}

export interface OrderRecord {
  id: number;
  orderCode: string;
  productId: number;
  productTitle: string;
  quantity: number;
  paymentProvider: 'telegram_stars' | 'paypal';
  currency: 'XTR' | 'USD';
  amount: number;
  promoCode?: string | null;
  discountStars?: number;
  status: OrderStatus;
  deliveredPayload: DeliveredPayload | null;
  createdAt: string;
  deliveredAt: string | null;
}

export interface SigningJob {
  id: number;
  jobUuid: string;
  certSource: CertSource;
  status: SigningJobStatus;
  originalFilename: string;
  sourceIpaUrl: string | null;
  fileSizeBytes: number;
  customAppName: string | null;
  customBundleId: string | null;
  otaInstallUrl: string | null;
  errorMessage: string | null;
  expiresAt: string;
  createdAt: string;
  completedAt: string | null;
}

export interface VaultCertificate {
  id: number;
  certUuid: string;
  label: string;
  commonName: string;
  teamId: string;
  sha1Fingerprint: string | null;
  entitlements: string[];
  provisionedUdidCount: number;
  udidMatched: boolean;
  ocspStatus: 'valid' | 'revoked' | 'expired' | 'unknown';
  expiresAt: string | null;
  lastCheckedAt: string | null;
  isDefault: boolean;
  createdAt: string;
}

export interface OcspCheckResult {
  status: 'valid' | 'revoked' | 'expired' | 'unknown';
  revocationTime: string | null;
  revocationReason: string | null;
  commonName: string;
  teamName: string | null;
  teamId: string;
  sha1Fingerprint: string;
  passwordValid: boolean;
  certMatchesProfile: boolean | null;
  udidMatched: boolean | null;
  provisionsAllDevices: boolean;
  provisionedUdidCount: number;
  entitlements: string[];
  daysRemaining: number;
  expiresAt: string;
  checkedAt: string;
}

export interface ParsedIpaInfo {
  displayName: string | null;
  bundleId: string | null;
  version: string | null;
  minOsVersion: string | null;
  isEncryptedFairPlay: boolean;
}

export interface AdminStats {
  totalUsers: number;
  totalOrders: number;
  totalRevenueStars: number;
  activeSigningJobs: number;
  lowStockProducts: number;
  maintenanceMode: boolean;
}

export interface CuratedRepo {
  name: string;
  url: string;
  description: string;
}

export interface RepoApp {
  name: string;
  bundleId: string;
  developerName: string;
  version: string;
  sizeBytes: number;
  iconUrl: string | null;
  description: string;
  downloadUrl: string;
}

export interface BootstrapApp {
  id: string;
  name: string;
  subtitle: string;
  bundleId: string;
  downloadUrl: string;
}

export interface CertSupplier {
  id: number;
  name: string;
  adapterType: 'generic_rest' | 'apple_asc_p8';
  baseUrl: string;
  priority: number;
  tierMappingJson: Record<string, unknown> | null;
  isActive: boolean;
  lastBalance: string | null;
  lastError: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CertOrderRecord {
  id: number;
  orderCode: string;
  telegramId: number;
  udid: string;
  deviceModel: string | null;
  supplierId: number | null;
  supplierOrderId: string | null;
  tier: 'basic' | 'vip';
  status:
    | 'submitting'
    | 'processing_72h'
    | 'verifying'
    | 'issued'
    | 'failed'
    | 'revoked_warranty';
  attempts: number;
  lastError: string | null;
  warrantyExpiresAt: string | null;
  lastCheckedAt: string | null;
  createdAt: string | null;
}

export type RepoAppCategory =
  | 'music'
  | 'social'
  | 'utility'
  | 'gaming'
  | 'tweaked'
  | 'other';

export interface RepoAppAdminRecord {
  id: number;
  appUuid: string;
  bundleId: string;
  name: string;
  developerName: string;
  version: string;
  subtitle: string | null;
  localizedDescription: string;
  iconUrl: string | null;
  downloadUrl: string;
  sizeBytes: number;
  minIos: string | null;
  category: RepoAppCategory;
  isActive: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface PromoValidationResult {
  valid: boolean;
  code: string;
  discountType: 'percent' | 'fixed_stars';
  discountValue: number;
  subtotalStars: number;
  discountStars: number;
  finalStars: number;
}

export interface ReferralStats {
  botUsername: string;
  referralLink: string;
  miniAppReferralLink: string;
  referralPoints: number;
  threshold: number;
  freeCertVouchers: number;
  qualifiedCount: number;
  pendingCount: number;
  rejectedCount: number;
}

export interface PromoCodeRecord {
  id: number;
  code: string;
  discountType: 'percent' | 'fixed_stars';
  discountValue: number;
  maxUses: number | null;
  usesCount: number;
  minStars: number;
  applicableCategory: ProductCategory | null;
  expiresAt: string | null;
  isActive: boolean;
  createdAt: string | null;
}

export interface TopReferrer {
  telegramId: number;
  username: string | null;
  firstName: string;
  referralPoints: number;
  freeCertVouchers: number;
  qualifiedCount: number;
  pendingCount: number;
  rejectedCount: number;
}

export interface ReferralSummary {
  totalQualified: number;
  totalPending: number;
  totalRejected: number;
}
