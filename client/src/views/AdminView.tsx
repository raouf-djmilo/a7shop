import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  Award,
  Check,
  Database,
  Eye,
  EyeOff,
  FileArchive,
  FileKey2,
  FileText,
  Grid2x2,
  ImagePlus,
  KeyRound,
  Lock,
  Package,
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
  X,
} from 'lucide-react';
import type {
  AdminStats,
  BotVaultFile,
  CertOrderRecord,
  CertSupplier,
  Product,
  ProductCategory,
  PromoCodeRecord,
  ReferralSummary,
  TopReferrer,
} from '../types/domain';
import { AdminPatcherPanel } from '../components/AdminPatcherPanel';
import { LiquidGlassCard, LIQUID_SPRING } from '../components/LiquidGlassCard';
import { PlatformIconPicker } from '../components/PlatformIconPicker';
import { inspectIpaFile } from '../lib/ipaInspector';
import { uploadFileToPresignedUrl } from '../lib/presignedUpload';
import { callServerless, ServerlessEndpointError } from '../lib/serverlessClient';
import { parseSmartCodes, type CodeSplitMode } from '../lib/smartCodeParser';
import { haptics } from '../lib/telegram';
import { useAppStore } from '../store/useAppStore';

type ProductSourceType = 'codes' | 'ipa_app' | 'file' | 'document';

