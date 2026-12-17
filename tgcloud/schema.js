/**
 * A7SHOP — Telegram Serverless SQLite Schema (`tgcloud/schema.js`)
 *
 * Platform constraints enforced here:
 * - Tables are named exports discovered by `npx tgcloud migrate`.
 * - SQLite runs with PRAGMA foreign_keys OFF; `.references()` / `foreignKey()`
 *   are forbidden by the platform and throw on declaration. Referential integrity
 *   is enforced in `tgcloud/lib/db-helpers.js`.
 * - Never drop columns/tables by deleting them — mark with `.deprecated('reason')`.
 */

import {
  table,
  integer,
  text,
  boolean,
  json,
  index,
  uniqueIndex,
  check,
  sql,
} from 'sdk/db';

// ---------------------------------------------------------------------------
// 1. USERS — Telegram accounts, iOS UDID profiles, active developer cert tiers
// ---------------------------------------------------------------------------
export const users = table(
  'users',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    telegramId: integer('telegram_id').notNull().unique(),
    username: text('username'),
    firstName: text('first_name').notNull(),
    lastName: text('last_name'),
    languageCode: text('language_code').notNull().default('en'),
    role: text('role').notNull().default('customer'), // 'customer' | 'admin'

    // iOS Developer Signing & UDID profile fields
    udid: text('udid'),
    deviceModel: text('device_model'),
    iosVersion: text('ios_version'),
    activeCertTier: text('active_cert_tier'), // null | 'basic' | 'vip'
    certStatus: text('cert_status').notNull().default('none'), // 'none' | 'pending_72h' | 'active' | 'revoked' | 'expired'
    certExpiresAt: integer('cert_expires_at', { mode: 'timestamp' }),

    // Marketplace telemetry, referrals & moderation
    totalSpentStars: integer('total_spent_stars').notNull().default(0),
    referredBy: integer('referred_by'), // logical link -> users.telegram_id
    referralPoints: integer('referral_points').notNull().default(0),
    freeCertVouchers: integer('free_cert_vouchers').notNull().default(0),
    isBanned: boolean('is_banned').notNull().default(false),

    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    udidIdx: index('idx_users_udid').on(t.udid),
    roleIdx: index('idx_users_role').on(t.role),
    certStatusIdx: index('idx_users_cert_status').on(t.certStatus),
    roleCheck: check('chk_users_role', sql`${t.role} IN ('customer', 'admin')`),
    certStatusCheck: check(
      'chk_users_cert_status',
      sql`${t.certStatus} IN ('none', 'pending_72h', 'active', 'revoked', 'expired')`
    ),
  })
);

// ---------------------------------------------------------------------------
// 2. PRODUCTS — Digital Marketplace catalog & iOS Certificate tiers
// ---------------------------------------------------------------------------
export const products = table(
  'products',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    subtitle: text('subtitle'),
    description: text('description').notNull(),
    category: text('category').notNull(), // 'ios_cert' | 'gaming' | 'software' | 'subscription' | 'gift_card'
    badge: text('badge'), // e.g. 'INSTANT' | 'VIP' | 'HOT' | 'NEW'
    iconUrl: text('icon_url'),

    // Dual-payment pricing: Telegram Stars (XTR) + USD cents (PayPal-ready)
    priceStars: integer('price_stars').notNull(),
    priceUsdCents: integer('price_usd_cents').notNull().default(0),

    // Wholesale & SupplierAdapter routing
    fulfillmentType: text('fulfillment_type').notNull().default('local_stock'), // 'local_stock' | 'supplier_api' | 'ios_cert_queue'
    supplierCode: text('supplier_code'), // e.g. 'manual' | 'g2g' | 'eneba'
    supplierSku: text('supplier_sku'),

    // Structured product specs (e.g. { warrantyDays, revokeProtection, region, deliveryNote })
    metadata: json('metadata'),

    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),

    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    categoryActiveIdx: index('idx_products_category_active').on(
      t.category,
      t.isActive,
      t.sortOrder
    ),
    activeSortIdx: index('idx_products_active_sort').on(t.isActive, t.sortOrder),
    priceStarsCheck: check('chk_products_price_stars', sql`${t.priceStars} >= 0`),
    priceUsdCheck: check('chk_products_price_usd', sql`${t.priceUsdCents} >= 0`),
    categoryCheck: check(
      'chk_products_category',
      sql`${t.category} IN ('ios_cert', 'gaming', 'software', 'subscription', 'gift_card')`
    ),
    fulfillmentCheck: check(
      'chk_products_fulfillment',
      sql`${t.fulfillmentType} IN ('local_stock', 'supplier_api', 'ios_cert_queue', 'digital_asset')`
    ),
  })
);

