import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  AppWindow,
  Award,
  Database,
  Eye,
  EyeOff,
  FileArchive,
  FileKey2,
  ImagePlus,
  KeyRound,
  PlugZap,
  PlusCircle,
  RefreshCw,
  Server,
  ShieldCheck,
  Star,
  Tag,
  Ticket,
  Trash2,
  UploadCloud,
  UserCheck,
  Users,
} from 'lucide-react';
import type {
  AdminStats,
  CertOrderRecord,
  CertSupplier,
  ProductCategory,
  PromoCodeRecord,
  ReferralSummary,
  RepoAppAdminRecord,
  RepoAppCategory,
  TopReferrer,
} from '../types/domain';
import { LiquidGlassCard, LIQUID_SPRING } from '../components/LiquidGlassCard';
import { inspectIpaFile } from '../lib/ipaInspector';
import { uploadFileToPresignedUrl } from '../lib/presignedUpload';
import { callServerless, ServerlessEndpointError } from '../lib/serverlessClient';
import { haptics } from '../lib/telegram';
import { useAppStore } from '../store/useAppStore';

export function AdminView() {
  const user = useAppStore((s) => s.user);
  const catalog = useAppStore((s) => s.catalog);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const refreshVaultCerts = useAppStore((s) => s.refreshVaultCerts);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const showToast = useAppStore((s) => s.showToast);

  const [stats, setStats] = useState<AdminStats | null>(null);

  // Assign Certificate to User state
  const assignP12Ref = useRef<HTMLInputElement | null>(null);
  const assignProvRef = useRef<HTMLInputElement | null>(null);
  const [targetTgId, setTargetTgId] = useState('');
  const [certLabel, setCertLabel] = useState('A7SHOP 1-Year Developer Cert');
  const [certTier, setCertTier] = useState<'vip' | 'basic'>('vip');
  const [assignP12File, setAssignP12File] = useState<File | null>(null);
  const [assignProvFile, setAssignProvFile] = useState<File | null>(null);
  const [assignP12Password, setAssignP12Password] = useState('');
  const [assigningCert, setAssigningCert] = useState(false);

  // Add Product form state
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<ProductCategory>('ios_cert');
  const [priceStars, setPriceStars] = useState('350');
  const [priceUsd, setPriceUsd] = useState('6.99');
  const [creatingProduct, setCreatingProduct] = useState(false);

  // Bulk Import form state
  const [selectedProductId, setSelectedProductId] = useState<number>(0);
  const [supplierSource, setSupplierSource] = useState<'manual' | 'g2g' | 'eneba'>('g2g');
  const [rawKeysText, setRawKeysText] = useState('');
  const [importing, setImporting] = useState(false);

  // Wholesale Cert Suppliers & Cert Orders Queue state
  const [certSuppliers, setCertSuppliers] = useState<CertSupplier[]>([]);
  const [certOrders, setCertOrders] = useState<CertOrderRecord[]>([]);
  const [supName, setSupName] = useState('');
  const [supUrl, setSupUrl] = useState('');
  const [supApiKey, setSupApiKey] = useState('');
  const [supPriority, setSupPriority] = useState('10');
  const [supAdapter, setSupAdapter] = useState<'generic_rest' | 'apple_asc_p8'>('generic_rest');
  const [savingSupplier, setSavingSupplier] = useState(false);
  const [retryingOrderId, setRetryingOrderId] = useState<number | null>(null);
  const [testingSupId, setTestingSupId] = useState<number | null>(null);

  // A7SHOP Official Repo Manager state
  const repoIpaRef = useRef<HTMLInputElement | null>(null);
  const repoIconRef = useRef<HTMLInputElement | null>(null);
  const [repoApps, setRepoApps] = useState<RepoAppAdminRecord[]>([]);
  const [repoIpaFile, setRepoIpaFile] = useState<File | null>(null);
  const [repoIconFile, setRepoIconFile] = useState<File | null>(null);
  const [repoAppName, setRepoAppName] = useState('');
  const [repoBundleId, setRepoBundleId] = useState('');
  const [repoVersion, setRepoVersion] = useState('1.0.0');
  const [repoMinIos, setRepoMinIos] = useState('');
  const [repoSubtitle, setRepoSubtitle] = useState('');
  const [repoDesc, setRepoDesc] = useState('');
  const [repoCategory, setRepoCategory] = useState<RepoAppCategory>('music');
  const [publishingRepoApp, setPublishingRepoApp] = useState(false);
  const [repoUploadPct, setRepoUploadPct] = useState<number | null>(null);

  // Promo Codes & Referrals Management state
  const [promos, setPromos] = useState<PromoCodeRecord[]>([]);
  const [topReferrers, setTopReferrers] = useState<TopReferrer[]>([]);
  const [referralSummary, setReferralSummary] = useState<ReferralSummary>({
    totalQualified: 0,
    totalPending: 0,
    totalRejected: 0,
  });
  const [refThresholdInput, setRefThresholdInput] = useState('10');
  const [savingThreshold, setSavingThreshold] = useState(false);
  const [promoCodeInput, setPromoCodeInput] = useState('');
  const [promoType, setPromoType] = useState<'percent' | 'fixed_stars'>('percent');
  const [promoValue, setPromoValue] = useState('20');
  const [promoMaxUses, setPromoMaxUses] = useState('100');
  const [promoMinStars, setPromoMinStars] = useState('0');
  const [promoCategory, setPromoCategory] = useState<ProductCategory | ''>('');
  const [promoExpiresDays, setPromoExpiresDays] = useState('30');
  const [creatingPromo, setCreatingPromo] = useState(false);

  const loadPromosDashboard = () => {
    callServerless('adminManagePromos', { action: 'list' })
      .then((res) => {
        setPromos(res.promos || []);
        setTopReferrers(res.topReferrers || []);
        if (res.referralSummary) setReferralSummary(res.referralSummary);
        if (res.referralThreshold) setRefThresholdInput(String(res.referralThreshold));
      })
      .catch(() => {});
  };

  const loadRepoApps = () => {
    callServerless('adminManageRepoApps', { action: 'list' })
      .then((res) => setRepoApps(res.apps || []))
      .catch(() => {});
  };

  const loadSuppliersAndCertOrders = () => {
    callServerless('adminManageCertSuppliers', { action: 'list' })
      .then((res) => setCertSuppliers(res.suppliers || []))
      .catch(() => {});
    callServerless('adminCertOrders', { action: 'list' })
      .then((res) => setCertOrders(res.certOrders || []))
      .catch(() => {});
  };

  useEffect(() => {
    if (catalog.length > 0 && !catalog.some((p) => p.id === selectedProductId)) {
      const preferred = catalog.find((p) => p.fulfillmentType === 'local_stock') ?? catalog[0];
      setSelectedProductId(preferred.id);
    }
  }, [catalog, selectedProductId]);

  useEffect(() => {
    callServerless('adminGetDashboard', {})
      .then((res) => setStats(res.stats))
      .catch(() => {});
    loadRepoApps();
    loadSuppliersAndCertOrders();
    loadPromosDashboard();
  }, []);

  const handleCreatePromo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promoCodeInput.trim() || creatingPromo) return;
    haptics.impact('medium');
    setCreatingPromo(true);
    try {
      const res = await callServerless('adminManagePromos', {
        action: 'create',
        code: promoCodeInput.trim().toUpperCase(),
        discountType: promoType,
        discountValue: Number(promoValue),
        maxUses: promoMaxUses.trim() ? Number(promoMaxUses) : null,
        minStars: Number(promoMinStars) || 0,
        applicableCategory: promoCategory,
        expiresInDays: promoExpiresDays.trim() ? Number(promoExpiresDays) : null,
      });
      setPromos(res.promos || []);
      setPromoCodeInput('');
      showToast('success', 'Promo code created!');
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Failed to create promo code.'
      );
    } finally {
      setCreatingPromo(false);
    }
  };

  const handleTogglePromo = async (id: number) => {
    haptics.impact('light');
    try {
      const res = await callServerless('adminManagePromos', { action: 'toggle', id });
      setPromos(res.promos || []);
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Failed to toggle promo code.'
      );
    }
  };

  const handleDeletePromo = async (id: number, code: string) => {
    haptics.impact('medium');
    try {
      const res = await callServerless('adminManagePromos', { action: 'delete', id });
      setPromos(res.promos || []);
      showToast('info', `Deleted promo code ${code}.`);
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Failed to delete promo code.'
      );
    }
  };

  const handleSaveRefThreshold = async () => {
    const val = Math.floor(Number(refThresholdInput));
    if (!Number.isFinite(val) || val < 1 || savingThreshold) return;
    haptics.impact('medium');
    setSavingThreshold(true);
    try {
      const res = await callServerless('adminManagePromos', {
        action: 'setThreshold',
        threshold: val,
      });
      setRefThresholdInput(String(res.referralThreshold));
      showToast('success', `Referral goal updated to ${res.referralThreshold} verified iPhones.`);
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Could not update threshold.'
      );
    } finally {
      setSavingThreshold(false);
    }
  };

  const handlePickRepoIpa = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.ipa')) {
      showToast('error', 'Select a valid .ipa file.');
      return;
    }
    haptics.impact('light');
    setRepoIpaFile(file);
    try {
      const info = await inspectIpaFile(file);
      if (info.displayName) setRepoAppName(info.displayName);
      if (info.bundleId) setRepoBundleId(info.bundleId);
      if (info.version) setRepoVersion(info.version);
      if (info.minOsVersion) setRepoMinIos(info.minOsVersion);
      if (!repoSubtitle && info.displayName) {
        setRepoSubtitle(`${info.displayName} for iOS`);
      }
      if (!repoDesc && info.displayName) {
        setRepoDesc(`Official ${info.displayName} hosted on A7SHOP Repo.`);
      }
    } catch {
      // Admin can still fill fields manually
    }
  };

  const handlePublishRepoApp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoIpaFile) {
      showToast('error', 'Select an .ipa file to upload to A7SHOP Repo.');
      return;
    }
    if (!repoAppName.trim() || !repoBundleId.trim() || publishingRepoApp) return;

    haptics.impact('medium');
    setPublishingRepoApp(true);
    setRepoUploadPct(0);
    try {
      const created = await callServerless('adminManageRepoApps', {
        action: 'create',
        name: repoAppName.trim(),
        bundleId: repoBundleId.trim(),
        version: repoVersion.trim() || '1.0.0',
        minIos: repoMinIos.trim() || undefined,
        subtitle: repoSubtitle.trim() || undefined,
        localizedDescription: repoDesc.trim() || `${repoAppName.trim()} for iOS`,
        sizeBytes: repoIpaFile.size,
        category: repoCategory,
        hasIcon: Boolean(repoIconFile),
      });

      if (created.uploadUrls?.ipaUploadUrl) {
        await uploadFileToPresignedUrl(created.uploadUrls.ipaUploadUrl, repoIpaFile, {
          contentType: 'application/octet-stream',
          onProgress: (pct) => setRepoUploadPct(pct),
        });
      }
      if (repoIconFile && created.uploadUrls?.iconUploadUrl) {
        await uploadFileToPresignedUrl(created.uploadUrls.iconUploadUrl, repoIconFile, {
          contentType: repoIconFile.type || 'image/png',
        });
      }

      // Publish updated `repo/a7shop.json` edge snapshot to R2 (<10ms global reads)
      await callServerless('adminManageRepoApps', { action: 'publish' });
      loadRepoApps();

      setRepoIpaFile(null);
      setRepoIconFile(null);
      setRepoAppName('');
      setRepoBundleId('');
      setRepoVersion('1.0.0');
      setRepoMinIos('');
      setRepoSubtitle('');
      setRepoDesc('');
      showToast('success', 'App uploaded to R2 & published live to A7SHOP Repo!');
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Failed to publish repo app.'
      );
    } finally {
      setPublishingRepoApp(false);
      setRepoUploadPct(null);
    }
  };

  const handleToggleRepoApp = async (appId: number) => {
    haptics.selection();
    await callServerless('adminManageRepoApps', { action: 'toggle', appId }).catch(() => {});
    loadRepoApps();
  };

  const handleDeleteRepoApp = async (appId: number, name: string) => {
    haptics.impact('light');
    await callServerless('adminManageRepoApps', { action: 'delete', appId }).catch(() => {});
    loadRepoApps();
    showToast('info', `"${name}" removed from A7SHOP Repo.`);
  };

  const handleAddSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supName.trim() || !supUrl.trim() || !supApiKey.trim() || savingSupplier) return;
    haptics.impact('medium');
    setSavingSupplier(true);
    try {
      await callServerless('adminManageCertSuppliers', {
        action: 'create',
        name: supName.trim(),
        adapterType: supAdapter,
        baseUrl: supUrl.trim(),
        apiKey: supApiKey.trim(),
        priority: Math.max(1, parseInt(supPriority, 10) || 10),
      });
      setSupName('');
      setSupUrl('');
      setSupApiKey('');
      loadSuppliersAndCertOrders();
      showToast('success', 'Wholesale certificate supplier added (API key encrypted).');
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Failed to save supplier.'
      );
    } finally {
      setSavingSupplier(false);
    }
  };

  const handleTestSupplier = async (supplierId: number) => {
    setTestingSupId(supplierId);
    haptics.impact('light');
    try {
      const res = await callServerless('adminManageCertSuppliers', {
        action: 'test',
        supplierId,
      });
      loadSuppliersAndCertOrders();
      showToast(
        res.ok ? 'success' : 'error',
        res.ok
          ? `Connected! Balance: ${res.supplier?.lastBalance || 'OK'}`
          : res.error || 'Supplier connection failed.'
      );
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Connection test failed.'
      );
    } finally {
      setTestingSupId(null);
    }
  };

  const handleToggleSupplier = async (supplierId: number) => {
    haptics.selection();
    await callServerless('adminManageCertSuppliers', { action: 'toggle', supplierId }).catch(
      () => {}
    );
    loadSuppliersAndCertOrders();
  };

  const handleDeleteSupplier = async (supplierId: number) => {
    haptics.impact('light');
    await callServerless('adminManageCertSuppliers', { action: 'delete', supplierId }).catch(
      () => {}
    );
    loadSuppliersAndCertOrders();
  };

  const handleRetryCertOrder = async (certOrderId: number) => {
    setRetryingOrderId(certOrderId);
    haptics.impact('medium');
    try {
      const res = await callServerless('adminCertOrders', { action: 'retry', certOrderId });
      loadSuppliersAndCertOrders();
      showToast('info', `Order status updated: ${res.status || 'checked'}`);
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Retry failed.'
      );
    } finally {
      setRetryingOrderId(null);
    }
  };

  const handleAssignCert = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericId = Number(targetTgId.trim());
    if (!Number.isSafeInteger(numericId) || numericId <= 0) {
      showToast('error', 'Enter a valid Telegram user ID (or tap "Assign to Myself").');
      return;
    }
    if (!assignP12File || !assignProvFile) {
      showToast('error', 'Select both .p12 and .mobileprovision files.');
      return;
    }
    if (assigningCert) return;

    haptics.impact('medium');
    setAssigningCert(true);
    try {
      const res = await callServerless('adminAssignCertificate', {
        targetTelegramId: numericId,
        label: certLabel.trim() || 'A7SHOP Developer Cert',
        p12Password: assignP12Password,
        tier: certTier,
        warrantyDays: 365,
      });

      await Promise.all([
        uploadFileToPresignedUrl(res.uploadUrls.p12UploadUrl, assignP12File, {
          contentType: 'application/x-pkcs12',
        }),
        uploadFileToPresignedUrl(res.uploadUrls.mobileprovisionUploadUrl, assignProvFile, {
          contentType: 'application/octet-stream',
        }),
      ]);

      if (numericId === user?.telegramId) {
        await Promise.all([refreshVaultCerts(), bootstrap()]);
      }

      setAssignP12File(null);
      setAssignProvFile(null);
      setAssignP12Password('');
      showToast('success', `Certificate "${res.certificate.label}" assigned to user ${numericId}!`);
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Failed to assign certificate.'
      );
    } finally {
      setAssigningCert(false);
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !description.trim() || creatingProduct) return;
    haptics.impact('medium');
    setCreatingProduct(true);
    try {
      const created = await callServerless('adminCreateProduct', {
        title: title.trim(),
        subtitle: subtitle.trim() || undefined,
        description: description.trim(),
        category,
        priceStars: Math.max(1, parseInt(priceStars, 10) || 100),
        priceUsdCents: Math.max(0, Math.round((parseFloat(priceUsd) || 0) * 100)),
        fulfillmentType: category === 'ios_cert' ? 'ios_cert_queue' : 'local_stock',
      });
      await refreshCatalog();
      setSelectedProductId(created.product.id);
      setTitle('');
      setSubtitle('');
      setDescription('');
      showToast('success', 'Product published to Store.');
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Failed to create product.'
      );
    } finally {
      setCreatingProduct(false);
    }
  };

  const handleDeleteProduct = async (productId: number, productTitle: string) => {
    haptics.impact('light');
    try {
      const res = await callServerless('adminDeleteProduct', { productId });
      await refreshCatalog();
      showToast('info', `"${productTitle}" ${res.action}.`);
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Could not remove product.'
      );
    }
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = rawKeysText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!selectedProductId || lines.length === 0 || importing) return;

    haptics.impact('medium');
    setImporting(true);
    try {
      const res = await callServerless('adminBulkImportKeys', {
        productId: selectedProductId,
        rawKeys: lines,
        supplierSource,
      });
      await refreshCatalog();
      setRawKeysText('');
      showToast(
        'success',
        `Imported ${res.inserted} keys (${res.duplicates} duplicates skipped).`
      );
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Bulk import failed.'
      );
    } finally {
      setImporting(false);
    }
  };

  const hasProducts = catalog.length > 0;

  return (
    <div className="space-y-4 pb-6">
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-sky-400" />
          <h2 className="text-[16px] font-bold tracking-tight">Admin Command</h2>
        </div>
        <span className="rounded-full bg-emerald-400/15 border border-emerald-300/35 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-400">
          SERVER VERIFIED
        </span>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-3 gap-2.5">
        <LiquidGlassCard className="p-3 text-center">
          <Users className="h-4 w-4 mx-auto text-sky-400 mb-1" />
          <p className="text-[16px] font-bold">{stats?.totalUsers ?? '—'}</p>
          <p className="text-[10.5px]" style={{ color: 'var(--lg-text-muted)' }}>
            Users
          </p>
        </LiquidGlassCard>

        <LiquidGlassCard className="p-3 text-center">
          <Star className="h-4 w-4 mx-auto text-amber-400 mb-1" />
          <p className="text-[16px] font-bold">
            {stats ? `${(stats.totalRevenueStars / 1000).toFixed(1)}k` : '—'}
          </p>
          <p className="text-[10.5px]" style={{ color: 'var(--lg-text-muted)' }}>
            Stars Rev
          </p>
        </LiquidGlassCard>

        <LiquidGlassCard className="p-3 text-center">
          <Activity className="h-4 w-4 mx-auto text-emerald-400 mb-1" />
          <p className="text-[16px] font-bold">{stats?.activeSigningJobs ?? '—'}</p>
          <p className="text-[10.5px]" style={{ color: 'var(--lg-text-muted)' }}>
            Sign Jobs
          </p>
        </LiquidGlassCard>
      </div>

      {/* A7SHOP Official Repo Manager (Upload IPA + Icon -> Cloudflare R2 Snapshot) */}
      <LiquidGlassCard elevated className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AppWindow className="h-4 w-4 text-sky-400" />
            <h3 className="text-[14px] font-semibold">A7SHOP Repo Manager</h3>
          </div>
          <span className="rounded-full bg-sky-400/15 border border-sky-300/35 px-2 py-0.5 text-[10px] font-semibold text-sky-400">
            R2 Edge Feed
          </span>
        </div>

        <form onSubmit={handlePublishRepoApp} className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => repoIpaRef.current?.click()}
              className="liquid-input rounded-[14px] p-2.5 text-left flex items-center gap-2"
            >
              <FileArchive className="h-4 w-4 text-sky-400 shrink-0" />
              <span className="text-[12px] truncate">
                {repoIpaFile ? repoIpaFile.name : 'Select .IPA'}
              </span>
            </button>
            <input
              ref={repoIpaRef}
              type="file"
              accept=".ipa,application/octet-stream"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handlePickRepoIpa(f);
              }}
            />

            <button
              type="button"
              onClick={() => repoIconRef.current?.click()}
              className="liquid-input rounded-[14px] p-2.5 text-left flex items-center gap-2"
            >
              <ImagePlus className="h-4 w-4 text-emerald-400 shrink-0" />
              <span className="text-[12px] truncate">
                {repoIconFile ? repoIconFile.name : 'Optional Icon'}
              </span>
            </button>
            <input
              ref={repoIconRef}
              type="file"
              accept="image/png,image/jpeg"
              className="hidden"
              onChange={(e) => setRepoIconFile(e.target.files?.[0] ?? null)}
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <input
              type="text"
              required
              value={repoAppName}
              onChange={(e) => setRepoAppName(e.target.value)}
              placeholder="App Name"
              className="liquid-input col-span-2 rounded-[14px] px-3 py-2 text-[12.5px]"
            />
            <input
              type="text"
              required
              value={repoVersion}
              onChange={(e) => setRepoVersion(e.target.value)}
              placeholder="v1.0"
              className="liquid-input rounded-[14px] px-3 py-2 text-[12.5px]"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <input
              type="text"
              required
              value={repoBundleId}
              onChange={(e) => setRepoBundleId(e.target.value)}
              placeholder="Bundle ID (auto-filled)"
              className="liquid-input col-span-2 rounded-[14px] px-3 py-2 text-[12px] font-mono"
            />
            <select
              value={repoCategory}
              onChange={(e) => setRepoCategory(e.target.value as RepoAppCategory)}
              className="liquid-input rounded-[14px] px-2 py-2 text-[11.5px]"
            >
              <option value="music" className="bg-slate-900 text-white">
                Music
              </option>
              <option value="utility" className="bg-slate-900 text-white">
                Utility
              </option>
              <option value="social" className="bg-slate-900 text-white">
                Social
              </option>
              <option value="gaming" className="bg-slate-900 text-white">
                Gaming
              </option>
              <option value="tweaked" className="bg-slate-900 text-white">
                Tweaked
              </option>
              <option value="other" className="bg-slate-900 text-white">
                Other
              </option>
            </select>
          </div>

          <input
            type="text"
            value={repoSubtitle}
            onChange={(e) => setRepoSubtitle(e.target.value)}
            placeholder="Short subtitle (e.g. Ad-free music player for iOS)"
            className="liquid-input w-full rounded-[14px] px-3 py-2 text-[12px]"
          />

          <textarea
            rows={2}
            value={repoDesc}
            onChange={(e) => setRepoDesc(e.target.value)}
            placeholder="Description shown in SideStore, AltStore & A7SHOP Repos..."
            className="liquid-input w-full rounded-[14px] px-3 py-2 text-[12px]"
          />

          <motion.button
            type="submit"
            whileTap={{ scale: 0.97 }}
            transition={LIQUID_SPRING}
            disabled={publishingRepoApp || !repoIpaFile}
            className="w-full rounded-full py-2.5 text-[13px] font-semibold text-slate-950 bg-gradient-to-r from-sky-300 via-sky-400 to-cyan-300 flex items-center justify-center gap-1.5 disabled:opacity-45"
          >
            <UploadCloud className="h-4 w-4" />
            <span>
              {publishingRepoApp
                ? repoUploadPct !== null && repoUploadPct < 100
                  ? `Uploading to R2 (${repoUploadPct}%)...`
                  : 'Publishing to A7SHOP Repo...'
                : 'Upload & Publish to A7SHOP Repo'}
            </span>
          </motion.button>
        </form>

        {repoApps.length > 0 && (
          <div className="space-y-2 pt-1">
            {repoApps.map((app) => (
              <div
                key={app.id}
                className="rounded-[14px] p-2.5 flex items-center justify-between gap-2"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <div className="min-w-0">
                  <p className="text-[12.5px] font-semibold truncate">
                    {app.name} <span className="text-sky-400 font-normal">v{app.version}</span>
                  </p>
                  <p className="text-[10.5px] font-mono truncate" style={{ color: 'var(--lg-text-secondary)' }}>
                    {app.bundleId} • {(app.sizeBytes / (1024 * 1024)).toFixed(1)} MB
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label={app.isActive ? 'Hide app' : 'Show app'}
                    onClick={() => void handleToggleRepoApp(app.id)}
                    className="h-7 w-7 rounded-full flex items-center justify-center"
                    style={{
                      background: app.isActive ? 'rgba(52,211,153,0.16)' : 'var(--lg-input-bg)',
                      color: app.isActive ? '#34d399' : 'var(--lg-text-muted)',
                    }}
                  >
                    {app.isActive ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${app.name}`}
                    onClick={() => void handleDeleteRepoApp(app.id, app.name)}
                    className="h-7 w-7 rounded-full flex items-center justify-center text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </LiquidGlassCard>

      {/* Assign Certificate to User (BaridiMob / Manual Orders / Live Testing) */}
      <LiquidGlassCard elevated className="p-4">
        <form onSubmit={handleAssignCert} className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Award className="h-4 w-4 text-sky-400" />
              <h3 className="text-[14px] font-semibold">Assign Certificate to User</h3>
            </div>
            {user && (
              <button
                type="button"
                onClick={() => {
                  haptics.selection();
                  setTargetTgId(String(user.telegramId));
                }}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10.5px] font-semibold bg-sky-400/15 border border-sky-300/35 text-sky-400"
              >
                <UserCheck className="h-3 w-3" />
                Assign to Myself
              </button>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2">
            <input
              type="number"
              required
              value={targetTgId}
              onChange={(e) => setTargetTgId(e.target.value)}
              placeholder="Telegram ID"
              className="liquid-input col-span-2 rounded-[14px] px-3 py-2.5 text-[12.5px]"
            />
            <select
              value={certTier}
              onChange={(e) => setCertTier(e.target.value as 'vip' | 'basic')}
              className="liquid-input rounded-[14px] px-2.5 py-2.5 text-[12px]"
            >
              <option value="vip" className="bg-slate-900 text-white">
                VIP (1Y)
              </option>
              <option value="basic" className="bg-slate-900 text-white">
                Basic
              </option>
            </select>
          </div>

          <input
            type="text"
            value={certLabel}
            onChange={(e) => setCertLabel(e.target.value)}
            placeholder="Certificate Label"
            className="liquid-input w-full rounded-[14px] px-3.5 py-2 text-[12.5px]"
          />

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => assignP12Ref.current?.click()}
              className="liquid-input rounded-[14px] p-2.5 text-left flex items-center gap-2"
            >
              <FileKey2 className="h-4 w-4 text-sky-400 shrink-0" />
              <span className="text-[12px] truncate">
                {assignP12File ? assignP12File.name : 'Select .p12'}
              </span>
            </button>
            <input
              ref={assignP12Ref}
              type="file"
              accept=".p12"
              className="hidden"
              onChange={(e) => setAssignP12File(e.target.files?.[0] ?? null)}
            />

            <button
              type="button"
              onClick={() => assignProvRef.current?.click()}
              className="liquid-input rounded-[14px] p-2.5 text-left flex items-center gap-2"
            >
              <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
              <span className="text-[12px] truncate">
                {assignProvFile ? assignProvFile.name : '.mobileprovision'}
              </span>
            </button>
            <input
              ref={assignProvRef}
              type="file"
              accept=".mobileprovision"
              className="hidden"
              onChange={(e) => setAssignProvFile(e.target.files?.[0] ?? null)}
            />
          </div>

          <input
            type="password"
            value={assignP12Password}
            onChange={(e) => setAssignP12Password(e.target.value)}
            placeholder=".p12 password (stored AES-256 encrypted)"
            className="liquid-input w-full rounded-[14px] px-3.5 py-2.5 text-[12.5px]"
          />

          <motion.button
            type="submit"
            whileTap={{ scale: 0.97 }}
            transition={LIQUID_SPRING}
            disabled={assigningCert}
            className="w-full rounded-full py-2.5 text-[13px] font-semibold text-slate-950 bg-gradient-to-r from-sky-300 via-sky-400 to-cyan-300 disabled:opacity-45"
          >
            {assigningCert ? 'Encrypting & Uploading...' : 'Assign Certificate to Vault'}
          </motion.button>
        </form>
      </LiquidGlassCard>

      {/* Add Product Form */}
      <LiquidGlassCard className="p-4">
        <form onSubmit={handleCreateProduct} className="space-y-2.5">
          <div className="flex items-center gap-2 mb-1">
            <PlusCircle className="h-4 w-4 text-emerald-400" />
            <h3 className="text-[14px] font-semibold">Add Marketplace Product</h3>
          </div>

          <input
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Product Title (e.g. iOS Developer Certificate — 1 Year)"
            className="liquid-input w-full rounded-[14px] px-3.5 py-2.5 text-[13px]"
          />

          <input
            type="text"
            value={subtitle}
            onChange={(e) => setSubtitle(e.target.value)}
            placeholder="Short Subtitle (e.g. Instant • 365-Day Revoke Shield)"
            className="liquid-input w-full rounded-[14px] px-3.5 py-2.5 text-[13px]"
          />

          <textarea
            rows={2}
            required
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Product description & activation notes..."
            className="liquid-input w-full rounded-[14px] px-3.5 py-2.5 text-[12.5px]"
          />

          <div className="grid grid-cols-3 gap-2">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as ProductCategory)}
              className="liquid-input rounded-[14px] px-2.5 py-2.5 text-[12px]"
            >
              <option value="ios_cert" className="bg-slate-900 text-white">
                iOS Cert
              </option>
              <option value="gaming" className="bg-slate-900 text-white">
                Gaming
              </option>
              <option value="software" className="bg-slate-900 text-white">
                Software
              </option>
              <option value="subscription" className="bg-slate-900 text-white">
                Sub
              </option>
              <option value="gift_card" className="bg-slate-900 text-white">
                Gift Card
              </option>
            </select>

            <input
              type="number"
              min={1}
              value={priceStars}
              onChange={(e) => setPriceStars(e.target.value)}
              placeholder="Stars"
              className="liquid-input rounded-[14px] px-3 py-2.5 text-[12.5px]"
            />

            <input
              type="number"
              step="0.01"
              min={0}
              value={priceUsd}
              onChange={(e) => setPriceUsd(e.target.value)}
              placeholder="USD"
              className="liquid-input rounded-[14px] px-3 py-2.5 text-[12.5px]"
            />
          </div>

          <motion.button
            type="submit"
            whileTap={{ scale: 0.97 }}
            transition={LIQUID_SPRING}
            disabled={creatingProduct}
            className="w-full rounded-full py-3 text-[13px] font-semibold text-slate-950 bg-emerald-400 disabled:opacity-45"
          >
            {creatingProduct ? 'Publishing...' : 'Publish Product'}
          </motion.button>
        </form>
      </LiquidGlassCard>

      {/* Bulk Key Importer */}
      <LiquidGlassCard className="p-4">
        <form onSubmit={handleBulkImport} className="space-y-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-sky-400" />
            <h3 className="text-[14px] font-semibold">Bulk Key Vault Import</h3>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <select
              disabled={!hasProducts}
              value={hasProducts ? selectedProductId : ''}
              onChange={(e) => setSelectedProductId(Number(e.target.value))}
              className="liquid-input rounded-[14px] px-3 py-2.5 text-[12.5px] disabled:opacity-60"
            >
              {!hasProducts ? (
                <option value="">Create a product first</option>
              ) : (
                catalog.map((p) => (
                  <option key={p.id} value={p.id} className="bg-slate-900 text-white">
                    {p.title} ({p.availableStock})
                  </option>
                ))
              )}
            </select>

            <select
              value={supplierSource}
              onChange={(e) =>
                setSupplierSource(e.target.value as 'manual' | 'g2g' | 'eneba')
              }
              className="liquid-input rounded-[14px] px-3 py-2.5 text-[12.5px]"
            >
              <option value="g2g" className="bg-slate-900 text-white">
                Source: G2G
              </option>
              <option value="eneba" className="bg-slate-900 text-white">
                Source: Eneba
              </option>
              <option value="manual" className="bg-slate-900 text-white">
                Source: Manual
              </option>
            </select>
          </div>

          <textarea
            rows={3}
            disabled={!hasProducts}
            value={rawKeysText}
            onChange={(e) => setRawKeysText(e.target.value)}
            placeholder={
              hasProducts
                ? 'Paste one digital key per line (auto SHA-256 deduplicated)...'
                : 'Publish a product above first before importing keys.'
            }
            className="liquid-input w-full rounded-[16px] p-3 font-mono text-[12px] disabled:opacity-55"
          />

          <motion.button
            type="submit"
            whileTap={{ scale: 0.97 }}
            transition={LIQUID_SPRING}
            disabled={importing || !hasProducts || !rawKeysText.trim()}
            className="w-full rounded-full py-2.5 text-[13px] font-semibold text-slate-950 bg-sky-400 flex items-center justify-center gap-1.5 disabled:opacity-45"
          >
            <Database className="h-4 w-4" />
            <span>{importing ? 'Importing...' : 'Import Keys to Vault'}</span>
          </motion.button>
        </form>
      </LiquidGlassCard>

      {/* Wholesale Certificate Suppliers (Multi-Reseller API + Failover) */}
      <LiquidGlassCard className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-sky-400" />
            <h3 className="text-[14px] font-semibold">Wholesale Cert Suppliers</h3>
          </div>
          <span className="text-[10.5px]" style={{ color: 'var(--lg-text-muted)' }}>
            Priority Failover
          </span>
        </div>

        {certSuppliers.length > 0 && (
          <div className="space-y-2">
            {certSuppliers.map((sup) => (
              <div
                key={sup.id}
                className="rounded-[14px] p-2.5 space-y-1.5"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[12.5px] font-semibold truncate">
                      #{sup.priority} {sup.name}
                    </p>
                    <p className="text-[10.5px] truncate" style={{ color: 'var(--lg-text-secondary)' }}>
                      {sup.baseUrl} {sup.lastBalance ? `• Bal: ${sup.lastBalance}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={testingSupId === sup.id}
                      onClick={() => void handleTestSupplier(sup.id)}
                      className="rounded-full px-2.5 py-1 text-[10.5px] font-semibold bg-sky-400/15 text-sky-400"
                    >
                      {testingSupId === sup.id ? '...' : 'Test'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleSupplier(sup.id)}
                      className="rounded-full px-2 py-1 text-[10.5px] font-semibold"
                      style={{
                        background: sup.isActive ? 'rgba(52,211,153,0.16)' : 'var(--lg-input-bg)',
                        color: sup.isActive ? '#34d399' : 'var(--lg-text-muted)',
                      }}
                    >
                      {sup.isActive ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${sup.name}`}
                      onClick={() => void handleDeleteSupplier(sup.id)}
                      className="h-7 w-7 rounded-full flex items-center justify-center text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                {sup.lastError && (
                  <p className="text-[10.5px] text-rose-400 break-words">{sup.lastError}</p>
                )}
              </div>
            ))}
          </div>
        )}

        <form onSubmit={handleAddSupplier} className="space-y-2 pt-1">
          <div className="grid grid-cols-3 gap-2">
            <input
              type="text"
              required
              value={supName}
              onChange={(e) => setSupName(e.target.value)}
              placeholder="Supplier Name"
              className="liquid-input col-span-2 rounded-[14px] px-3 py-2 text-[12px]"
            />
            <input
              type="number"
              min={1}
              value={supPriority}
              onChange={(e) => setSupPriority(e.target.value)}
              placeholder="Prio"
              className="liquid-input rounded-[14px] px-3 py-2 text-[12px]"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <input
              type="url"
              required
              value={supUrl}
              onChange={(e) => setSupUrl(e.target.value)}
              placeholder="https://api.supplier.com"
              className="liquid-input col-span-2 rounded-[14px] px-3 py-2 text-[12px]"
            />
            <select
              value={supAdapter}
              onChange={(e) => setSupAdapter(e.target.value as 'generic_rest' | 'apple_asc_p8')}
              className="liquid-input rounded-[14px] px-2 py-2 text-[11.5px]"
            >
              <option value="generic_rest" className="bg-slate-900 text-white">
                REST API
              </option>
              <option value="apple_asc_p8" className="bg-slate-900 text-white">
                Apple .p8
              </option>
            </select>
          </div>

          <input
            type="password"
            required
            value={supApiKey}
            onChange={(e) => setSupApiKey(e.target.value)}
            placeholder="Wholesale API Key / .p8 JSON (AES-256 encrypted)"
            className="liquid-input w-full rounded-[14px] px-3 py-2 text-[12px]"
          />

          <motion.button
            type="submit"
            whileTap={{ scale: 0.97 }}
            transition={LIQUID_SPRING}
            disabled={savingSupplier}
            className="w-full rounded-full py-2.5 text-[12.5px] font-semibold text-slate-950 bg-sky-400 flex items-center justify-center gap-1.5 disabled:opacity-45"
          >
            <PlugZap className="h-3.5 w-3.5" />
            <span>{savingSupplier ? 'Saving...' : 'Add Wholesale Supplier'}</span>
          </motion.button>
        </form>
      </LiquidGlassCard>

      {/* Live Certificate Orders Queue */}
      {certOrders.length > 0 && (
        <LiquidGlassCard className="p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-[13.5px] font-semibold">Cert Orders Queue ({certOrders.length})</h3>
            <button
              type="button"
              onClick={loadSuppliersAndCertOrders}
              className="text-[11px] font-semibold text-sky-400"
            >
              Refresh
            </button>
          </div>
          <div className="space-y-2">
            {certOrders.map((co) => (
              <div
                key={co.id}
                className="rounded-[14px] p-2.5 space-y-1"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[12px] font-semibold truncate">
                      {co.orderCode} • {co.deviceModel || co.udid.slice(0, 12)}
                    </p>
                    <p className="text-[10.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                      User {co.telegramId} • {co.tier.toUpperCase()} • {co.status}
                    </p>
                  </div>
                  {co.status !== 'issued' && (
                    <button
                      type="button"
                      disabled={retryingOrderId === co.id}
                      onClick={() => void handleRetryCertOrder(co.id)}
                      className="rounded-full px-2.5 py-1 text-[10.5px] font-semibold bg-sky-400/15 text-sky-400 inline-flex items-center gap-1 shrink-0"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${retryingOrderId === co.id ? 'animate-spin' : ''}`}
                      />
                      <span>Re-check</span>
                    </button>
                  )}
                </div>
                {co.lastError && (
                  <p className="text-[10.5px] text-rose-400 break-words">{co.lastError}</p>
                )}
              </div>
            ))}
          </div>
        </LiquidGlassCard>
      )}

      {/* Promo Codes & Invite Referrals Manager */}
      <LiquidGlassCard className="p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Tag className="h-4 w-4 text-emerald-400" />
            <h3 className="text-[14px] font-semibold">Promo Codes &amp; Referrals</h3>
          </div>
          <span className="text-[10.5px]" style={{ color: 'var(--lg-text-muted)' }}>
            Anti-Abuse Live
          </span>
        </div>

        {/* Global Referral Telemetry + Goal Config */}
        <div
          className="rounded-[16px] p-3 space-y-2.5"
          style={{
            background: 'var(--lg-surface-subtle)',
            border: '1px solid var(--lg-border)',
          }}
        >
          <div className="grid grid-cols-3 gap-2 text-center">
            <div>
              <p className="text-[14px] font-bold text-emerald-400">
                {referralSummary.totalQualified}
              </p>
              <p className="text-[10px]" style={{ color: 'var(--lg-text-muted)' }}>
                Qualified
              </p>
            </div>
            <div>
              <p className="text-[14px] font-bold text-amber-400">
                {referralSummary.totalPending}
              </p>
              <p className="text-[10px]" style={{ color: 'var(--lg-text-muted)' }}>
                Pending
              </p>
            </div>
            <div>
              <p className="text-[14px] font-bold text-rose-400">
                {referralSummary.totalRejected}
              </p>
              <p className="text-[10px]" style={{ color: 'var(--lg-text-muted)' }}>
                Blocked Abuse
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-1 border-t border-white/10">
            <Ticket className="h-3.5 w-3.5 text-sky-400 shrink-0" />
            <span className="text-[11px] flex-1" style={{ color: 'var(--lg-text-secondary)' }}>
              Verified iPhones per Free Cert:
            </span>
            <input
              type="number"
              min={1}
              max={500}
              value={refThresholdInput}
              onChange={(e) => setRefThresholdInput(e.target.value)}
              className="liquid-input w-16 rounded-[10px] px-2 py-1 text-[12px] text-center"
            />
            <button
              type="button"
              disabled={savingThreshold}
              onClick={() => void handleSaveRefThreshold()}
              className="rounded-[10px] px-2.5 py-1 text-[11px] font-semibold text-slate-950 bg-sky-400 disabled:opacity-45"
            >
              {savingThreshold ? '...' : 'Save'}
            </button>
          </div>
        </div>

        {/* Create Promo Code Form */}
        <form onSubmit={handleCreatePromo} className="space-y-2">
          <div className="grid grid-cols-3 gap-2">
            <input
              type="text"
              required
              value={promoCodeInput}
              onChange={(e) => setPromoCodeInput(e.target.value.toUpperCase())}
              placeholder="CODE (A7VIP20)"
              className="liquid-input col-span-2 rounded-[14px] px-3 py-2 text-[12px] font-mono uppercase"
            />
            <select
              value={promoType}
              onChange={(e) => setPromoType(e.target.value as 'percent' | 'fixed_stars')}
              className="liquid-input rounded-[14px] px-2 py-2 text-[11.5px]"
            >
              <option value="percent" className="bg-slate-900 text-white">
                % Off
              </option>
              <option value="fixed_stars" className="bg-slate-900 text-white">
                XTR Off
              </option>
            </select>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <input
              type="number"
              required
              min={1}
              max={promoType === 'percent' ? 99 : 50000}
              value={promoValue}
              onChange={(e) => setPromoValue(e.target.value)}
              placeholder={promoType === 'percent' ? '% Value' : 'Stars Off'}
              className="liquid-input rounded-[14px] px-3 py-2 text-[12px]"
            />
            <input
              type="number"
              min={1}
              value={promoMaxUses}
              onChange={(e) => setPromoMaxUses(e.target.value)}
              placeholder="Max Uses"
              className="liquid-input rounded-[14px] px-3 py-2 text-[12px]"
            />
            <input
              type="number"
              min={0}
              value={promoExpiresDays}
              onChange={(e) => setPromoExpiresDays(e.target.value)}
              placeholder="Days"
              className="liquid-input rounded-[14px] px-3 py-2 text-[12px]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <select
              value={promoCategory}
              onChange={(e) => setPromoCategory(e.target.value as ProductCategory | '')}
              className="liquid-input rounded-[14px] px-2.5 py-2 text-[11.5px]"
            >
              <option value="" className="bg-slate-900 text-white">
                All Categories
              </option>
              <option value="ios_cert" className="bg-slate-900 text-white">
                iOS Certs Only
              </option>
              <option value="gaming" className="bg-slate-900 text-white">
                Gaming Only
              </option>
              <option value="software" className="bg-slate-900 text-white">
                Software Only
              </option>
              <option value="subscription" className="bg-slate-900 text-white">
                Subscriptions
              </option>
              <option value="gift_card" className="bg-slate-900 text-white">
                Gift Cards
              </option>
            </select>
            <input
              type="number"
              min={0}
              value={promoMinStars}
              onChange={(e) => setPromoMinStars(e.target.value)}
              placeholder="Min Stars (0)"
              className="liquid-input rounded-[14px] px-3 py-2 text-[12px]"
            />
          </div>

          <motion.button
            type="submit"
            whileTap={{ scale: 0.97 }}
            transition={LIQUID_SPRING}
            disabled={creatingPromo || !promoCodeInput.trim()}
            className="w-full rounded-full py-2.5 text-[12.5px] font-semibold text-slate-950 bg-gradient-to-r from-emerald-300 via-teal-300 to-sky-300 flex items-center justify-center gap-1.5 disabled:opacity-45"
          >
            <Tag className="h-3.5 w-3.5" />
            <span>{creatingPromo ? 'Creating...' : 'Create Promo Code'}</span>
          </motion.button>
        </form>

        {/* Active / Saved Promo Codes List */}
        {promos.length > 0 && (
          <div className="space-y-2 pt-1">
            {promos.map((pr) => (
              <div
                key={pr.id}
                className="rounded-[14px] px-3 py-2 flex items-center justify-between gap-2"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[12.5px] font-mono font-bold">{pr.code}</span>
                    <span className="rounded-full bg-sky-400/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                      {pr.discountType === 'percent'
                        ? `-${pr.discountValue}%`
                        : `-${pr.discountValue} XTR`}
                    </span>
                  </div>
                  <p className="text-[10.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                    Used {pr.usesCount}
                    {pr.maxUses ? `/${pr.maxUses}` : ''}
                    {pr.applicableCategory ? ` • ${pr.applicableCategory}` : ''}
                    {pr.minStars > 0 ? ` • Min ${pr.minStars}⭐️` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleTogglePromo(pr.id)}
                    className="rounded-full px-2 py-1 text-[10.5px] font-semibold"
                    style={{
                      background: pr.isActive ? 'rgba(52,211,153,0.16)' : 'var(--lg-input-bg)',
                      color: pr.isActive ? '#34d399' : 'var(--lg-text-muted)',
                    }}
                  >
                    {pr.isActive ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete promo ${pr.code}`}
                    onClick={() => void handleDeletePromo(pr.id, pr.code)}
                    className="h-7 w-7 rounded-full flex items-center justify-center text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Top Referrers Leaderboard */}
        {topReferrers.length > 0 && (
          <div className="space-y-1.5 pt-1 border-t border-white/10">
            <p className="text-[11px] font-semibold" style={{ color: 'var(--lg-text-secondary)' }}>
              Top Referrers
            </p>
            {topReferrers.slice(0, 5).map((ref) => (
              <div
                key={ref.telegramId}
                className="rounded-[12px] px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                style={{ background: 'var(--lg-surface-subtle)' }}
              >
                <span className="truncate font-medium">
                  {ref.firstName} {ref.username ? `(@${ref.username})` : `(#${ref.telegramId})`}
                </span>
                <span className="shrink-0 text-emerald-300 font-semibold">
                  {ref.qualifiedCount} ok • {ref.freeCertVouchers}v
                </span>
              </div>
            ))}
          </div>
        )}
      </LiquidGlassCard>

      {/* Manage Existing Products (Quick Delete / Archive) */}
      {hasProducts && (
        <LiquidGlassCard className="p-4 space-y-2.5">
          <h3 className="text-[13.5px] font-semibold">Active Catalog ({catalog.length})</h3>
          <div className="space-y-2">
            {catalog.map((p) => (
              <div
                key={p.id}
                className="rounded-[14px] px-3 py-2 flex items-center justify-between gap-2"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <div className="min-w-0">
                  <p className="text-[12.5px] font-semibold truncate">{p.title}</p>
                  <p className="text-[10.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                    {p.priceStars} XTR • {p.inStock ? `${p.availableStock} stock` : 'Sold out'}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${p.title}`}
                  onClick={() => void handleDeleteProduct(p.id, p.title)}
                  className="h-8 w-8 rounded-full flex items-center justify-center text-rose-400 hover:bg-rose-500/15 shrink-0"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        </LiquidGlassCard>
      )}
    </div>
  );
}