const MAX_PRODUCT_IPA_BYTES = 250 * 1024 * 1024;
const MAX_PRODUCT_FILE_BYTES = 50 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        const size = 192;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas unavailable.'));
          return;
        }
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        const webp = canvas.toDataURL('image/webp', 0.78);
        const out = webp.startsWith('data:image/webp')
          ? webp
          : canvas.toDataURL('image/jpeg', 0.8);
        resolve(out);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export function AdminView() {
  const user = useAppStore((s) => s.user);
  const catalog = useAppStore((s) => s.catalog);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const refreshVaultCerts = useAppStore((s) => s.refreshVaultCerts);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const showToast = useAppStore((s) => s.showToast);

  const [adminTab, setAdminTab] = useState<'products' | 'mods' | 'certs'>('products');
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [adminProducts, setAdminProducts] = useState<Product[]>([]);
  const [botFiles, setBotFiles] = useState<BotVaultFile[]>([]);

  // Add Product + Source state
  const productImageRef = useRef<HTMLInputElement | null>(null);
  const productIpaFileRef = useRef<HTMLInputElement | null>(null);
  const productAnyFileRef = useRef<HTMLInputElement | null>(null);
  const [showIconPicker, setShowIconPicker] = useState(false);

  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<ProductCategory>('software');
  const [priceStars, setPriceStars] = useState('0');
  const [sourceType, setSourceType] = useState<ProductSourceType>('codes');
  const [iconDataUrl, setIconDataUrl] = useState<string | null>(null);
  const [iconUrlInput, setIconUrlInput] = useState('');

  // Codes Smart Splitter state
  const [initialKeysText, setInitialKeysText] = useState('');
  const [codeSplitMode, setCodeSplitMode] = useState<CodeSplitMode>('auto');
  const [codeSampleInput, setCodeSampleInput] = useState('');

  // IPA / File / Document upload state
  const [ipaDeliveryMode, setIpaDeliveryMode] = useState<'install_only' | 'install_and_file'>(
    'install_only'
  );
  const [selectedIpaFile, setSelectedIpaFile] = useState<File | null>(null);
  const [selectedAnyFile, setSelectedAnyFile] = useState<File | null>(null);
  const [uploadProgressPct, setUploadProgressPct] = useState<number | null>(null);
  const [documentText, setDocumentText] = useState('');
  const [selectedBotFileId, setSelectedBotFileId] = useState('');
  const [ipaUrlInput, setIpaUrlInput] = useState('');
  const [ipaBundleId, setIpaBundleId] = useState('');
  const [ipaVersion, setIpaVersion] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const [featuresText, setFeaturesText] = useState('');
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [editingPriceId, setEditingPriceId] = useState<number | null>(null);
  const [editingPriceVal, setEditingPriceVal] = useState('');

  // Stock Replenishment state (also uses Smart Code Splitter)
  const [selectedProductId, setSelectedProductId] = useState<number>(0);
  const [supplierSource, setSupplierSource] = useState<'manual' | 'g2g' | 'eneba'>('manual');
  const [rawKeysText, setRawKeysText] = useState('');
  const [stockSplitMode, setStockSplitMode] = useState<CodeSplitMode>('auto');
  const [stockSampleInput, setStockSampleInput] = useState('');
  const [importing, setImporting] = useState(false);

  // Assign Certificate + Suppliers + Cert Orders + Promos
  const assignP12Ref = useRef<HTMLInputElement | null>(null);
  const assignProvRef = useRef<HTMLInputElement | null>(null);
  const [targetTgId, setTargetTgId] = useState('');
  const [certLabel, setCertLabel] = useState('A7 Pass 1-Year Developer Cert');
  const [certTier, setCertTier] = useState<'vip' | 'basic'>('vip');
  const [assignP12File, setAssignP12File] = useState<File | null>(null);
  const [assignProvFile, setAssignProvFile] = useState<File | null>(null);
  const [assignP12Password, setAssignP12Password] = useState('');
  const [assigningCert, setAssigningCert] = useState(false);

  const [certSuppliers, setCertSuppliers] = useState<CertSupplier[]>([]);
  const [certOrders, setCertOrders] = useState<CertOrderRecord[]>([]);
  const [showSuppliersForm, setShowSuppliersForm] = useState(false);
  const [supName, setSupName] = useState('');
  const [supUrl, setSupUrl] = useState('');
  const [supApiKey, setSupApiKey] = useState('');
  const [supPriority, setSupPriority] = useState('10');
  const [supAdapter, setSupAdapter] = useState<'generic_rest' | 'apple_asc_p8'>('generic_rest');
  const [savingSupplier, setSavingSupplier] = useState(false);
  const [retryingOrderId, setRetryingOrderId] = useState<number | null>(null);
  const [testingSupId, setTestingSupId] = useState<number | null>(null);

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

  const productList = adminProducts.length > 0 ? adminProducts : catalog;
  const stockProducts = productList.filter((p) => p.fulfillmentType === 'local_stock');

  const parsedInitialCodes = useMemo(
    () => parseSmartCodes(initialKeysText, codeSplitMode, codeSampleInput),
    [initialKeysText, codeSplitMode, codeSampleInput]
  );

  const parsedReplenishCodes = useMemo(
    () => parseSmartCodes(rawKeysText, stockSplitMode, stockSampleInput),
    [rawKeysText, stockSplitMode, stockSampleInput]
  );

  const refreshAdminDashboard = () => {
    callServerless('adminGetDashboard', {})
      .then((res) => {
        setStats(res.stats);
        if (Array.isArray(res.products)) setAdminProducts(res.products);
      })
      .catch(() => {});
  };

  const loadBotFiles = () => {
    callServerless('adminListBotFiles', {})
      .then((res) => setBotFiles(res.files || []))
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

  useEffect(() => {
    if (stockProducts.length > 0 && !stockProducts.some((p) => p.id === selectedProductId)) {
      setSelectedProductId(stockProducts[0].id);
    }
  }, [stockProducts, selectedProductId]);

  useEffect(() => {
    refreshAdminDashboard();
    loadBotFiles();
    loadSuppliersAndCertOrders();
    loadPromosDashboard();
  }, []);

  const handlePickProductImage = async (file: File) => {
    try {
      const dataUrl = await compressImageToDataUrl(file);
      setIconDataUrl(dataUrl);
      setIconUrlInput('');
      haptics.impact('light');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Invalid image.');
    }
  };

  const handlePickIpaFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.ipa')) {
      showToast('error', 'Choose a valid .ipa file.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_PRODUCT_IPA_BYTES) {
      showToast('error', 'IPA file must be between 1 B and 250 MB.');
      return;
    }
    haptics.impact('light');
    setSelectedIpaFile(file);
    try {
      const info = await inspectIpaFile(file);
      if (info.isEncryptedFairPlay) {
        showToast('error', 'Warning: This IPA appears FairPlay-encrypted and cannot be sideloaded.');
      }
      if (info.displayName && !title) setTitle(info.displayName);
      if (info.bundleId) setIpaBundleId(info.bundleId);
      if (info.version) {
        setIpaVersion(info.version);
        if (!subtitle) setSubtitle(`v${info.version} • iOS App`);
      }
      if (!description && info.displayName) {
        setDescription(`${info.displayName} iOS application package.`);
      }
    } catch {
      // Allow manual fill if Info.plist couldn't be parsed
    }
  };

  const handlePickAnyFile = (file: File) => {
    if (file.size <= 0 || file.size > MAX_PRODUCT_FILE_BYTES) {
      showToast('error', 'File must be between 1 B and 50 MB.');
      return;
    }
    haptics.impact('light');
    setSelectedAnyFile(file);
    if (!title) {
      setTitle(file.name.replace(/\.[^/.]+$/, '').slice(0, 64));
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !description.trim() || creatingProduct) return;

    const parsedPrice = Math.max(0, Math.floor(Number(priceStars) || 0));
    const fulfillmentType =
      category === 'ios_cert'
        ? 'ios_cert_queue'
        : sourceType === 'codes'
          ? 'local_stock'
          : 'digital_asset';

    const selectedBotFile = botFiles.find((f) => f.fileId === selectedBotFileId) || null;
    const features = featuresText
      .split(/[,\r\n]+/)
      .map((f) => f.trim())
      .filter(Boolean)
      .slice(0, 10);

    const initialKeys = sourceType === 'codes' ? parsedInitialCodes.codes : [];

    if (sourceType === 'document' && !documentText.trim() && !selectedAnyFile && !selectedBotFile) {
      showToast('error', 'Enter document text or upload a file.');
      return;
    }
    if (sourceType === 'file' && !selectedAnyFile && !selectedBotFile) {
      showToast('error', 'Upload a file (max 50 MB) or pick one from Telegram Bot Vault.');
      return;
    }
    if (
      sourceType === 'ipa_app' &&
      !selectedIpaFile &&
      !selectedBotFile &&
      !ipaUrlInput.trim().startsWith('https://')
    ) {
      showToast('error', 'Upload an .ipa file (max 250 MB) or provide an HTTPS .ipa link.');
      return;
    }

    haptics.impact('medium');
    setCreatingProduct(true);
    setUploadProgressPct(null);

    try {
      let uploadedAssetUuid: string | undefined;
      let uploadedR2Key: string | undefined;
      let uploadedFileName: string | undefined;
      let uploadedFileSize: number | undefined;

      const fileToUpload =
        sourceType === 'ipa_app'
          ? selectedIpaFile
          : sourceType === 'file' || sourceType === 'document'
            ? selectedAnyFile
            : null;

      if (fileToUpload) {
        setUploadProgressPct(1);
        const assetKind = sourceType === 'ipa_app' ? 'ipa' : sourceType === 'document' ? 'document' : 'file';
        const presign = await callServerless('adminManageProductAsset', {
          kind: assetKind,
          filename: fileToUpload.name,
          fileSizeBytes: fileToUpload.size,
        });

        await uploadFileToPresignedUrl(presign.uploadUrl, fileToUpload, {
          contentType: fileToUpload.type || 'application/octet-stream',
          onProgress: (pct) => setUploadProgressPct(pct),
        });

        uploadedAssetUuid = presign.assetUuid;
        uploadedR2Key = presign.r2Key;
        uploadedFileName = presign.safeFilename;
        uploadedFileSize = fileToUpload.size;
      }

      const iconUrl =
        iconDataUrl || (iconUrlInput.trim().startsWith('https://') ? iconUrlInput.trim() : null);

      const created = await callServerless('adminCreateProduct', {
        title: title.trim(),
        subtitle: subtitle.trim() || undefined,
        description: description.trim(),
        category,
        iconUrl,
        priceStars: parsedPrice,
        priceUsdCents: 0,
        fulfillmentType,
        metadata: {
          sourceType,
          ...(sourceType === 'ipa_app' ? { ipaDeliveryMode } : {}),
          ...(uploadedAssetUuid ? { assetUuid: uploadedAssetUuid, r2Key: uploadedR2Key } : {}),
          ...(documentText.trim() ? { documentText: documentText.trim() } : {}),
          ...(selectedBotFile
            ? {
                telegramFileId: selectedBotFile.fileId,
                fileName: uploadedFileName || selectedBotFile.fileName,
                fileSizeBytes: uploadedFileSize || selectedBotFile.fileSize,
              }
            : uploadedFileName
              ? { fileName: uploadedFileName, fileSizeBytes: uploadedFileSize }
              : {}),
          ...(ipaUrlInput.trim().startsWith('https://') ? { ipaUrl: ipaUrlInput.trim() } : {}),
          ...(ipaBundleId.trim() ? { bundleId: ipaBundleId.trim() } : {}),
          ...(ipaVersion.trim() ? { version: ipaVersion.trim() } : {}),
          ...(deliveryNote.trim() ? { deliveryNote: deliveryNote.trim() } : {}),
          ...(features.length > 0 ? { features } : {}),
        },
        ...(initialKeys.length > 0 ? { initialKeys } : {}),
      });

      await refreshCatalog();
      refreshAdminDashboard();
      if (created.product.fulfillmentType === 'local_stock') {
        setSelectedProductId(created.product.id);
      }

      setTitle('');
      setSubtitle('');
      setDescription('');
      setPriceStars('0');
      setIconDataUrl(null);
      setIconUrlInput('');
      setInitialKeysText('');
      setCodeSampleInput('');
      setSelectedIpaFile(null);
      setSelectedAnyFile(null);
      setDocumentText('');
      setSelectedBotFileId('');
      setIpaUrlInput('');
      setIpaBundleId('');
      setIpaVersion('');
      setDeliveryNote('');
      setFeaturesText('');
      showToast('success', `"${created.product.title}" published to Store!`);
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Failed to publish product.'
      );
    } finally {
      setCreatingProduct(false);
      setUploadProgressPct(null);
    }
  };

  const handleToggleProductActive = async (p: Product) => {
    haptics.selection();
    try {
      await callServerless('adminManageProduct', {
        productId: p.id,
        isActive: !p.isActive,
      });
      await refreshCatalog();
      refreshAdminDashboard();
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Could not update visibility.'
      );
    }
  };

  const handleSaveEditedPrice = async (productId: number) => {
    const val = Math.max(0, Math.floor(Number(editingPriceVal) || 0));
    haptics.impact('light');
    try {
      await callServerless('adminManageProduct', { productId, priceStars: val });
      setEditingPriceId(null);
      await refreshCatalog();
      refreshAdminDashboard();
      showToast('success', val === 0 ? 'Set to Free (0 Stars).' : `Price updated to ${val} Stars.`);
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Could not update price.'
      );
    }
  };

  const handleDeleteProduct = async (productId: number, productTitle: string) => {
    haptics.impact('light');
    try {
      const res = await callServerless('adminDeleteProduct', { productId });
      await refreshCatalog();
      refreshAdminDashboard();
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
    const codes = parsedReplenishCodes.codes;
    if (!selectedProductId || codes.length === 0 || importing) return;

    haptics.impact('medium');
    setImporting(true);
    try {
      const res = await callServerless('adminBulkImportKeys', {
        productId: selectedProductId,
        rawKeys: codes,
        supplierSource,
      });
      await refreshCatalog();
      refreshAdminDashboard();
      setRawKeysText('');
      setStockSampleInput('');
      showToast(
        'success',
        `Imported ${res.inserted} separated codes (${res.duplicates} duplicates skipped).`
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

  const handleAssignCert = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericId = Number(targetTgId.trim());
    if (!Number.isSafeInteger(numericId) || numericId <= 0) {
      showToast('error', 'Enter a valid Telegram user ID (or tap "Myself").');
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
        label: certLabel.trim() || 'A7 Pass Developer Cert',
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
      showToast('success', `Certificate "${res.certificate.label}" assigned to ${numericId}!`);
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
      showToast('success', 'Wholesale certificate supplier added.');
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
      const res = await callServerless('adminManageCertSuppliers', { action: 'test', supplierId });
      loadSuppliersAndCertOrders();
      showToast(
        res.ok ? 'success' : 'error',
        res.ok ? `Connected! Balance: ${res.supplier?.lastBalance || 'OK'}` : res.error || 'Failed.'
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
    await callServerless('adminManageCertSuppliers', { action: 'toggle', supplierId }).catch(() => {});
    loadSuppliersAndCertOrders();
  };

  const handleDeleteSupplier = async (supplierId: number) => {
    haptics.impact('light');
    await callServerless('adminManageCertSuppliers', { action: 'delete', supplierId }).catch(() => {});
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
        err instanceof ServerlessEndpointError ? err.message : 'Failed to create promo.'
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
        err instanceof ServerlessEndpointError ? err.message : 'Failed to toggle promo.'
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
        err instanceof ServerlessEndpointError ? err.message : 'Failed to delete promo.'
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
      showToast('success', `Referral goal updated to ${res.referralThreshold} iPhones.`);
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Could not update goal.'
      );
    } finally {
      setSavingThreshold(false);
    }
  };

  return (
    <div className="space-y-3.5 pb-6">
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-[#007AFF]" />
          <h2 className="text-[16px] font-bold tracking-tight">Admin Dashboard</h2>
        </div>
        <button
          type="button"
          onClick={() => {
            haptics.impact('light');
            refreshAdminDashboard();
            loadBotFiles();
          }}
          className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10.5px] font-semibold"
          style={{
            background: 'var(--lg-btn-sec-bg)',
            border: '1px solid var(--lg-btn-sec-border)',
            color: 'var(--lg-btn-sec-text)',
          }}
        >
          <RefreshCw className="h-3 w-3 text-[#007AFF]" />
          <span>Sync</span>
        </button>
      </div>

      {/* Clean KPI Strip */}
      <div className="grid grid-cols-4 gap-2">
        <LiquidGlassCard className="p-2.5 text-center">
          <Users className="h-3.5 w-3.5 mx-auto text-[#007AFF] mb-1" />
          <p className="text-[15px] font-bold">{stats?.totalUsers ?? '—'}</p>
          <p className="text-[10px]" style={{ color: 'var(--lg-text-muted)' }}>Users</p>
        </LiquidGlassCard>

        <LiquidGlassCard className="p-2.5 text-center">
          <Star className="h-3.5 w-3.5 mx-auto text-amber-500 mb-1" />
          <p className="text-[15px] font-bold">
            {stats ? stats.totalRevenueStars.toLocaleString() : '—'}
          </p>
          <p className="text-[10px]" style={{ color: 'var(--lg-text-muted)' }}>Stars</p>
        </LiquidGlassCard>

        <LiquidGlassCard className="p-2.5 text-center">
          <Package className="h-3.5 w-3.5 mx-auto text-sky-600 mb-1" />
          <p className="text-[15px] font-bold">{stats?.totalOrders ?? '—'}</p>
          <p className="text-[10px]" style={{ color: 'var(--lg-text-muted)' }}>Orders</p>
        </LiquidGlassCard>

        <LiquidGlassCard className="p-2.5 text-center">
          <Activity className="h-3.5 w-3.5 mx-auto text-slate-500 mb-1" />
          <p className="text-[15px] font-bold">{productList.length}</p>
          <p className="text-[10px]" style={{ color: 'var(--lg-text-muted)' }}>Products</p>
        </LiquidGlassCard>
      </div>

      {/* Sub-navigation */}
      <div
        className="rounded-full p-1 grid grid-cols-3 gap-1"
        style={{ background: 'var(--lg-seg-bg)', border: '1px solid var(--lg-border)' }}
      >
        <button
          type="button"
          onClick={() => {
            haptics.selection();
            setAdminTab('products');
          }}
          className="rounded-full py-2 text-[11.5px] font-semibold transition-all"
          style={{
            background: adminTab === 'products' ? 'var(--lg-seg-active)' : 'transparent',
            color: adminTab === 'products' ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
          }}
        >
          Products
        </button>
        <button
          type="button"
          onClick={() => {
            haptics.selection();
            setAdminTab('mods');
          }}
          className="rounded-full py-2 text-[11.5px] font-semibold transition-all"
          style={{
            background: adminTab === 'mods' ? 'var(--lg-seg-active)' : 'transparent',
            color: adminTab === 'mods' ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
          }}
        >
          App Mods
        </button>
        <button
          type="button"
          onClick={() => {
            haptics.selection();
            setAdminTab('certs');
          }}
          className="rounded-full py-2 text-[11.5px] font-semibold transition-all"
          style={{
            background: adminTab === 'certs' ? 'var(--lg-seg-active)' : 'transparent',
            color: adminTab === 'certs' ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
          }}
        >
          Certs &amp; Promos
        </button>
      </div>

      {adminTab === 'mods' && <AdminPatcherPanel />}

      {adminTab === 'products' && (
        <div className="space-y-3.5">
          {/* Create Store Product Card */}
          <LiquidGlassCard elevated className="p-4">
            <form onSubmit={handleCreateProduct} className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <PlusCircle className="h-4 w-4 text-[#007AFF]" />
                  <h3 className="text-[14px] font-bold">Create Product</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setPriceStars('0')}
                  className="rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold"
                  style={{
                    background: priceStars === '0' ? 'var(--lg-pill-active)' : 'var(--lg-surface-subtle)',
                    border: `1px solid ${priceStars === '0' ? 'var(--lg-accent-solid)' : 'var(--lg-border)'}`,
                  }}
                >
                  Free (0 Stars)
                </button>
              </div>

              {/* Image Upload OR 3,400+ Platform Logos Picker */}
              <div className="flex items-center gap-3">
                <input
                  ref={productImageRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void handlePickProductImage(f);
                  }}
                />
                <div
                  className="h-14 w-14 rounded-[16px] flex items-center justify-center shrink-0 overflow-hidden"
                  style={{ background: 'var(--lg-input-bg)', border: '1px solid var(--lg-border-strong)' }}
                >
                  {iconDataUrl || iconUrlInput.startsWith('https://') ? (
                    <img
                      src={iconDataUrl || iconUrlInput}
                      alt="Product logo"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <ImagePlus className="h-5 w-5" style={{ color: 'var(--lg-text-muted)' }} />
                  )}
                </div>

                <div className="flex-1 min-w-0 space-y-1.5">
                  <input
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Product Title (e.g. Xbox Game Pass 1M)"
                    className="liquid-input w-full rounded-[12px] px-3 py-2 text-[12.5px]"
                  />
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => productImageRef.current?.click()}
                      className="flex-1 rounded-[10px] py-1.5 px-2 text-[11px] font-semibold inline-flex items-center justify-center gap-1"
                      style={{
                        background: 'var(--lg-btn-sec-bg)',
                        border: '1px solid var(--lg-btn-sec-border)',
                        color: 'var(--lg-btn-sec-text)',
                      }}
                    >
                      <ImagePlus className="h-3 w-3 text-[#007AFF]" />
                      Upload Image
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        haptics.impact('light');
                        setShowIconPicker(true);
                      }}
                      className="flex-1 rounded-[10px] py-1.5 px-2 text-[11px] font-semibold inline-flex items-center justify-center gap-1 text-white bg-[#007AFF]"
                    >
                      <Grid2x2 className="h-3 w-3" />
                      3,400+ Logos
                    </button>
                    {(iconDataUrl || iconUrlInput) && (
                      <button
                        type="button"
                        aria-label="Clear icon"
                        onClick={() => {
                          setIconDataUrl(null);
                          setIconUrlInput('');
                        }}
                        className="h-7 w-7 rounded-full flex items-center justify-center text-rose-500 shrink-0"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ProductCategory)}
                  className="liquid-input rounded-[12px] px-2.5 py-2 text-[12px]"
                >
                  <option value="software" className="bg-slate-900 text-white">Apps / Tools</option>
                  <option value="gaming" className="bg-slate-900 text-white">Gaming</option>
                  <option value="subscription" className="bg-slate-900 text-white">Subscription</option>
                  <option value="gift_card" className="bg-slate-900 text-white">Gift Card</option>
                  <option value="ios_cert" className="bg-slate-900 text-white">iOS Cert</option>
                </select>

                <input
                  type="number"
                  min={0}
                  value={priceStars}
                  onChange={(e) => setPriceStars(e.target.value)}
                  placeholder="Stars (0=Free)"
                  className="liquid-input rounded-[12px] px-3 py-2 text-[12px]"
                />

                <input
                  type="text"
                  value={subtitle}
                  onChange={(e) => setSubtitle(e.target.value)}
                  placeholder="Short tag"
                  className="liquid-input rounded-[12px] px-3 py-2 text-[12px]"
                />
              </div>

              <textarea
                rows={2}
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Product description..."
                className="liquid-input w-full rounded-[12px] px-3 py-2 text-[12px]"
              />

              {/* Product Source Selector: Codes | IPA App | File | Document */}
              <div className="space-y-2 pt-0.5">
                <p
                  className="text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--lg-text-muted)' }}
                >
                  Product Source
                </p>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { id: 'codes', label: 'Codes', icon: KeyRound },
                      { id: 'ipa_app', label: 'IPA App', icon: FileArchive },
                      { id: 'file', label: 'File', icon: UploadCloud },
                      { id: 'document', label: 'Document', icon: FileText },
                    ] as const
                  ).map((st) => {
                    const Icon = st.icon;
                    const active = sourceType === st.id;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => {
                          haptics.selection();
                          setSourceType(st.id);
                        }}
                        className="rounded-[12px] py-2 px-1 flex flex-col items-center gap-1 text-[10.5px] font-semibold border transition-colors"
                        style={{
                          background: active ? 'var(--lg-pill-active)' : 'var(--lg-surface-subtle)',
                          borderColor: active ? 'var(--lg-accent-solid)' : 'var(--lg-border)',
                        }}
                      >
                        <Icon className={`h-3.5 w-3.5 ${active ? 'text-[#007AFF]' : ''}`} />
                        <span>{st.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* SOURCE 1: CODES (Smart Code Splitter) */}
              {sourceType === 'codes' && (
                <div
                  className="rounded-[14px] p-3 space-y-2"
                  style={{ background: 'var(--lg-surface-subtle)', border: '1px solid var(--lg-border)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold">Smart Code Separator</span>
                    <span
                      className="rounded-full px-2 py-0.5 text-[10px] font-bold"
                      style={{
                        background: 'var(--lg-pill-active)',
                        border: '1px solid var(--lg-border)',
                        color: 'var(--lg-accent)',
                      }}
                    >
                      {parsedInitialCodes.codes.length} codes
                      {parsedInitialCodes.duplicatesRemoved > 0
                        ? ` • -${parsedInitialCodes.duplicatesRemoved} dup`
                        : ''}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={codeSplitMode}
                      onChange={(e) => setCodeSplitMode(e.target.value as CodeSplitMode)}
                      className="liquid-input rounded-[10px] px-2.5 py-1.5 text-[11px]"
                    >
                      <option value="auto" className="bg-slate-900 text-white">Auto Detect</option>
                      <option value="template" className="bg-slate-900 text-white">Match Format Example</option>
                      <option value="brackets" className="bg-slate-900 text-white">Inside [code] / (code)</option>
                      <option value="lines" className="bg-slate-900 text-white">1 Code per Line</option>
                      <option value="comma" className="bg-slate-900 text-white">Comma / Pipe (, ; |)</option>
                    </select>
                    <input
                      type="text"
                      value={codeSampleInput}
                      onChange={(e) => setCodeSampleInput(e.target.value)}
                      placeholder="Format e.g. XXXXX-XXXXX"
                      className="liquid-input rounded-[10px] px-2.5 py-1.5 font-mono text-[11px]"
                    />
                  </div>

                  <textarea
                    rows={3}
                    value={initialKeysText}
                    onChange={(e) => setInitialKeysText(e.target.value)}
                    placeholder="Paste 100 or 1,000 codes (wrap first code in [ABCDE-12345] or paste 1 per line)..."
                    className="liquid-input w-full rounded-[12px] p-2.5 font-mono text-[11.5px]"
                  />

                  {parsedInitialCodes.codes.length > 0 && (
                    <div className="space-y-1 text-[10.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                      <p className="font-medium">
                        Preview ({parsedInitialCodes.methodUsed}):
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {parsedInitialCodes.codes.slice(0, 3).map((c, idx) => (
                          <span
                            key={`${c}-${idx}`}
                            className="rounded-md px-1.5 py-0.5 font-mono text-[10px] truncate max-w-[140px]"
                            style={{ background: 'var(--lg-input-bg)', border: '1px solid var(--lg-border)' }}
                          >
                            #{idx + 1} {c}
                          </span>
                        ))}
                        {parsedInitialCodes.codes.length > 3 && (
                          <span className="px-1 py-0.5 text-[10px]">
                            +{parsedInitialCodes.codes.length - 3} more
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* SOURCE 2: IPA APP (Direct Upload + 2 Delivery Rules) */}
              {sourceType === 'ipa_app' && (
                <div
                  className="rounded-[14px] p-3 space-y-2.5"
                  style={{ background: 'var(--lg-surface-subtle)', border: '1px solid var(--lg-border)' }}
                >
                  <input
                    ref={productIpaFileRef}
                    type="file"
                    accept=".ipa,application/octet-stream"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void handlePickIpaFile(f);
                    }}
                  />

                  <button
                    type="button"
                    onClick={() => productIpaFileRef.current?.click()}
                    className="w-full rounded-[12px] p-3 border border-dashed flex items-center justify-between gap-2 text-left"
                    style={{
                      background: 'var(--lg-input-bg)',
                      borderColor: selectedIpaFile ? 'var(--lg-accent-solid)' : 'var(--lg-border-strong)',
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileArchive className="h-5 w-5 text-[#007AFF] shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[12px] font-semibold truncate">
                          {selectedIpaFile ? selectedIpaFile.name : 'Upload .IPA File (Required)'}
                        </p>
                        <p className="text-[10.5px]" style={{ color: 'var(--lg-text-muted)' }}>
                          {selectedIpaFile
                            ? `${formatBytes(selectedIpaFile.size)} • Ready to upload`
                            : 'Max 250 MB • Auto-reads Version & Bundle ID'}
                        </p>
                      </div>
                    </div>
                    <span className="rounded-full px-2.5 py-1 text-[10.5px] font-semibold text-white bg-[#007AFF] shrink-0">
                      {selectedIpaFile ? 'Change' : 'Choose'}
                    </span>
                  </button>

                  {/* 2 Delivery Rules for Buyers */}
                  <div className="space-y-1">
                    <p className="text-[10.5px] font-semibold" style={{ color: 'var(--lg-text-secondary)' }}>
                      Buyer Access Rule
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setIpaDeliveryMode('install_only')}
                        className="rounded-[10px] p-2 text-left border transition-colors"
                        style={{
                          background:
                            ipaDeliveryMode === 'install_only'
                              ? 'var(--lg-pill-active)'
                              : 'var(--lg-input-bg)',
                          borderColor:
                            ipaDeliveryMode === 'install_only'
                              ? 'var(--lg-accent-solid)'
                              : 'var(--lg-border)',
                        }}
                      >
                        <p className="text-[11px] font-bold flex items-center gap-1">
                          <Lock className="h-3 w-3 text-[#007AFF]" />
                          Install Only
                        </p>
                        <p className="text-[10px] mt-0.5" style={{ color: 'var(--lg-text-muted)' }}>
                          Install via A7 Pass; hides .ipa file
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => setIpaDeliveryMode('install_and_file')}
                        className="rounded-[10px] p-2 text-left border transition-colors"
                        style={{
                          background:
                            ipaDeliveryMode === 'install_and_file'
                              ? 'var(--lg-pill-active)'
                              : 'var(--lg-input-bg)',
                          borderColor:
                            ipaDeliveryMode === 'install_and_file'
                              ? 'var(--lg-accent-solid)'
                              : 'var(--lg-border)',
                        }}
                      >
                        <p className="text-[11px] font-bold flex items-center gap-1">
                          <UploadCloud className="h-3 w-3 text-[#007AFF]" />
                          Install + File
                        </p>
                        <p className="text-[10px] mt-0.5" style={{ color: 'var(--lg-text-muted)' }}>
                          Install &amp; download raw .ipa
                        </p>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={ipaVersion}
                      onChange={(e) => setIpaVersion(e.target.value)}
                      placeholder="Version (e.g. 2.1)"
                      className="liquid-input rounded-[10px] px-2.5 py-1.5 text-[11.5px]"
                    />
                    <input
                      type="text"
                      value={ipaBundleId}
                      onChange={(e) => setIpaBundleId(e.target.value)}
                      placeholder="Bundle ID"
                      className="liquid-input rounded-[10px] px-2.5 py-1.5 text-[11.5px]"
                    />
                  </div>
                </div>
              )}

              {/* SOURCE 3: ANY FILE TYPE (PDF, ZIP, etc., Max 50 MB) */}
              {sourceType === 'file' && (
                <div
                  className="rounded-[14px] p-3 space-y-2.5"
                  style={{ background: 'var(--lg-surface-subtle)', border: '1px solid var(--lg-border)' }}
                >
                  <input
                    ref={productAnyFileRef}
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) handlePickAnyFile(f);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => productAnyFileRef.current?.click()}
                    className="w-full rounded-[12px] p-3 border border-dashed flex items-center justify-between gap-2 text-left"
                    style={{
                      background: 'var(--lg-input-bg)',
                      borderColor: selectedAnyFile ? 'var(--lg-accent-solid)' : 'var(--lg-border-strong)',
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <UploadCloud className="h-5 w-5 text-[#007AFF] shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[12px] font-semibold truncate">
                          {selectedAnyFile ? selectedAnyFile.name : 'Upload Any File (.pdf, .zip, ...)'}
                        </p>
                        <p className="text-[10.5px]" style={{ color: 'var(--lg-text-muted)' }}>
                          {selectedAnyFile
                            ? `${formatBytes(selectedAnyFile.size)} • Ready to upload`
                            : 'Any file format • Max 50 MB'}
                        </p>
                      </div>
                    </div>
                    <span className="rounded-full px-2.5 py-1 text-[10.5px] font-semibold text-white bg-[#007AFF] shrink-0">
                      {selectedAnyFile ? 'Change' : 'Choose'}
                    </span>
                  </button>

                  {botFiles.length > 0 && (
                    <select
                      value={selectedBotFileId}
                      onChange={(e) => setSelectedBotFileId(e.target.value)}
                      className="liquid-input w-full rounded-[10px] px-2.5 py-1.5 text-[11px]"
                    >
                      <option value="" className="bg-slate-900 text-white">
                        Or pick from Telegram Bot Vault ({botFiles.length})...
                      </option>
                      {botFiles.map((bf) => (
                        <option key={bf.fileId} value={bf.fileId} className="bg-slate-900 text-white">
                          {bf.fileName} ({formatBytes(bf.fileSize)})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              {/* SOURCE 4: DOCUMENT (Text / Links + Optional File Attachment) */}
              {sourceType === 'document' && (
                <div
                  className="rounded-[14px] p-3 space-y-2"
                  style={{ background: 'var(--lg-surface-subtle)', border: '1px solid var(--lg-border)' }}
                >
                  <textarea
                    rows={3}
                    value={documentText}
                    onChange={(e) => setDocumentText(e.target.value)}
                    placeholder="Paste document text, guide, links, or notes..."
                    className="liquid-input w-full rounded-[12px] p-2.5 font-mono text-[11.5px]"
                  />
                  <input
                    ref={productAnyFileRef}
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) handlePickAnyFile(f);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => productAnyFileRef.current?.click()}
                    className="w-full rounded-[10px] py-1.5 px-3 text-[11px] font-semibold flex items-center justify-between"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    <span className="truncate">
                      {selectedAnyFile
                        ? `Attached: ${selectedAnyFile.name} (${formatBytes(selectedAnyFile.size)})`
                        : 'Optional: Attach document file (max 50 MB)'}
                    </span>
                    <UploadCloud className="h-3.5 w-3.5 text-[#007AFF] shrink-0" />
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={deliveryNote}
                  onChange={(e) => setDeliveryNote(e.target.value)}
                  placeholder="Buyer note (optional)"
                  className="liquid-input rounded-[12px] px-3 py-2 text-[11.5px]"
                />
                <input
                  type="text"
                  value={featuresText}
                  onChange={(e) => setFeaturesText(e.target.value)}
                  placeholder="Features (comma separated)"
                  className="liquid-input rounded-[12px] px-3 py-2 text-[11.5px]"
                />
              </div>

              {uploadProgressPct !== null && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] font-semibold">
                    <span>Uploading file...</span>
                    <span>{uploadProgressPct}%</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full overflow-hidden bg-slate-400/20">
                    <div
                      className="h-full rounded-full bg-[#007AFF] transition-all duration-200"
                      style={{ width: `${Math.max(4, Math.min(100, uploadProgressPct))}%` }}
                    />
                  </div>
                </div>
              )}

              <motion.button
                type="submit"
                whileTap={{ scale: 0.97 }}
                transition={LIQUID_SPRING}
                disabled={creatingProduct}
                className="w-full rounded-full py-2.5 text-[13px] font-semibold text-white bg-[#007AFF] shadow-sm disabled:opacity-45"
              >
                {creatingProduct
                  ? uploadProgressPct !== null
                    ? `Uploading ${uploadProgressPct}%...`
                    : 'Publishing...'
                  : 'Publish Product'}
              </motion.button>
            </form>
          </LiquidGlassCard>

          {/* Replenish Codes Stock with Smart Splitter */}
          {stockProducts.length > 0 && (
            <LiquidGlassCard className="p-4">
              <form onSubmit={handleBulkImport} className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-[#007AFF]" />
                    <h3 className="text-[13.5px] font-bold">Add Codes Stock</h3>
                  </div>
                  <span
                    className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                    style={{ background: 'var(--lg-surface-subtle)', border: '1px solid var(--lg-border)' }}
                  >
                    {parsedReplenishCodes.codes.length} detected
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={selectedProductId}
                    onChange={(e) => setSelectedProductId(Number(e.target.value))}
                    className="liquid-input col-span-2 rounded-[12px] px-2.5 py-2 text-[12px]"
                  >
                    {stockProducts.map((p) => (
                      <option key={p.id} value={p.id} className="bg-slate-900 text-white">
                        {p.title} ({p.availableStock})
                      </option>
                    ))}
                  </select>
                  <select
                    value={supplierSource}
                    onChange={(e) => setSupplierSource(e.target.value as 'manual' | 'g2g' | 'eneba')}
                    className="liquid-input rounded-[12px] px-2 py-2 text-[12px]"
                  >
                    <option value="manual" className="bg-slate-900 text-white">Manual</option>
                    <option value="g2g" className="bg-slate-900 text-white">G2G</option>
                    <option value="eneba" className="bg-slate-900 text-white">Eneba</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={stockSplitMode}
                    onChange={(e) => setStockSplitMode(e.target.value as CodeSplitMode)}
                    className="liquid-input rounded-[10px] px-2.5 py-1.5 text-[11px]"
                  >
                    <option value="auto" className="bg-slate-900 text-white">Auto Detect</option>
                    <option value="template" className="bg-slate-900 text-white">Match Example</option>
                    <option value="brackets" className="bg-slate-900 text-white">Inside [code]</option>
                    <option value="lines" className="bg-slate-900 text-white">1 per Line</option>
                    <option value="comma" className="bg-slate-900 text-white">Comma / Pipe</option>
                  </select>
                  <input
                    type="text"
                    value={stockSampleInput}
                    onChange={(e) => setStockSampleInput(e.target.value)}
                    placeholder="Format e.g. XXXXX-XXXXX"
                    className="liquid-input rounded-[10px] px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>

                <textarea
                  rows={3}
                  value={rawKeysText}
                  onChange={(e) => setRawKeysText(e.target.value)}
                  placeholder="Paste codes (100 or 1,000+) — auto-separated & SHA-256 deduplicated..."
                  className="liquid-input w-full rounded-[12px] p-2.5 font-mono text-[11.5px]"
                />

                <motion.button
                  type="submit"
                  whileTap={{ scale: 0.97 }}
                  transition={LIQUID_SPRING}
                  disabled={importing || parsedReplenishCodes.codes.length === 0}
                  className="w-full rounded-full py-2 text-[12.5px] font-semibold text-white bg-[#007AFF] flex items-center justify-center gap-1.5 disabled:opacity-45"
                >
                  <Database className="h-3.5 w-3.5" />
                  <span>
                    {importing
                      ? 'Importing...'
                      : `Import ${parsedReplenishCodes.codes.length} Codes`}
                  </span>
                </motion.button>
              </form>
            </LiquidGlassCard>
          )}

          {/* Product Inventory List */}
          {productList.length > 0 && (
            <LiquidGlassCard className="p-4 space-y-2.5">
              <h3 className="text-[13.5px] font-bold">Store Catalog ({productList.length})</h3>
              <div className="space-y-2">
                {productList.map((p) => (
                  <div
                    key={p.id}
                    className="rounded-[14px] p-2.5 flex items-center justify-between gap-2"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border)',
                      opacity: p.isActive ? 1 : 0.6,
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {p.iconUrl ? (
                        <img
                          src={p.iconUrl}
                          alt={p.title}
                          className="h-9 w-9 rounded-[10px] object-cover shrink-0 shadow-sm"
                        />
                      ) : (
                        <div className="h-9 w-9 rounded-[10px] bg-sky-500/12 flex items-center justify-center shrink-0">
                          <Package className="h-4 w-4 text-[#007AFF]" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-[12.5px] font-semibold truncate">{p.title}</p>
                        {editingPriceId === p.id ? (
                          <div className="flex items-center gap-1 mt-1">
                            <input
                              type="number"
                              min={0}
                              value={editingPriceVal}
                              onChange={(e) => setEditingPriceVal(e.target.value)}
                              className="liquid-input w-20 rounded-lg px-2 py-0.5 text-[11px]"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveEditedPrice(p.id)}
                              className="h-6 w-6 rounded-full bg-[#007AFF] text-white flex items-center justify-center"
                            >
                              <Check className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingPriceId(null)}
                              className="h-6 w-6 rounded-full bg-slate-500/20 flex items-center justify-center"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPriceId(p.id);
                              setEditingPriceVal(String(p.priceStars));
                            }}
                            className="text-[10.5px] text-left hover:underline"
                            style={{ color: 'var(--lg-text-secondary)' }}
                          >
                            {p.priceStars === 0 ? 'Free' : `${p.priceStars} Stars`} •{' '}
                            {p.metadata?.sourceType || p.fulfillmentType} •{' '}
                            {p.fulfillmentType === 'local_stock' ? `${p.availableStock} left` : 'Active'}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        aria-label={p.isActive ? 'Hide product' : 'Show product'}
                        onClick={() => void handleToggleProductActive(p)}
                        className="h-7 w-7 rounded-full flex items-center justify-center"
                        style={{ color: p.isActive ? '#007AFF' : 'var(--lg-text-muted)' }}
                      >
                        {p.isActive ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${p.title}`}
                        onClick={() => void handleDeleteProduct(p.id, p.title)}
                        className="h-7 w-7 rounded-full flex items-center justify-center text-rose-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </LiquidGlassCard>
          )}
        </div>
      )}

      {adminTab === 'certs' && (
        <div className="space-y-3.5">
          {/* Assign Certificate */}
          <LiquidGlassCard elevated className="p-4">
            <form onSubmit={handleAssignCert} className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Award className="h-4 w-4 text-[#007AFF]" />
                  <h3 className="text-[14px] font-semibold">Assign Certificate</h3>
                </div>
                {user && (
                  <button
                    type="button"
                    onClick={() => {
                      haptics.selection();
                      setTargetTgId(String(user.telegramId));
                    }}
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10.5px] font-semibold"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    <UserCheck className="h-3 w-3 text-[#007AFF]" />
                    Myself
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
                  className="liquid-input col-span-2 rounded-[12px] px-3 py-2 text-[12px]"
                />
                <select
                  value={certTier}
                  onChange={(e) => setCertTier(e.target.value as 'vip' | 'basic')}
                  className="liquid-input rounded-[12px] px-2.5 py-2 text-[12px]"
                >
                  <option value="vip" className="bg-slate-900 text-white">VIP (1Y)</option>
                  <option value="basic" className="bg-slate-900 text-white">Basic</option>
                </select>
              </div>

              <input
                type="text"
                value={certLabel}
                onChange={(e) => setCertLabel(e.target.value)}
                placeholder="Certificate Label"
                className="liquid-input w-full rounded-[12px] px-3 py-2 text-[12px]"
              />

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => assignP12Ref.current?.click()}
                  className="liquid-input rounded-[12px] p-2.5 text-left flex items-center gap-2"
                >
                  <FileKey2 className="h-4 w-4 text-[#007AFF] shrink-0" />
                  <span className="text-[11.5px] truncate">{assignP12File ? assignP12File.name : 'Select .p12'}</span>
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
                  className="liquid-input rounded-[12px] p-2.5 text-left flex items-center gap-2"
                >
                  <ShieldCheck className="h-4 w-4 text-sky-600 shrink-0" />
                  <span className="text-[11.5px] truncate">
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
                placeholder=".p12 password"
                className="liquid-input w-full rounded-[12px] px-3 py-2 text-[12px]"
              />

              <motion.button
                type="submit"
                whileTap={{ scale: 0.97 }}
                transition={LIQUID_SPRING}
                disabled={assigningCert}
                className="w-full rounded-full py-2.5 text-[12.5px] font-semibold text-white bg-[#007AFF] disabled:opacity-45"
              >
                {assigningCert ? 'Encrypting & Uploading...' : 'Assign Certificate'}
              </motion.button>
            </form>
          </LiquidGlassCard>

          {/* Cert Orders Queue */}
          {certOrders.length > 0 && (
            <LiquidGlassCard className="p-4 space-y-2.5">
              <h3 className="text-[13.5px] font-semibold">Cert Orders ({certOrders.length})</h3>
              <div className="space-y-2">
                {certOrders.slice(0, 8).map((ord) => (
                  <div
                    key={ord.id}
                    className="rounded-[12px] px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                    style={{ background: 'var(--lg-surface-subtle)', border: '1px solid var(--lg-border)' }}
                  >
                    <div className="min-w-0">
                      <p className="font-mono font-semibold truncate">{ord.orderCode} • {ord.tier.toUpperCase()}</p>
                      <p className="truncate" style={{ color: 'var(--lg-text-muted)' }}>
                        UDID {ord.udid.slice(0, 10)}... • {ord.status}
                      </p>
                    </div>
                    {ord.status !== 'issued' && (
                      <button
                        type="button"
                        disabled={retryingOrderId === ord.id}
                        onClick={() => void handleRetryCertOrder(ord.id)}
                        className="rounded-full px-2.5 py-1 font-semibold text-white bg-[#007AFF] shrink-0"
                      >
                        {retryingOrderId === ord.id ? '...' : 'Retry'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </LiquidGlassCard>
          )}

          {/* Promo Codes & Referrals */}
          <LiquidGlassCard className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Tag className="h-4 w-4 text-[#007AFF]" />
                <h3 className="text-[13.5px] font-semibold">Promos &amp; Referrals</h3>
              </div>
              <span className="text-[10.5px] font-semibold" style={{ color: 'var(--lg-text-secondary)' }}>
                {referralSummary.totalQualified} qualified
              </span>
            </div>

            <div className="flex items-center gap-2">
              <Ticket className="h-4 w-4 text-[#007AFF] shrink-0" />
              <span className="text-[11.5px] flex-1" style={{ color: 'var(--lg-text-secondary)' }}>
                Free cert goal (iPhones)
              </span>
              <input
                type="number"
                min={1}
                value={refThresholdInput}
                onChange={(e) => setRefThresholdInput(e.target.value)}
                className="liquid-input w-16 rounded-full px-2.5 py-1 text-center text-[12px]"
              />
              <button
                type="button"
                disabled={savingThreshold}
                onClick={() => void handleSaveRefThreshold()}
                className="rounded-full px-3 py-1 text-[11px] font-semibold text-white bg-[#007AFF]"
              >
                {savingThreshold ? '...' : 'Save'}
              </button>
            </div>

            <form onSubmit={handleCreatePromo} className="space-y-2">
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  required
                  value={promoCodeInput}
                  onChange={(e) => setPromoCodeInput(e.target.value.toUpperCase())}
                  placeholder="A7VIP20"
                  className="liquid-input col-span-2 rounded-[12px] px-3 py-2 text-[12px] font-mono uppercase"
                />
                <select
                  value={promoType}
                  onChange={(e) => setPromoType(e.target.value as 'percent' | 'fixed_stars')}
                  className="liquid-input rounded-[12px] px-2 py-2 text-[11.5px]"
                >
                  <option value="percent" className="bg-slate-900 text-white">% Off</option>
                  <option value="fixed_stars" className="bg-slate-900 text-white">-Stars</option>
                </select>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                <input type="number" min={1} value={promoValue} onChange={(e) => setPromoValue(e.target.value)} placeholder="Val" className="liquid-input rounded-[10px] px-2 py-1.5 text-[11px]" />
                <input type="number" min={1} value={promoMaxUses} onChange={(e) => setPromoMaxUses(e.target.value)} placeholder="Uses" className="liquid-input rounded-[10px] px-2 py-1.5 text-[11px]" />
                <input type="number" min={0} value={promoMinStars} onChange={(e) => setPromoMinStars(e.target.value)} placeholder="Min" className="liquid-input rounded-[10px] px-2 py-1.5 text-[11px]" />
                <input type="number" min={1} value={promoExpiresDays} onChange={(e) => setPromoExpiresDays(e.target.value)} placeholder="Days" className="liquid-input rounded-[10px] px-2 py-1.5 text-[11px]" />
              </div>
              <select
                value={promoCategory}
                onChange={(e) => setPromoCategory(e.target.value as ProductCategory | '')}
                className="liquid-input w-full rounded-[10px] px-2.5 py-1.5 text-[11px]"
              >
                <option value="" className="bg-slate-900 text-white">All Categories</option>
                <option value="ios_cert" className="bg-slate-900 text-white">iOS Certs</option>
                <option value="software" className="bg-slate-900 text-white">Apps / Tools</option>
                <option value="gaming" className="bg-slate-900 text-white">Gaming</option>
              </select>
              <button
                type="submit"
                disabled={creatingPromo}
                className="w-full rounded-full py-2 text-[12px] font-semibold text-white bg-[#007AFF]"
              >
                {creatingPromo ? 'Creating...' : 'Create Promo'}
              </button>
            </form>

            {promos.length > 0 && (
              <div className="space-y-1.5">
                {promos.map((pr) => (
                  <div
                    key={pr.id}
                    className="rounded-[10px] px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                    style={{ background: 'var(--lg-surface-subtle)' }}
                  >
                    <span className="font-mono font-bold truncate">
                      {pr.code} ({pr.discountType === 'percent' ? `${pr.discountValue}%` : `-${pr.discountValue} Stars`})
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button type="button" onClick={() => void handleTogglePromo(pr.id)} className="px-2 py-0.5 rounded-full text-[10px] bg-slate-500/15">
                        {pr.isActive ? 'ON' : 'OFF'}
                      </button>
                      <button type="button" onClick={() => void handleDeletePromo(pr.id, pr.code)} className="text-rose-500 p-1">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {topReferrers.length > 0 && (
              <div className="space-y-1 pt-1 border-t border-slate-400/15 text-[11px]">
                {topReferrers.slice(0, 3).map((ref) => (
                  <div key={ref.telegramId} className="flex justify-between">
                    <span className="truncate">{ref.firstName}</span>
                    <span className="font-semibold text-[#007AFF]">{ref.qualifiedCount} ok</span>
                  </div>
                ))}
              </div>
            )}
          </LiquidGlassCard>

          {/* Collapsible Wholesale Cert Suppliers */}
          <LiquidGlassCard className="p-4 space-y-2.5">
            <button
              type="button"
              onClick={() => setShowSuppliersForm((v) => !v)}
              className="w-full flex items-center justify-between text-[13px] font-semibold"
            >
              <span className="inline-flex items-center gap-2">
                <Server className="h-4 w-4 text-[#007AFF]" />
                Wholesale Cert Suppliers ({certSuppliers.length})
              </span>
              <span className="text-[11px] text-[#007AFF]">{showSuppliersForm ? 'Hide' : 'Manage'}</span>
            </button>

            {showSuppliersForm && (
              <div className="space-y-2.5 pt-1">
                <form onSubmit={handleAddSupplier} className="space-y-2">
                  <div className="grid grid-cols-3 gap-2">
                    <input type="text" required value={supName} onChange={(e) => setSupName(e.target.value)} placeholder="Name" className="liquid-input col-span-2 rounded-[10px] px-2.5 py-1.5 text-[11.5px]" />
                    <select value={supAdapter} onChange={(e) => setSupAdapter(e.target.value as 'generic_rest' | 'apple_asc_p8')} className="liquid-input rounded-[10px] px-2 py-1.5 text-[11px]">
                      <option value="generic_rest" className="bg-slate-900 text-white">REST</option>
                      <option value="apple_asc_p8" className="bg-slate-900 text-white">Apple .p8</option>
                    </select>
                  </div>
                  <input type="url" required value={supUrl} onChange={(e) => setSupUrl(e.target.value)} placeholder="https://api..." className="liquid-input w-full rounded-[10px] px-2.5 py-1.5 text-[11.5px]" />
                  <div className="grid grid-cols-3 gap-2">
                    <input type="password" required value={supApiKey} onChange={(e) => setSupApiKey(e.target.value)} placeholder="API Key" className="liquid-input col-span-2 rounded-[10px] px-2.5 py-1.5 text-[11.5px]" />
                    <input type="number" min={1} value={supPriority} onChange={(e) => setSupPriority(e.target.value)} placeholder="Priority" className="liquid-input rounded-[10px] px-2.5 py-1.5 text-[11.5px]" />
                  </div>
                  <button type="submit" disabled={savingSupplier} className="w-full rounded-full py-2 text-[12px] font-semibold text-white bg-[#007AFF]">
                    {savingSupplier ? 'Saving...' : 'Add Supplier'}
                  </button>
                </form>

                {certSuppliers.map((sup) => (
                  <div key={sup.id} className="rounded-[10px] p-2 flex items-center justify-between gap-2 text-[11px]" style={{ background: 'var(--lg-surface-subtle)' }}>
                    <span className="truncate font-semibold">{sup.name} (#{sup.priority})</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button type="button" onClick={() => void handleTestSupplier(sup.id)} className="px-2 py-0.5 rounded bg-slate-500/15">
                        {testingSupId === sup.id ? '...' : 'Test'}
                      </button>
                      <button type="button" onClick={() => void handleToggleSupplier(sup.id)} className="px-2 py-0.5 rounded bg-slate-500/15">
                        {sup.isActive ? 'ON' : 'OFF'}
                      </button>
                      <button type="button" onClick={() => void handleDeleteSupplier(sup.id)} className="text-rose-500 p-1">
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </LiquidGlassCard>
        </div>
      )}

      {/* 3,400+ Official Platform Logos Picker Modal */}
      <PlatformIconPicker
        open={showIconPicker}
        onClose={() => setShowIconPicker(false)}
        onSelect={(dataUrl, platformTitle) => {
          setIconDataUrl(dataUrl);
          setIconUrlInput('');
          if (!title.trim()) setTitle(platformTitle);
          showToast('success', `Selected ${platformTitle} logo.`);
        }}
        onError={(msg) => showToast('error', msg)}
      />
    </div>
  );
}