// ---------------------------------------------------------------------------
// 3. INVENTORY — Digital keys, licenses, and wholesale stock pool
// ---------------------------------------------------------------------------
export const inventory = table(
  'inventory',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    productId: integer('product_id').notNull(), // logical link -> products.id
    keyValue: text('key_value').notNull(),
    keyHash: text('key_hash').notNull().unique(), // SHA-256 hex digest prevents duplicate imports
    supplierSource: text('supplier_source').notNull().default('manual'), // 'manual' | 'g2g' | 'eneba' | 'api'
    batchId: text('batch_id'),
    costUsdCents: integer('cost_usd_cents'),

    status: text('status').notNull().default('available'), // 'available' | 'reserved' | 'sold' | 'revoked'
    orderId: integer('order_id'), // logical link -> orders.id
    claimedByTelegramId: integer('claimed_by_telegram_id'),
    claimedAt: integer('claimed_at', { mode: 'timestamp' }),

    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    // Partial FIFO index for ultra-fast atomic key claiming under high concurrency
    availableFifoIdx: index('idx_inventory_available_fifo')
      .on(t.productId, t.id)
      .where(sql`status = 'available'`),
    orderIdx: index('idx_inventory_order_id').on(t.orderId),
    batchIdx: index('idx_inventory_batch_id').on(t.batchId),
    statusCheck: check(
      'chk_inventory_status',
      sql`${t.status} IN ('available', 'reserved', 'sold', 'revoked')`
    ),
  })
);

// ---------------------------------------------------------------------------
// 4. ORDERS — Checkout ledger, payment idempotency, archived delivered goods
// ---------------------------------------------------------------------------
export const orders = table(
  'orders',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderCode: text('order_code').notNull().unique(), // e.g. 'A7-261215-9F3A2B'
    telegramId: integer('telegram_id').notNull(), // logical link -> users.telegram_id
    productId: integer('product_id').notNull(), // logical link -> products.id
    productTitle: text('product_title').notNull(),
    quantity: integer('quantity').notNull().default(1),

    paymentProvider: text('payment_provider').notNull(), // 'telegram_stars' | 'paypal'
    currency: text('currency').notNull(), // 'XTR' | 'USD'
    amount: integer('amount').notNull(), // Final charged Stars count or USD cents
    promoCode: text('promo_code'),
    discountStars: integer('discount_stars').notNull().default(0),

    status: text('status').notNull().default('pending'), // 'pending' | 'paid' | 'delivered' | 'failed' | 'refunded'
    invoicePayload: text('invoice_payload').notNull().unique(),
    providerPaymentId: text('provider_payment_id').unique(), // telegram_payment_charge_id or PayPal capture ID

    inventoryId: integer('inventory_id'), // logical link -> inventory.id
    deliveredPayload: json('delivered_payload'), // { keys: [...], instructions, supplierOrderId }
    notes: text('notes'),

    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
    paidAt: integer('paid_at', { mode: 'timestamp' }),
    deliveredAt: integer('delivered_at', { mode: 'timestamp' }),
  },
  (t) => ({
    userCreatedIdx: index('idx_orders_telegram_created').on(
      t.telegramId,
      t.createdAt
    ),
    statusCreatedIdx: index('idx_orders_status_created').on(
      t.status,
      t.createdAt
    ),
    productIdx: index('idx_orders_product_id').on(t.productId),
    providerCheck: check(
      'chk_orders_provider',
      sql`${t.paymentProvider} IN ('telegram_stars', 'paypal', 'free_claim')`
    ),
    statusCheck: check(
      'chk_orders_status',
      sql`${t.status} IN ('pending', 'paid', 'delivered', 'failed', 'refunded')`
    ),
    amountCheck: check('chk_orders_amount', sql`${t.amount} >= 0`),
    qtyCheck: check('chk_orders_qty', sql`${t.quantity} >= 1`),
  })
);

// ---------------------------------------------------------------------------
// 5. SIGNING_JOBS — OTA iOS IPA Signing pipeline & 24h R2 artifact lifecycle
// ---------------------------------------------------------------------------
export const signingJobs = table(
  'signing_jobs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobUuid: text('job_uuid').notNull().unique(),
    telegramId: integer('telegram_id').notNull(), // logical link -> users.telegram_id
    certSource: text('cert_source').notNull().default('byoc'), // 'byoc' | 'managed_basic' | 'managed_vip'
    status: text('status').notNull().default('uploading'), // 'uploading' | 'queued' | 'signing' | 'ready' | 'failed' | 'expired'

    // Original IPA & user customization options
    originalFilename: text('original_filename').notNull(),
    sourceIpaUrl: text('source_ipa_url'), // Optional Zero-Upload direct HTTPS .ipa URL
    fileSizeBytes: integer('file_size_bytes').notNull().default(0),
    customAppName: text('custom_app_name'),
    customBundleId: text('custom_bundle_id'),
    customIconKey: text('custom_icon_key'), // R2 key
    tweakKeys: json('tweak_keys'), // string[] of R2 keys (.dylib / .deb)

    // Cloudflare R2 object keys & OTA output
    inputIpaKey: text('input_ipa_key').notNull(),
    certP12Key: text('cert_p12_key'), // purged right after signing
    mobileprovisionKey: text('mobileprovision_key'), // purged right after signing
    signedIpaKey: text('signed_ipa_key'),
    manifestKey: text('manifest_key'),
    otaInstallUrl: text('ota_install_url'),
    errorMessage: text('error_message'),

    // 24h expiration timestamp used by scheduled cleanup_r2 task
    expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
    completedAt: integer('completed_at', { mode: 'timestamp' }),
  },
  (t) => ({
    userCreatedIdx: index('idx_signing_jobs_telegram_created').on(
      t.telegramId,
      t.createdAt
    ),
    statusExpiresIdx: index('idx_signing_jobs_status_expires').on(
      t.status,
      t.expiresAt
    ),
    statusCheck: check(
      'chk_signing_jobs_status',
      sql`${t.status} IN ('uploading', 'queued', 'signing', 'ready', 'failed', 'expired')`
    ),
    certSourceCheck: check(
      'chk_signing_jobs_cert_source',
      sql`${t.certSource} IN ('byoc', 'vault', 'managed_basic', 'managed_vip')`
    ),
  })
);

// ---------------------------------------------------------------------------
// 6. USER_CERTIFICATES — Personal Encrypted BYOC Certificate Vault
// ---------------------------------------------------------------------------
export const userCertificates = table(
  'user_certificates',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    certUuid: text('cert_uuid').notNull().unique(),
    telegramId: integer('telegram_id').notNull(), // logical link -> users.telegram_id
    label: text('label').notNull(), // Team Name or user-friendly label
    commonName: text('common_name').notNull(),
    teamId: text('team_id').notNull(),
    sha1Fingerprint: text('sha1_fingerprint'),

    // Encrypted R2 object keys & AES-256-GCM encrypted password blob
    p12R2Key: text('p12_r2_key').notNull(),
    mobileprovisionR2Key: text('mobileprovision_r2_key').notNull(),
    encryptedP12Password: text('encrypted_p12_password').notNull(),

    // Deep inspection metadata
    entitlements: json('entitlements'), // string[]
    provisionedUdidCount: integer('provisioned_udid_count').notNull().default(0),
    udidMatched: boolean('udid_matched').notNull().default(false),
    ocspStatus: text('ocsp_status').notNull().default('unknown'), // 'valid' | 'revoked' | 'expired' | 'unknown'
    expiresAt: integer('expires_at', { mode: 'timestamp' }),
    lastCheckedAt: integer('last_checked_at', { mode: 'timestamp' }),
    isDefault: boolean('is_default').notNull().default(false),

    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    userDefaultIdx: index('idx_user_certs_telegram_default').on(
      t.telegramId,
      t.isDefault
    ),
    ocspStatusCheck: check(
      'chk_user_certs_ocsp',
      sql`${t.ocspStatus} IN ('valid', 'revoked', 'expired', 'unknown')`
    ),
  })
);

// ---------------------------------------------------------------------------
// 7. CERT_SUPPLIERS — Multi-Vendor Wholesale Certificate API Providers
// ---------------------------------------------------------------------------
export const certSuppliers = table(
  'cert_suppliers',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    adapterType: text('adapter_type').notNull().default('generic_rest'), // 'generic_rest' | 'apple_asc_p8'
    baseUrl: text('base_url').notNull(),
    encryptedApiKey: text('encrypted_api_key').notNull(), // AES-256-GCM encrypted
    priority: integer('priority').notNull().default(10), // lower = tried first
    tierMappingJson: json('tier_mapping_json'), // { submitPath, statusPath, balancePath, tiers: { basic, vip }, fields: {...} }
    isActive: boolean('is_active').notNull().default(true),
    lastBalance: text('last_balance'),
    lastError: text('last_error'),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    activePriorityIdx: index('idx_cert_suppliers_active_priority').on(
      t.isActive,
      t.priority
    ),
    adapterCheck: check(
      'chk_cert_suppliers_adapter',
      sql`${t.adapterType} IN ('generic_rest', 'apple_asc_p8')`
    ),
  })
);

// ---------------------------------------------------------------------------
// 8. CERT_ORDERS — Automated Certificate Provisioning & 72h Queue Ledger
// ---------------------------------------------------------------------------
export const certOrders = table(
  'cert_orders',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderId: integer('order_id'), // logical link -> orders.id
    orderCode: text('order_code').notNull().unique(),
    telegramId: integer('telegram_id').notNull(), // logical link -> users.telegram_id
    udid: text('udid').notNull(),
    deviceModel: text('device_model'),
    supplierId: integer('supplier_id'), // logical link -> cert_suppliers.id
    supplierOrderId: text('supplier_order_id'),
    tier: text('tier').notNull().default('vip'), // 'basic' | 'vip'
    status: text('status').notNull().default('submitting'), // 'submitting' | 'processing_72h' | 'verifying' | 'issued' | 'failed' | 'revoked_warranty'
    warrantyExpiresAt: integer('warranty_expires_at', { mode: 'timestamp' }),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    lastCheckedAt: integer('last_checked_at', { mode: 'timestamp' }),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    statusCheckedIdx: index('idx_cert_orders_status_checked').on(
      t.status,
      t.lastCheckedAt
    ),
    telegramCreatedIdx: index('idx_cert_orders_telegram_created').on(
      t.telegramId,
      t.createdAt
    ),
    statusCheck: check(
      'chk_cert_orders_status',
      sql`${t.status} IN ('submitting', 'processing_72h', 'verifying', 'issued', 'failed', 'revoked_warranty')`
    ),
    tierCheck: check(
      'chk_cert_orders_tier',
      sql`${t.tier} IN ('basic', 'vip')`
    ),
  })
);

// ---------------------------------------------------------------------------
// 9. REPO_APPS — Admin-Managed A7SHOP Official AltStore/SideStore/Feather Repo
// ---------------------------------------------------------------------------
export const repoApps = table(
  'repo_apps',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    appUuid: text('app_uuid').notNull().unique(),
    bundleId: text('bundle_id').notNull(),
    name: text('name').notNull(),
    developerName: text('developer_name').notNull().default('A7SHOP'),
    version: text('version').notNull().default('1.0.0'),
    subtitle: text('subtitle'),
    localizedDescription: text('localized_description').notNull(),
    iconR2Key: text('icon_r2_key'),
    ipaR2Key: text('ipa_r2_key').notNull(),
    sizeBytes: integer('size_bytes').notNull().default(0),
    minIos: text('min_ios'),
    category: text('category').notNull().default('utility'), // 'music' | 'social' | 'utility' | 'gaming' | 'tweaked' | 'other'
    isActive: boolean('is_active').notNull().default(true),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    activeUpdatedIdx: index('idx_repo_apps_active_updated').on(
      t.isActive,
      t.updatedAt
    ),
    bundleIdx: index('idx_repo_apps_bundle').on(t.bundleId),
    categoryCheck: check(
      'chk_repo_apps_category',
      sql`${t.category} IN ('music', 'social', 'utility', 'gaming', 'tweaked', 'other')`
    ),
  })
);

// ---------------------------------------------------------------------------
// 10. REFERRALS — Anti-Abuse Invite & Earn Qualification Ledger
// ---------------------------------------------------------------------------
export const referrals = table(
  'referrals',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    referrerId: integer('referrer_id').notNull(), // logical link -> users.telegram_id
    referredId: integer('referred_id').notNull().unique(), // 1 referrer per invited user
    status: text('status').notNull().default('pending'), // 'pending' | 'qualified' | 'rejected_abuse'
    qualifiedReason: text('qualified_reason'), // 'unique_udid' | 'first_purchase'
    rewardCredited: boolean('reward_credited').notNull().default(false),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
    qualifiedAt: integer('qualified_at', { mode: 'timestamp' }),
  },
  (t) => ({
    referrerStatusIdx: index('idx_referrals_referrer_status').on(
      t.referrerId,
      t.status
    ),
    statusCheck: check(
      'chk_referrals_status',
      sql`${t.status} IN ('pending', 'qualified', 'rejected_abuse')`
    ),
  })
);

// ---------------------------------------------------------------------------
// 11. PROMO_CODES & PROMO_REDEMPTIONS — Discount Engine
// ---------------------------------------------------------------------------
export const promoCodes = table(
  'promo_codes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    code: text('code').notNull().unique(), // uppercase normalized
    discountType: text('discount_type').notNull().default('percent'), // 'percent' | 'fixed_stars'
    discountValue: integer('discount_value').notNull(),
    maxUses: integer('max_uses'), // null = unlimited
    usesCount: integer('uses_count').notNull().default(0),
    minStars: integer('min_stars').notNull().default(0),
    applicableCategory: text('applicable_category'), // null = all categories
    expiresAt: integer('expires_at', { mode: 'timestamp' }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    activeIdx: index('idx_promo_codes_active').on(t.isActive),
    typeCheck: check(
      'chk_promo_codes_type',
      sql`${t.discountType} IN ('percent', 'fixed_stars')`
    ),
    valCheck: check('chk_promo_codes_val', sql`${t.discountValue} > 0`),
  })
);

export const promoRedemptions = table(
  'promo_redemptions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    promoCode: text('promo_code').notNull(),
    telegramId: integer('telegram_id').notNull(),
    orderId: integer('order_id'),
    discountAppliedStars: integer('discount_applied_stars').notNull().default(0),
    redeemedAt: integer('redeemed_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    codeUserUnique: uniqueIndex('uidx_promo_redemption_user').on(
      t.promoCode,
      t.telegramId
    ),
  })
);

// ---------------------------------------------------------------------------
// 12. PATCHER_PLATFORMS & PATCHER_TWEAKS — Modular iOS App Patcher Studio
// ---------------------------------------------------------------------------
export const patcherPlatforms = table(
  'patcher_platforms',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    slug: text('slug').notNull().unique(), // 'youtube' | 'youtube_music' | 'spotify' | 'instagram' | 'facebook' | 'tiktok' | 'snapchat'
    name: text('name').notNull(),
    bundleId: text('bundle_id').notNull(), // primary App Store bundle ID
    bundleAliases: json('bundle_aliases'), // string[] of regional/alternate bundle IDs
    iconUrl: text('icon_url'),
    brandColor: text('brand_color').notNull().default('#007AFF'),
    baseIpaR2Key: text('base_ipa_r2_key'), // R2 key under patcher/bases/...
    baseIpaUrl: text('base_ipa_url'), // optional direct HTTPS base .ipa URL
    baseVersion: text('base_version'),
    baseSizeBytes: integer('base_size_bytes').notNull().default(0),
    highBanRisk: boolean('high_ban_risk').notNull().default(false),
    riskNote: text('risk_note'),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    activeSortIdx: index('idx_patcher_platforms_active_sort').on(
      t.isActive,
      t.sortOrder
    ),
    bundleIdx: index('idx_patcher_platforms_bundle').on(t.bundleId),
  })
);

export const patcherTweaks = table(
  'patcher_tweaks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    platformSlug: text('platform_slug').notNull(), // logical link -> patcher_platforms.slug
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    category: text('category').notNull().default('adblock'), // 'adblock' | 'media' | 'privacy' | 'ui' | 'other'
    tweakR2Key: text('tweak_r2_key').notNull(), // R2 key under patcher/tweaks/... (.dylib or .deb)
    tweakFilename: text('tweak_filename').notNull(),
    tweakSizeBytes: integer('tweak_size_bytes').notNull().default(0),
    version: text('version').notNull().default('1.0'),
    defaultEnabled: boolean('default_enabled').notNull().default(true),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    platformActiveIdx: index('idx_patcher_tweaks_platform_active').on(
      t.platformSlug,
      t.isActive,
      t.sortOrder
    ),
    catCheck: check(
      'chk_patcher_tweaks_category',
      sql`${t.category} IN ('adblock', 'media', 'privacy', 'ui', 'other')`
    ),
  })
);
