import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  AppWindow,
  Check,
  CheckCircle2,
  ChevronDown,
  Cloud,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileArchive,
  FileKey2,
  Gift,
  Globe,
  ImagePlus,
  Layers,
  Lock,
  Rocket,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Store,
  Terminal,
  Trash2,
  UploadCloud,
  X,
  XCircle,
} from 'lucide-react';
import type {
  BootstrapApp,
  CertSource,
  CuratedRepo,
  OcspCheckResult,
  ParsedIpaInfo,
  RepoApp,
} from '../types/domain';
import { LiquidGlassCard, LIQUID_SPRING } from '../components/LiquidGlassCard';
import { parseIosBuildInfo } from '../lib/iosVersion';
import { inspectIpaFile } from '../lib/ipaInspector';
import { uploadFileToPresignedUrl } from '../lib/presignedUpload';
import { callServerless, ServerlessEndpointError } from '../lib/serverlessClient';
import { bindTelegramBackButton, haptics, openExternalSafariLink } from '../lib/telegram';
import { useAppStore } from '../store/useAppStore';

const MAX_CLOUD_IPA_BYTES = 200 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (!bytes) return 'Cloud Stream';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function fileToBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function SignerView() {
  const user = useAppStore((s) => s.user);
  const signingJobs = useAppStore((s) => s.signingJobs);
  const vaultCerts = useAppStore((s) => s.vaultCerts);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setSelectedCategory = useAppStore((s) => s.setSelectedCategory);
  const setInviteSheetOpen = useAppStore((s) => s.setInviteSheetOpen);
  const referralThreshold = useAppStore((s) => s.referralThreshold);
  const refreshSigningJobs = useAppStore((s) => s.refreshSigningJobs);
  const refreshVaultCerts = useAppStore((s) => s.refreshVaultCerts);
  const showToast = useAppStore((s) => s.showToast);

  const ipaInputRef = useRef<HTMLInputElement | null>(null);
  const p12InputRef = useRef<HTMLInputElement | null>(null);
  const provInputRef = useRef<HTMLInputElement | null>(null);
  const tweakInputRef = useRef<HTMLInputElement | null>(null);
  const iconInputRef = useRef<HTMLInputElement | null>(null);
  const ocspP12Ref = useRef<HTMLInputElement | null>(null);
  const ocspProvRef = useRef<HTMLInputElement | null>(null);

  // 3-way IPA Source (`file` | `url` | `repos`)
  const [ipaMode, setIpaMode] = useState<'file' | 'url' | 'repos'>('file');
  const [ipaFile, setIpaFile] = useState<File | null>(null);
  const [ipaInfo, setIpaInfo] = useState<ParsedIpaInfo | null>(null);
  const [inspectingIpa, setInspectingIpa] = useState(false);
  const [directIpaUrl, setDirectIpaUrl] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  // Repo Browser & 1-Tap Bootstrap
  const [a7shopRepoUrl, setA7shopRepoUrl] = useState(
    'https://a7shop-edge-worker.a7flowdzd.workers.dev/repo/a7shop.json'
  );
  const [curatedRepos, setCuratedRepos] = useState<CuratedRepo[]>([]);
  const [bootstrapApps, setBootstrapApps] = useState<BootstrapApp[]>([]);
  const [repoUrlInput, setRepoUrlInput] = useState('');
  const [repoName, setRepoName] = useState<string | null>(null);
  const [repoApps, setRepoApps] = useState<RepoApp[]>([]);
  const [repoSearch, setRepoSearch] = useState('');
  const [loadingRepo, setLoadingRepo] = useState(false);

  // Top-level 2-Mode Switcher: Cloud OTA (1-Year) vs Free (No PC)
  const [signerTab, setSignerTab] = useState<'cloud' | 'free'>('cloud');
  const [a7StoreReady, setA7StoreReady] = useState<boolean>(() => {
    try {
      return localStorage.getItem('a7store_engine_ready') === '1';
    } catch {
      return false;
    }
  });
  const [showA7SetupSheet, setShowA7SetupSheet] = useState(false);
  const [selectedFreeAppName, setSelectedFreeAppName] = useState<string | null>(null);
  const [freeCatalogApps, setFreeCatalogApps] = useState<RepoApp[]>([]);
  const [freeCatalogLoading, setFreeCatalogLoading] = useState(false);
  const [freeSearch, setFreeSearch] = useState('');

  const markA7StoreReady = (ready: boolean) => {
    setA7StoreReady(ready);
    try {
      localStorage.setItem('a7store_engine_ready', ready ? '1' : '0');
    } catch {
      // ignore storage quota errors
    }
  };

  useEffect(() => {
    return bindTelegramBackButton(showA7SetupSheet, () => setShowA7SetupSheet(false));
  }, [showA7SetupSheet]);

  // Auto-detected certificate state + progressive disclosure toggles
  const hasVaultCert = vaultCerts.length > 0;
  const hasManagedCert = user?.certStatus === 'active';
  const hasReadyCert = hasVaultCert || hasManagedCert;

  const [selectedVaultCertId, setSelectedVaultCertId] = useState<number>(vaultCerts[0]?.id ?? 0);
  const [useOwnByoc, setUseOwnByoc] = useState(false);
  const [showCertSwitcher, setShowCertSwitcher] = useState(false);
  const [p12File, setP12File] = useState<File | null>(null);
  const [provFile, setProvFile] = useState<File | null>(null);
  const [p12Password, setP12Password] = useState('');
  const [saveToVault, setSaveToVault] = useState(true);
  const [vaultLabel, setVaultLabel] = useState('');

  // Collapsible sections for effortless UX
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showInspector, setShowInspector] = useState(false);

  // Customization Engine
  const [customAppName, setCustomAppName] = useState('');
  const [customBundleId, setCustomBundleId] = useState('');
  const [tweakFiles, setTweakFiles] = useState<File[]>([]);
  const [customIconFile, setCustomIconFile] = useState<File | null>(null);
  const [signing, setSigning] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [slowEngineHint, setSlowEngineHint] = useState(false);
  const lastPrewarmAtRef = useRef<number>(0);
  const prevJobStatusRef = useRef<Map<string, string>>(new Map());

  // OCSP & Provisioning Inspector state
  const [ocspSource, setOcspSource] = useState<'vault' | 'file'>(hasVaultCert ? 'vault' : 'file');
  const [ocspP12File, setOcspP12File] = useState<File | null>(null);
  const [ocspProvFile, setOcspProvFile] = useState<File | null>(null);
  const [ocspPassword, setOcspPassword] = useState('');
  const [ocspLoading, setOcspLoading] = useState(false);
  const [ocspResult, setOcspResult] = useState<OcspCheckResult | null>(null);

  useEffect(() => {
    if (vaultCerts.length > 0 && !vaultCerts.some((c) => c.id === selectedVaultCertId)) {
      setSelectedVaultCertId(vaultCerts[0].id);
      setOcspSource('vault');
    }
  }, [vaultCerts, selectedVaultCertId]);

  useEffect(() => {
    callServerless('getRepos', {})
      .then((res) => {
        if (res.a7shopRepoUrl) setA7shopRepoUrl(res.a7shopRepoUrl);
        setCuratedRepos(res.repos);
        setBootstrapApps(res.bootstrapApps);
      })
      .catch(() => {});
  }, []);

  const loadFreeCatalog = (url: string) => {
    setFreeCatalogLoading(true);
    callServerless('fetchRepoApps', { repoUrl: url })
      .then((res) => setFreeCatalogApps(res.apps || []))
      .catch(() => {})
      .finally(() => setFreeCatalogLoading(false));
  };

  useEffect(() => {
    if (signerTab === 'free' && freeCatalogApps.length === 0 && !freeCatalogLoading) {
      loadFreeCatalog(a7shopRepoUrl);
    }
  }, [signerTab, a7shopRepoUrl]);

  const filteredFreeApps = useMemo(() => {
    const q = freeSearch.trim().toLowerCase();
    if (!q) return freeCatalogApps;
    return freeCatalogApps.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.bundleId.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q)
    );
  }, [freeCatalogApps, freeSearch]);

  const handleOpenA7StoreApp = (appName?: string) => {
    haptics.impact('medium');
    if (!a7StoreReady) {
      setSelectedFreeAppName(appName || null);
      setShowA7SetupSheet(true);
      return;
    }
    showToast(
      'success',
      appName
        ? `Opening A7Store! Tap "${appName}" on Featured (already pre-loaded).`
        : 'Opening A7Store in a-Shell mini! Type "a7store" or tap your Home Screen Shortcut.'
    );
    openExternalSafariLink('ashellmini://');
  };

  const activeVaultCert = useMemo(
    () => vaultCerts.find((c) => c.id === selectedVaultCertId) ?? vaultCerts[0] ?? null,
    [vaultCerts, selectedVaultCertId]
  );

  const activeCertDisplayName = activeVaultCert
    ? activeVaultCert.label
    : user?.activeCertTier === 'vip'
      ? 'A7SHOP VIP Certificate'
      : 'A7SHOP Developer Certificate';

  const iosInfo = useMemo(() => parseIosBuildInfo(user?.iosVersion), [user?.iosVersion]);
  const edgeOrigin = useMemo(
    () => a7shopRepoUrl.replace(/\/repo\/a7shop\.json$/i, ''),
    [a7shopRepoUrl]
  );

  // Silent Render Free pre-warm ping when entering Cloud OTA (throttled to once per 8 min)
  useEffect(() => {
    if (signerTab !== 'cloud' || !edgeOrigin.startsWith('https://')) return;
    const now = Date.now();
    if (now - lastPrewarmAtRef.current < 8 * 60 * 1000) return;
    lastPrewarmAtRef.current = now;
    fetch(`${edgeOrigin}/engine/ping`, { method: 'GET' }).catch(() => {});
  }, [signerTab, edgeOrigin]);

  // Show a friendly cold-start notice if signing dispatch or OCSP takes > 5 seconds
  useEffect(() => {
    if (!signing && !ocspLoading) {
      setSlowEngineHint(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowEngineHint(true), 5000);
    return () => window.clearTimeout(timer);
  }, [signing, ocspLoading]);

  // Poll every 3s while any Cloud OTA signing job is in-flight (`signing` or `queued`)
  const hasActiveSigningJobs = useMemo(
    () => signingJobs.some((j) => j.status === 'signing' || j.status === 'queued'),
    [signingJobs]
  );

  useEffect(() => {
    if (!hasActiveSigningJobs) return;
    const interval = window.setInterval(() => {
      void refreshSigningJobs();
    }, 3000);
    return () => window.clearInterval(interval);
  }, [hasActiveSigningJobs, refreshSigningJobs]);

  // Notify with haptic + toast the moment an async job flips to `ready` or `failed`
  useEffect(() => {
    const prev = prevJobStatusRef.current;
    for (const job of signingJobs) {
      const prior = prev.get(job.jobUuid);
      if (prior === 'signing' || prior === 'queued') {
        if (job.status === 'ready') {
          haptics.notify('success');
          showToast(
            'success',
            `${job.customAppName || job.originalFilename} is signed & ready! Tap Install OTA.`
          );
        } else if (job.status === 'failed') {
          haptics.notify('error');
          showToast('error', job.errorMessage || 'Cloud signing failed.');
        }
      }
    }
    const next = new Map<string, string>();
    for (const job of signingJobs) {
      next.set(job.jobUuid, job.status);
    }
    prevJobStatusRef.current = next;
  }, [signingJobs, showToast]);
  const freeLoopbackUrl = `${edgeOrigin}/free/loopback.yaml`;
  const freeInstallCmd = `curl -fsSL ${edgeOrigin}/free/install.sh | sh`;

  const copyTextWithToast = (text: string, successMsg: string) => {
    haptics.impact('light');
    navigator.clipboard
      .writeText(text)
      .then(() => showToast('success', successMsg))
      .catch(() => showToast('info', text));
  };

  const filteredRepoApps = useMemo(() => {
    const q = repoSearch.trim().toLowerCase();
    if (!q) return repoApps;
    return repoApps.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.bundleId.toLowerCase().includes(q) ||
        a.developerName.toLowerCase().includes(q)
    );
  }, [repoApps, repoSearch]);

  const handleGoToCertStore = () => {
    haptics.impact('light');
    setSelectedCategory('ios_cert');
    setActiveTab('store');
  };

  const handleFetchRepo = async (explicitUrl?: string) => {
    const clean = (explicitUrl ?? repoUrlInput).trim();
    if (!clean.startsWith('https://')) {
      showToast('error', 'Enter a valid HTTPS AltStore or Feather repository URL.');
      return;
    }
    if (loadingRepo) return;

    haptics.impact('light');
    setRepoUrlInput(clean);
    setLoadingRepo(true);
    try {
      const res = await callServerless('fetchRepoApps', { repoUrl: clean });
      setRepoName(res.repoName);
      setRepoApps(res.apps);
      if (res.apps.length === 0) {
        showToast('info', 'No downloadable .ipa apps found in this repository.');
      }
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Failed to load repository.'
      );
    } finally {
      setLoadingRepo(false);
    }
  };

  const handleSelectIpaFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.ipa')) {
      showToast('error', 'Please select a valid .ipa package.');
      return;
    }
    if (file.size > MAX_CLOUD_IPA_BYTES) {
      haptics.notify('warning');
      showToast(
        'error',
        'File exceeds current 200 MB Cloud OTA limit. Choose a smaller .ipa or use Free (No PC) mode.'
      );
      return;
    }
    haptics.impact('light');
    setIpaFile(file);
    setIpaInfo(null);
    setInspectingIpa(true);

    try {
      const parsed = await inspectIpaFile(file);
      setIpaInfo(parsed);
      if (parsed.displayName) setCustomAppName(parsed.displayName);
      if (parsed.bundleId) setCustomBundleId(parsed.bundleId);
      if (parsed.isEncryptedFairPlay) {
        haptics.notify('warning');
        showToast('error', 'FairPlay encrypted IPA detected — a decrypted IPA is required.');
      }
    } catch {
      // Non-fatal
    } finally {
      setInspectingIpa(false);
    }
  };

  const handleDropIpa = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleSelectIpaFile(file);
  };

  const executeSigningFlow = async (overrideRemote?: {
    url: string;
    appName?: string;
    bundleId?: string;
  }) => {
    const isRemote = Boolean(overrideRemote) || ipaMode === 'url';
    const remoteUrl = overrideRemote?.url || directIpaUrl.trim();

    if (!isRemote && !ipaFile) {
      showToast('error', 'Choose an .ipa file first.');
      return;
    }
    if (isRemote && !remoteUrl.startsWith('https://')) {
      showToast('error', 'Enter a valid direct HTTPS .ipa link.');
      return;
    }

    const signingWithByoc = useOwnByoc || !hasReadyCert;
    if (signingWithByoc && (!p12File || !provFile)) {
      if (!hasReadyCert) {
        showToast(
          'info',
          'You need an iOS signing certificate first. Get a 1-Year Certificate or upload your own .p12.'
        );
      } else {
        showToast('error', 'Select both .p12 and .mobileprovision files to sign.');
      }
      return;
    }

    haptics.impact('medium');
    setSigning(true);
    setUploadPct(null);
    try {
      let resolvedCertSource: CertSource;
      let resolvedVaultCertId: number | undefined;

      if (signingWithByoc && saveToVault && p12File && provFile) {
        const saved = await callServerless('saveUserCertificate', {
          label: vaultLabel.trim() || p12File.name.replace(/\.p12$/i, ''),
          p12Password,
          isDefault: true,
        });
        await Promise.all([
          uploadFileToPresignedUrl(saved.uploadUrls.p12UploadUrl, p12File, {
            contentType: 'application/x-pkcs12',
          }),
          uploadFileToPresignedUrl(saved.uploadUrls.mobileprovisionUploadUrl, provFile, {
            contentType: 'application/octet-stream',
          }),
        ]);
        await refreshVaultCerts();
        resolvedCertSource = 'vault';
        resolvedVaultCertId = saved.certificate.id;
        setUseOwnByoc(false);
        setShowCertSwitcher(false);
      } else if (signingWithByoc) {
        resolvedCertSource = 'byoc';
      } else if (activeVaultCert) {
        resolvedCertSource = 'vault';
        resolvedVaultCertId = activeVaultCert.id;
      } else {
        resolvedCertSource = user?.activeCertTier === 'vip' ? 'managed_vip' : 'managed_basic';
      }

      const res = await callServerless('createSigningJob', {
        ...(isRemote
          ? { sourceIpaUrl: remoteUrl }
          : { filename: ipaFile!.name, fileSizeBytes: ipaFile!.size }),
        certSource: resolvedCertSource,
        vaultCertId: resolvedVaultCertId,
        customAppName: overrideRemote?.appName || customAppName.trim() || undefined,
        customBundleId: overrideRemote?.bundleId || customBundleId.trim() || undefined,
        tweakFilenames: tweakFiles.map((f) => f.name),
        hasCustomIcon: Boolean(customIconFile),
      });

      if (!isRemote && ipaFile && res.uploadUrls.ipaUploadUrl) {
        setUploadPct(0);
        await uploadFileToPresignedUrl(res.uploadUrls.ipaUploadUrl, ipaFile, {
          contentType: 'application/octet-stream',
          onProgress: (pct) => setUploadPct(pct),
        });
      }
      if (resolvedCertSource === 'byoc' && p12File && provFile) {
        await Promise.all([
          res.uploadUrls.p12UploadUrl
            ? uploadFileToPresignedUrl(res.uploadUrls.p12UploadUrl, p12File, {
                contentType: 'application/x-pkcs12',
              })
            : Promise.resolve(),
          res.uploadUrls.mobileprovisionUploadUrl
            ? uploadFileToPresignedUrl(res.uploadUrls.mobileprovisionUploadUrl, provFile, {
                contentType: 'application/octet-stream',
              })
            : Promise.resolve(),
        ]);
      }
      if (customIconFile && res.uploadUrls.iconUploadUrl) {
        await uploadFileToPresignedUrl(res.uploadUrls.iconUploadUrl, customIconFile, {
          contentType: customIconFile.type || 'image/png',
        });
      }

      try {
        const triggered = await callServerless('triggerSigningJob', {
          jobUuid: res.job.jobUuid,
          p12Password: resolvedCertSource === 'byoc' ? p12Password : undefined,
        });
        await refreshSigningJobs();
        if (triggered.async || triggered.job.status === 'signing') {
          showToast(
            'info',
            `Signing ${triggered.job.customAppName || triggered.job.originalFilename} in the cloud — Install button will appear automatically.`
          );
        } else {
          showToast(
            'success',
            `${triggered.job.customAppName || triggered.job.originalFilename} is signed & ready to install!`
          );
        }
      } catch (triggerErr) {
        await refreshSigningJobs();
        showToast(
          'error',
          triggerErr instanceof ServerlessEndpointError
            ? triggerErr.message
            : 'Build queued — make sure signingEngineUrl is linked in KV.'
        );
      }

      setIpaFile(null);
      setIpaInfo(null);
      setDirectIpaUrl('');
      setCustomAppName('');
      setCustomBundleId('');
      setTweakFiles([]);
      setCustomIconFile(null);
      setP12Password('');
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Signing job could not start.'
      );
    } finally {
      setSigning(false);
      setUploadPct(null);
    }
  };

  const handleDeleteVaultCert = async (certId: number) => {
    haptics.impact('light');
    try {
      await callServerless('deleteUserCertificate', { certId });
      await refreshVaultCerts();
      showToast('info', 'Certificate removed from your account.');
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Could not remove certificate.'
      );
    }
  };

  const handleRunOcspCheck = async () => {
    if (ocspLoading) return;
    if (ocspSource === 'file' && !ocspP12File) {
      showToast('error', 'Upload a .p12 certificate file to check with Apple OCSP.');
      return;
    }
    if (ocspSource === 'vault' && vaultCerts.length === 0) {
      showToast('error', 'No saved certificate yet. Switch to .p12 File.');
      return;
    }

    haptics.impact('medium');
    setOcspLoading(true);
    try {
      let res: OcspCheckResult;
      if (ocspSource === 'vault') {
        const targetId = activeVaultCert?.id || vaultCerts[0].id;
        res = await callServerless('checkCertificateOcsp', { vaultCertId: targetId });
        await refreshVaultCerts();
      } else {
        const p12Base64 = await fileToBase64(ocspP12File!);
        const mobileprovisionBase64 = ocspProvFile ? await fileToBase64(ocspProvFile) : undefined;
        res = await callServerless('checkCertificateOcsp', {
          p12Base64,
          p12Password: ocspPassword,
          mobileprovisionBase64,
        });
      }
      setOcspResult(res);
      haptics.notify(res.status === 'valid' ? 'success' : 'warning');
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError ? err.message : 'Certificate check failed.'
      );
    } finally {
      setOcspLoading(false);
    }
  };

  const canShowCloudWorkspace = hasReadyCert || useOwnByoc;

  return (
    <div className="space-y-4">
      {/* Top 2-Mode Apple Segmented Control: Separate Cloud OTA vs Free (No PC) */}
      <div
        className="grid grid-cols-2 gap-1.5 rounded-[20px] p-1.5"
        style={{
          background: 'var(--lg-seg-bg)',
          border: '1px solid var(--lg-border-strong)',
        }}
      >
        <button
          type="button"
          onClick={() => {
            haptics.selection();
            setSignerTab('cloud');
          }}
          className="rounded-[15px] py-2.5 px-3 flex items-center justify-center gap-1.5 text-[12.5px] font-bold transition-all"
          style={{
            background: signerTab === 'cloud' ? 'var(--lg-seg-active)' : 'transparent',
            color: signerTab === 'cloud' ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
            boxShadow: signerTab === 'cloud' ? '0 2px 8px rgba(15, 23, 42, 0.12)' : 'none',
          }}
        >
          <Cloud className="h-4 w-4 text-sky-600 shrink-0" />
          <span className="truncate">Cloud OTA (1-Year)</span>
        </button>

        <button
          type="button"
          onClick={() => {
            haptics.selection();
            setSignerTab('free');
          }}
          className="rounded-[15px] py-2.5 px-3 flex items-center justify-center gap-1.5 text-[12.5px] font-bold transition-all"
          style={{
            background: signerTab === 'free' ? 'var(--lg-seg-active)' : 'transparent',
            color: signerTab === 'free' ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
            boxShadow: signerTab === 'free' ? '0 2px 8px rgba(15, 23, 42, 0.12)' : 'none',
          }}
        >
          <Smartphone className="h-4 w-4 text-emerald-600 shrink-0" />
          <span className="truncate">Free (No PC)</span>
          {iosInfo.supportsPcFreePairing && (
            <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
          )}
        </button>
      </div>

      {/* ====================================================================
          TAB 2: FREE (NO PC) — APP-FIRST INTERACTIVE CATALOG + A7STORE ENGINE
         ==================================================================== */}
      {signerTab === 'free' && (
        <div className="space-y-3.5">
          {/* Compact Top Engine Status Card */}
          <LiquidGlassCard className="p-3.5 flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className="h-10 w-10 rounded-[14px] flex items-center justify-center shrink-0"
                style={{
                  background: a7StoreReady ? 'var(--lg-success-bg)' : '#0284c7',
                  border: a7StoreReady ? '1px solid var(--lg-success-border)' : 'none',
                }}
              >
                {a7StoreReady ? (
                  <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                ) : (
                  <Terminal className="h-5 w-5 text-white" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <p className="text-[13px] font-bold leading-snug truncate">
                    {a7StoreReady ? 'A7Store Engine Ready' : 'A7Store Engine'}
                  </p>
                  {iosInfo.supportsPcFreePairing && (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10px] font-bold shrink-0"
                      style={{
                        background: 'var(--lg-success-bg)',
                        color: 'var(--lg-success-text)',
                        border: '1px solid var(--lg-success-border)',
                      }}
                    >
                      {iosInfo.displayLabel}
                    </span>
                  )}
                </div>
                <p className="text-[11.5px] truncate" style={{ color: 'var(--lg-text-secondary)' }}>
                  {a7StoreReady
                    ? 'A7SHOP Repo pre-loaded • Tap any app to install'
                    : 'Setup once (1 min) • Free PC-free installs'}
                </p>
              </div>
            </div>

            {a7StoreReady ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    haptics.impact('light');
                    openExternalSafariLink('ashellmini://');
                  }}
                  className="rounded-full px-3 py-1.5 text-[11.5px] font-bold text-white bg-emerald-600"
                >
                  Open
                </button>
                <button
                  type="button"
                  onClick={() => {
                    haptics.selection();
                    setSelectedFreeAppName(null);
                    setShowA7SetupSheet(true);
                  }}
                  className="rounded-full px-2.5 py-1.5 text-[11px] font-semibold"
                  style={{
                    background: 'var(--lg-btn-sec-bg)',
                    border: '1px solid var(--lg-btn-sec-border)',
                    color: 'var(--lg-btn-sec-text)',
                  }}
                >
                  Setup
                </button>
              </div>
            ) : (
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                transition={LIQUID_SPRING}
                onClick={() => {
                  haptics.selection();
                  setSelectedFreeAppName(null);
                  setShowA7SetupSheet(true);
                }}
                className="shrink-0 rounded-full px-3.5 py-2 text-[12px] font-bold text-white bg-gradient-to-r from-sky-500 to-blue-600 shadow-sm"
              >
                Setup (1m)
              </motion.button>
            )}
          </LiquidGlassCard>

          {/* Main Interactive Live App Catalog (`a7shop.json`) */}
          <LiquidGlassCard elevated className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-[16px] font-bold tracking-tight">A7Store Free Catalog</h2>
                <p className="text-[11.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                  Live apps from A7SHOP Official Repo • 0 DZD
                </p>
              </div>
              <button
                type="button"
                onClick={() => loadFreeCatalog(a7shopRepoUrl)}
                className="rounded-full px-3 py-1 text-[11px] font-semibold"
                style={{
                  background: 'var(--lg-btn-sec-bg)',
                  border: '1px solid var(--lg-btn-sec-border)',
                  color: 'var(--lg-btn-sec-text)',
                }}
              >
                {freeCatalogLoading ? 'Syncing...' : 'Refresh'}
              </button>
            </div>

            {/* Catalog Search */}
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4"
                style={{ color: 'var(--lg-text-muted)' }}
              />
              <input
                type="search"
                value={freeSearch}
                onChange={(e) => setFreeSearch(e.target.value)}
                placeholder="Search A7 MUSIC, Feather, LiveContainer..."
                className="liquid-input w-full rounded-full py-2 pl-9 pr-3.5 text-[12.5px]"
              />
            </div>

            {/* Live App Cards */}
            {freeCatalogLoading && freeCatalogApps.length === 0 ? (
              <div className="py-8 flex flex-col items-center gap-2">
                <Sparkles className="h-5 w-5 text-sky-600 animate-spin" />
                <p className="text-[12px]" style={{ color: 'var(--lg-text-secondary)' }}>
                  Loading A7SHOP Official Apps...
                </p>
              </div>
            ) : filteredFreeApps.length === 0 ? (
              <div className="py-6 text-center space-y-1">
                <p className="text-[13px] font-semibold">No apps found</p>
                <p className="text-[11.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                  Upload apps in Admin → A7SHOP Repo Manager to publish them here instantly.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredFreeApps.map((app) => (
                  <div
                    key={`${app.bundleId}-${app.version}`}
                    className="rounded-[18px] p-3 flex items-center justify-between gap-3"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border-strong)',
                    }}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {app.iconUrl ? (
                        <img
                          src={app.iconUrl}
                          alt={app.name}
                          className="h-12 w-12 rounded-[14px] object-cover shrink-0 border border-slate-200/40"
                        />
                      ) : (
                        <div className="h-12 w-12 rounded-[14px] bg-gradient-to-br from-sky-500 to-blue-600 flex items-center justify-center shrink-0">
                          <AppWindow className="h-6 w-6 text-white" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="text-[14px] font-bold truncate">{app.name}</p>
                          <span
                            className="rounded-full px-1.5 py-0.5 text-[10px] font-bold shrink-0"
                            style={{
                              background: 'var(--lg-btn-sec-bg)',
                              border: '1px solid var(--lg-btn-sec-border)',
                              color: 'var(--lg-accent)',
                            }}
                          >
                            v{app.version}
                          </span>
                        </div>
                        <p
                          className="text-[11.5px] truncate mt-0.5"
                          style={{ color: 'var(--lg-text-secondary)' }}
                        >
                          {formatBytes(app.sizeBytes)} • {app.developerName}
                        </p>
                        {app.description && (
                          <p
                            className="text-[11px] line-clamp-1 mt-0.5"
                            style={{ color: 'var(--lg-text-muted)' }}
                          >
                            {app.description}
                          </p>
                        )}
                      </div>
                    </div>

                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.95 }}
                      transition={LIQUID_SPRING}
                      onClick={() => handleOpenA7StoreApp(app.name)}
                      className="shrink-0 rounded-full px-3.5 py-2 text-[12px] font-bold text-white bg-emerald-600 shadow-sm"
                    >
                      Install Free
                    </motion.button>
                  </div>
                ))}
              </div>
            )}

            {/* Local IPA Hint */}
            <div
              className="rounded-[14px] px-3 py-2.5 flex items-center justify-between gap-2 text-[11.5px]"
              style={{
                background: 'var(--lg-btn-sec-bg)',
                border: '1px solid var(--lg-btn-sec-border)',
              }}
            >
              <span style={{ color: 'var(--lg-text-secondary)' }}>
                Have another <strong>.ipa</strong> in iPhone Files? Tap <strong>Add IPA</strong>{' '}
                inside <strong>A7Store</strong>.
              </span>
              <button
                type="button"
                onClick={() => handleOpenA7StoreApp()}
                className="shrink-0 font-bold underline"
                style={{ color: 'var(--lg-accent)' }}
              >
                Open
              </button>
            </div>
          </LiquidGlassCard>

          {/* Subtle Upgrade Banner */}
          <LiquidGlassCard className="p-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[12.5px] font-bold">Want 1-tap installs with zero VPN?</p>
              <p className="text-[11.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                Upgrade to 1-Year Cloud OTA Cert or earn one free via invites.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                haptics.selection();
                setSignerTab('cloud');
              }}
              className="shrink-0 rounded-full px-3.5 py-2 text-[11.5px] font-bold text-white bg-sky-600"
            >
              1-Year OTA
            </button>
          </LiquidGlassCard>
        </div>
      )}

      {/* ====================================================================
          POPUP QUICK-SETUP SHEET FOR A7STORE ENGINE (ON-DEMAND ONLY)
         ==================================================================== */}
      <AnimatePresence>
        {showA7SetupSheet && (
          <div className="fixed inset-0 z-50 flex items-end justify-center">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setShowA7SetupSheet(false)}
              className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
            />

            <motion.div
              initial={{ y: '100%', opacity: 0.85 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: '100%', opacity: 0.85 }}
              transition={LIQUID_SPRING}
              className="liquid-glass-elevated relative z-10 w-full max-w-[430px] rounded-t-[32px] px-5 pt-3 max-h-[88vh] overflow-y-auto space-y-3.5"
              style={{ paddingBottom: 'calc(var(--safe-bottom) + 22px)' }}
            >
              <div className="mx-auto h-1 w-10 rounded-full bg-slate-400/50" />

              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-[18px] font-bold tracking-tight">
                    Setup A7Store Once (1 Min)
                  </h2>
                  <p className="text-[12px] mt-0.5" style={{ color: 'var(--lg-text-secondary)' }}>
                    {selectedFreeAppName
                      ? `Install ${selectedFreeAppName} free on iPhone — A7SHOP Repo is built-in.`
                      : 'Runs 100% locally on your iPhone (iOS 27+ PC-free).'}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close setup sheet"
                  onClick={() => setShowA7SetupSheet(false)}
                  className="h-8 w-8 rounded-full flex items-center justify-center shrink-0"
                  style={{
                    background: 'var(--lg-btn-sec-bg)',
                    border: '1px solid var(--lg-btn-sec-border)',
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {!iosInfo.supportsPcFreePairing && user?.iosVersion && (
                <div
                  className="rounded-[16px] p-3 text-[11.5px] space-y-2"
                  style={{
                    background: 'var(--lg-btn-sec-bg)',
                    border: '1px solid var(--lg-btn-sec-border)',
                  }}
                >
                  <p style={{ color: 'var(--lg-text-secondary)' }}>
                    Detected <strong>{iosInfo.displayLabel}</strong>. PC-free pairing needs{' '}
                    <strong>iOS 27+</strong>. Update free to iOS 27, or use SideStore:
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      openExternalSafariLink(
                        `sidestore://source?url=${encodeURIComponent(a7shopRepoUrl)}`
                      )
                    }
                    className="w-full rounded-[12px] py-2 text-[12px] font-semibold text-white bg-sky-600"
                  >
                    Add A7SHOP Repo to SideStore
                  </button>
                </div>
              )}

              {/* Step 1: Clash Mi VPN */}
              <div
                className="rounded-[18px] p-3.5 space-y-2.5"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border-strong)',
                }}
              >
                <p className="text-[13px] font-bold">1. Turn ON Local VPN (Clash Mi)</p>
                <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--lg-text-secondary)' }}>
                  Open <strong>Clash Mi → My Profiles → +</strong>, paste the VPN URL, and connect
                  on Wi-Fi. <strong className="text-rose-600">Do NOT paste this in a-Shell.</strong>
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      openExternalSafariLink('https://apps.apple.com/app/clash-mi/id6744321968')
                    }
                    className="rounded-[12px] py-2 px-2.5 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                    <span>Clash Mi</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      copyTextWithToast(
                        freeLoopbackUrl,
                        'VPN URL copied! Paste in Clash Mi → My Profiles → +'
                      )
                    }
                    className="rounded-[12px] py-2 px-2.5 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold text-white bg-sky-600"
                  >
                    <Copy className="h-3.5 w-3.5 shrink-0" />
                    <span>Copy VPN URL</span>
                  </button>
                </div>
              </div>

              {/* Step 2: Install A7Store in a-Shell mini */}
              <div
                className="rounded-[18px] p-3.5 space-y-2.5"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border-strong)',
                }}
              >
                <p className="text-[13px] font-bold">2. Install A7Store in a-Shell mini</p>
                <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--lg-text-secondary)' }}>
                  Paste the setup command in <strong>a-Shell mini</strong> and press Return, then
                  type <code className="font-mono font-bold">a7store</code>.{' '}
                  <strong>A7SHOP Official Repo is already built-in!</strong>
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      openExternalSafariLink('https://apps.apple.com/app/a-shell-mini/id1543537943')
                    }
                    className="rounded-[12px] py-2 px-2.5 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                    <span>a-Shell mini</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      copyTextWithToast(
                        freeInstallCmd,
                        'Install command copied! Open a-Shell mini, paste & press Return.'
                      )
                    }
                    className="rounded-[12px] py-2 px-2.5 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold text-white bg-sky-600"
                  >
                    <Copy className="h-3.5 w-3.5 shrink-0" />
                    <span>Copy Install Cmd</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      copyTextWithToast('a7store', 'Copied "a7store"! Type it in a-Shell mini.')
                    }
                    className="rounded-[12px] py-2 px-2.5 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    <Copy className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                    <span>Copy &quot;a7store&quot;</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      haptics.impact('light');
                      openExternalSafariLink('ashellmini://');
                    }}
                    className="rounded-[12px] py-2 px-2.5 flex items-center justify-center gap-1.5 text-[11.5px] font-semibold"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    <span>Open a-Shell</span>
                  </button>
                </div>
              </div>

              {/* Step 3: Hide Terminal Forever via Home Screen Shortcut */}
              <div
                className="rounded-[18px] p-3.5 space-y-1"
                style={{
                  background: 'var(--lg-success-bg)',
                  border: '1px solid var(--lg-success-border)',
                  color: 'var(--lg-success-text)',
                }}
              >
                <p className="text-[12.5px] font-bold">
                  3. Pro Tip — Hide Terminal Forever (Apple Shortcut)
                </p>
                <p className="text-[11.5px] leading-relaxed opacity-95">
                  Inside <strong>A7Store → Options → Shortcuts</strong>, add the{' '}
                  <strong>A7Store</strong> Home Screen Shortcut (Execute Command:{' '}
                  <code className="font-mono font-bold">a7store</code>). After that, tap the icon on
                  your Home Screen to open A7Store directly like a native app!
                </p>
              </div>

              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                transition={LIQUID_SPRING}
                onClick={() => {
                  haptics.notify('success');
                  markA7StoreReady(true);
                  setShowA7SetupSheet(false);
                  showToast('success', 'A7Store marked Ready! Opening a-Shell mini...');
                  openExternalSafariLink('ashellmini://');
                }}
                className="w-full rounded-full py-3 px-4 flex items-center justify-center gap-2 text-[13.5px] font-bold text-white bg-emerald-600 shadow-sm"
              >
                <Check className="h-4 w-4" />
                <span>I Installed A7Store — Launch Now</span>
              </motion.button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ====================================================================
          TAB 1: CLOUD OTA (1-YEAR) — PAID CERT, VAULT CERT, OR BYOC .P12
         ==================================================================== */}
      {signerTab === 'cloud' && (
        <>
          {/* 1. Smart Certificate Status Card */}
          {hasReadyCert ? (
            <LiquidGlassCard className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className="h-9 w-9 rounded-[14px] flex items-center justify-center shrink-0"
                    style={{
                      background: 'var(--lg-success-bg)',
                      border: '1px solid var(--lg-success-border)',
                    }}
                  >
                    <CheckCircle2 className="h-4.5 w-4.5 text-emerald-600" />
                  </div>
                  <div className="min-w-0">
                    <p
                      className="text-[11px] font-bold uppercase tracking-wide"
                      style={{ color: 'var(--lg-success-text)' }}
                    >
                      Ready to Sign
                    </p>
                    <p className="text-[13.5px] font-semibold truncate">{activeCertDisplayName}</p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    haptics.selection();
                    setShowCertSwitcher((v) => !v);
                  }}
                  className="rounded-full px-3 py-1 text-[11.5px] font-semibold shrink-0"
                  style={{
                    background: 'var(--lg-btn-sec-bg)',
                    border: '1px solid var(--lg-btn-sec-border)',
                    color: 'var(--lg-btn-sec-text)',
                  }}
                >
                  {showCertSwitcher ? 'Done' : 'Change'}
                </button>
              </div>

              <AnimatePresence initial={false}>
                {showCertSwitcher && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.18 }}
                    className="overflow-hidden space-y-2 pt-1"
                  >
                    {vaultCerts.map((cert) => {
                      const selected = !useOwnByoc && activeVaultCert?.id === cert.id;
                      return (
                        <div
                          key={cert.id}
                          onClick={() => {
                            haptics.selection();
                            setUseOwnByoc(false);
                            setSelectedVaultCertId(cert.id);
                          }}
                          className="rounded-[14px] p-2.5 flex items-center justify-between gap-2 cursor-pointer"
                          style={{
                            background: selected
                              ? 'var(--lg-pill-active)'
                              : 'var(--lg-surface-subtle)',
                            border: `1px solid ${selected ? 'var(--lg-accent-solid)' : 'var(--lg-border-strong)'}`,
                          }}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <Lock className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                              <span className="text-[12px] font-semibold truncate">
                                {cert.label}
                              </span>
                            </div>
                            <p className="text-[11px]" style={{ color: 'var(--lg-text-secondary)' }}>
                              Team {cert.teamId} • {cert.ocspStatus.toUpperCase()}
                            </p>
                          </div>
                          <button
                            type="button"
                            aria-label="Delete certificate"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteVaultCert(cert.id);
                            }}
                            className="h-7 w-7 rounded-full flex items-center justify-center text-rose-500"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}

                    <button
                      type="button"
                      onClick={() => {
                        haptics.selection();
                        setUseOwnByoc((v) => !v);
                      }}
                      className="w-full rounded-full py-2 text-[12px] font-semibold"
                      style={{
                        background: 'var(--lg-btn-sec-bg)',
                        border: '1px solid var(--lg-btn-sec-border)',
                        color: 'var(--lg-btn-sec-text)',
                      }}
                    >
                      {useOwnByoc ? 'Cancel custom .p12 upload' : '+ Upload another .p12 certificate'}
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </LiquidGlassCard>
          ) : (
            <LiquidGlassCard elevated className="p-4 space-y-3">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-[14px] bg-sky-600 flex items-center justify-center shrink-0">
                  <ShieldCheck className="h-5 w-5 text-white" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-[15.5px] font-bold tracking-tight">
                    1-Year Cloud OTA Signing
                  </h2>
                  <p
                    className="text-[12px] mt-0.5 leading-relaxed"
                    style={{ color: 'var(--lg-text-secondary)' }}
                  >
                    Install unlimited apps Over-The-Air directly from Telegram with zero VPN and no
                    7-day refresh. Requires a developer certificate bound to your iPhone.
                  </p>
                </div>
              </div>

              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                transition={LIQUID_SPRING}
                onClick={handleGoToCertStore}
                className="w-full rounded-full py-3 px-4 flex items-center justify-center gap-2 text-[13.5px] font-semibold text-white bg-gradient-to-r from-sky-500 to-blue-600 shadow-[0_8px_22px_-6px_rgba(2,132,199,0.55)]"
              >
                <Store className="h-4 w-4" />
                <span>Get 1-Year Official Cert</span>
              </motion.button>

              <button
                type="button"
                onClick={() => {
                  haptics.selection();
                  setUseOwnByoc((v) => !v);
                }}
                className="w-full rounded-full py-2.5 px-3.5 flex items-center justify-center gap-1.5 text-[12.5px] font-semibold"
                style={{
                  background: 'var(--lg-btn-sec-bg)',
                  border: '1px solid var(--lg-btn-sec-border)',
                  color: 'var(--lg-btn-sec-text)',
                }}
              >
                <FileKey2 className="h-4 w-4 text-sky-600 shrink-0" />
                <span>Upload My Own .p12 Certificate</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${useOwnByoc ? 'rotate-180' : ''}`}
                />
              </button>

              <button
                type="button"
                onClick={() => setInviteSheetOpen(true)}
                className="w-full rounded-full py-2.5 px-3.5 flex items-center justify-center gap-1.5 text-[12.5px] font-semibold"
                style={{
                  background: 'var(--lg-success-bg)',
                  border: '1px solid var(--lg-success-border)',
                  color: 'var(--lg-success-text)',
                }}
              >
                <Gift className="h-4 w-4 shrink-0" />
                <span>
                  {(user?.freeCertVouchers ?? 0) > 0
                    ? `Redeem Your ${user?.freeCertVouchers} Free Cert Voucher!`
                    : `Earn Free 1-Year Cert (${user?.referralPoints ?? 0}/${referralThreshold} invites)`}
                </span>
              </button>

              <p className="text-[12px] text-center pt-0.5" style={{ color: 'var(--lg-text-secondary)' }}>
                Want 0 DZD free install right now?{' '}
                <button
                  type="button"
                  onClick={() => {
                    haptics.selection();
                    setSignerTab('free');
                  }}
                  className="font-bold underline"
                  style={{ color: 'var(--lg-accent)' }}
                >
                  Switch to Free (No PC) tab →
                </button>
              </p>
            </LiquidGlassCard>
          )}

      {/* Expandable BYOC Upload Fields (only shown when user opts in) */}
      <AnimatePresence initial={false}>
        {useOwnByoc && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <LiquidGlassCard className="p-4 space-y-2.5">
              <p className="text-[13px] font-semibold">Upload Your .p12 Certificate</p>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => p12InputRef.current?.click()}
                  className="liquid-input rounded-[16px] p-3 text-left flex items-center gap-2"
                >
                  <FileKey2 className="h-4 w-4 text-sky-400 shrink-0" />
                  <span className="text-[12px] truncate">
                    {p12File ? p12File.name : 'Select .p12'}
                  </span>
                </button>
                <input
                  ref={p12InputRef}
                  type="file"
                  accept=".p12"
                  className="hidden"
                  onChange={(e) => setP12File(e.target.files?.[0] ?? null)}
                />

                <button
                  type="button"
                  onClick={() => provInputRef.current?.click()}
                  className="liquid-input rounded-[16px] p-3 text-left flex items-center gap-2"
                >
                  <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
                  <span className="text-[12px] truncate">
                    {provFile ? provFile.name : '.mobileprovision'}
                  </span>
                </button>
                <input
                  ref={provInputRef}
                  type="file"
                  accept=".mobileprovision"
                  className="hidden"
                  onChange={(e) => setProvFile(e.target.files?.[0] ?? null)}
                />
              </div>

              <input
                type="password"
                value={p12Password}
                onChange={(e) => setP12Password(e.target.value)}
                placeholder="Certificate password (AES-256 encrypted)"
                className="liquid-input w-full rounded-[14px] px-3.5 py-2.5 text-[13px]"
              />

              <label className="flex items-center gap-2 text-[12px] px-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={saveToVault}
                  onChange={(e) => setSaveToVault(e.target.checked)}
                  className="rounded accent-sky-400"
                />
                <span style={{ color: 'var(--lg-text-secondary)' }}>
                  Save securely for 1-tap reuse next time
                </span>
              </label>

              {saveToVault && (
                <input
                  type="text"
                  value={vaultLabel}
                  onChange={(e) => setVaultLabel(e.target.value)}
                  placeholder="Nickname (e.g. My Dev Cert)"
                  className="liquid-input w-full rounded-[14px] px-3.5 py-2 text-[12.5px]"
                />
              )}
            </LiquidGlassCard>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 1-Tap On-Device Bootstrap Banner (for active cert holders) */}
      {hasReadyCert && bootstrapApps.length > 0 && (
        <LiquidGlassCard className="p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Rocket className="h-4 w-4 text-sky-400 shrink-0" />
              <span className="text-[13px] font-semibold">1-Tap On-Device Signer</span>
            </div>
            <span className="text-[10.5px] font-medium text-emerald-400">Instant OTA</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {bootstrapApps.map((b) => (
              <motion.button
                key={b.id}
                type="button"
                whileTap={{ scale: 0.96 }}
                transition={LIQUID_SPRING}
                disabled={signing}
                onClick={() =>
                  void executeSigningFlow({
                    url: b.downloadUrl,
                    appName: b.name,
                    bundleId: b.bundleId,
                  })
                }
                className="rounded-[16px] p-2.5 text-left transition-colors disabled:opacity-50"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <p className="text-[12.5px] font-semibold truncate">{b.name}</p>
                <p
                  className="text-[10.5px] mt-0.5 line-clamp-1"
                  style={{ color: 'var(--lg-text-secondary)' }}
                >
                  {b.subtitle}
                </p>
              </motion.button>
            ))}
          </div>
        </LiquidGlassCard>
      )}

      {/* 2. Ultra-Clean Main Signer Workspace (ONLY shown when user has a cert or opted into BYOC) */}
      {canShowCloudWorkspace && (
        <LiquidGlassCard elevated className="p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[17px] font-bold tracking-tight">Install iOS App</h2>
            <p className="text-[12px]" style={{ color: 'var(--lg-text-secondary)' }}>
              Fast OTA • Up to 200 MB
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/15 border border-emerald-300/35 px-2.5 py-1 text-[10.5px] font-semibold text-emerald-400 shrink-0">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            Cloud Engine
          </span>
        </div>

        {/* 3-Tab IPA Source Switcher */}
        <div
          className="grid grid-cols-3 gap-1 rounded-full p-1"
          style={{ background: 'var(--lg-input-bg)', border: '1px solid var(--lg-border)' }}
        >
          {([
            { id: 'file', label: 'Upload', icon: UploadCloud },
            { id: 'url', label: 'URL', icon: Globe },
            { id: 'repos', label: 'Repos', icon: AppWindow },
          ] as const).map((tab) => {
            const Icon = tab.icon;
            const active = ipaMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  haptics.selection();
                  setIpaMode(tab.id);
                }}
                className="rounded-full py-1.5 text-[11.5px] font-semibold flex items-center justify-center gap-1 transition-all"
                style={{
                  background: active ? 'var(--lg-pill-active)' : 'transparent',
                  color: active ? 'var(--lg-text-primary)' : 'var(--lg-text-muted)',
                }}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {ipaMode === 'file' && (
          <div className="space-y-2.5">
            <div
              role="button"
              tabIndex={0}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDropIpa}
              onClick={() => ipaInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') ipaInputRef.current?.click();
              }}
              className="rounded-[20px] p-5 text-center cursor-pointer transition-colors"
              style={{
                background: isDragging ? 'rgba(56, 189, 248, 0.14)' : 'var(--lg-input-bg)',
                border: `1.5px dashed ${isDragging || ipaFile ? 'var(--lg-accent-solid)' : 'var(--lg-border-strong)'}`,
              }}
            >
              <input
                ref={ipaInputRef}
                type="file"
                accept=".ipa,application/octet-stream"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleSelectIpaFile(f);
                }}
              />
              {ipaFile ? (
                <div className="flex items-center justify-center gap-3 text-left">
                  <div className="h-10 w-10 rounded-[14px] bg-sky-400/20 border border-sky-300/40 flex items-center justify-center shrink-0">
                    <FileArchive className="h-5 w-5 text-sky-400" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-semibold truncate">{ipaFile.name}</p>
                    <p className="text-[11.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                      {formatBytes(ipaFile.size)} • {inspectingIpa ? 'Reading app info...' : 'Tap to change'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-1.5">
                  <UploadCloud className="h-7 w-7 text-sky-400" />
                  <p className="text-[13.5px] font-medium">Choose .IPA file to install</p>
                  <p className="text-[11.5px]" style={{ color: 'var(--lg-text-muted)' }}>
                    Instant local check before uploading
                  </p>
                </div>
              )}
            </div>

            {ipaInfo && (ipaInfo.displayName || ipaInfo.bundleId || ipaInfo.isEncryptedFairPlay) && (
              <div
                className="rounded-[18px] p-3 space-y-1 text-[12px]"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold truncate">
                    {ipaInfo.displayName || 'Detected iOS App'}
                  </span>
                  {ipaInfo.version && (
                    <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold bg-sky-400/15 text-sky-400 shrink-0">
                      v{ipaInfo.version}
                    </span>
                  )}
                </div>
                {ipaInfo.bundleId && (
                  <p className="font-mono text-[11px] truncate" style={{ color: 'var(--lg-text-secondary)' }}>
                    {ipaInfo.bundleId}
                    {ipaInfo.minOsVersion ? ` • iOS ${ipaInfo.minOsVersion}+` : ''}
                  </p>
                )}
                {ipaInfo.isEncryptedFairPlay && (
                  <p className="flex items-center gap-1.5 text-[11.5px] font-medium text-amber-400 pt-1">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>FairPlay encrypted IPA detected (decrypted IPA required)</span>
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {ipaMode === 'url' && (
          <div className="space-y-1.5">
            <input
              type="url"
              value={directIpaUrl}
              onChange={(e) => setDirectIpaUrl(e.target.value)}
              placeholder="https://example.com/App.ipa"
              className="liquid-input w-full rounded-[16px] px-3.5 py-3 text-[13px]"
            />
            <p className="text-[11px] px-1" style={{ color: 'var(--lg-text-muted)' }}>
              Zero-Upload Cloud Sign: downloaded directly on our server.
            </p>
          </div>
        )}

        {ipaMode === 'repos' && (
          <div className="space-y-3">
            {curatedRepos.length > 0 && (
              <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {curatedRepos.map((repo) => (
                  <button
                    key={repo.url}
                    type="button"
                    onClick={() => void handleFetchRepo(repo.url)}
                    className="shrink-0 rounded-full px-3 py-1.5 text-[11.5px] font-semibold transition-transform active:scale-95"
                    style={{
                      background:
                        repoUrlInput === repo.url ? 'var(--lg-pill-active)' : 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border)',
                    }}
                  >
                    {repo.name}
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-center gap-2">
              <input
                type="url"
                value={repoUrlInput}
                onChange={(e) => setRepoUrlInput(e.target.value)}
                placeholder="Paste AltStore / Feather JSON repo URL..."
                className="liquid-input flex-1 rounded-full px-3.5 py-2 text-[12px]"
              />
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                transition={LIQUID_SPRING}
                disabled={loadingRepo}
                onClick={() => void handleFetchRepo()}
                className="rounded-full px-4 py-2 text-[12px] font-semibold shrink-0"
                style={{
                  background: 'var(--lg-pill-active)',
                  border: '1px solid var(--lg-border-strong)',
                }}
              >
                {loadingRepo ? 'Loading...' : 'Load'}
              </motion.button>
            </div>

            {repoApps.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold truncate">{repoName}</span>
                  <div className="relative w-36">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5"
                      style={{ color: 'var(--lg-text-muted)' }}
                    />
                    <input
                      type="search"
                      value={repoSearch}
                      onChange={(e) => setRepoSearch(e.target.value)}
                      placeholder="Filter..."
                      className="liquid-input w-full rounded-full py-1 pl-7 pr-2.5 text-[11.5px]"
                    />
                  </div>
                </div>

                <div className="max-h-60 overflow-y-auto space-y-2 pr-0.5">
                  {filteredRepoApps.map((app) => (
                    <div
                      key={`${app.bundleId}-${app.downloadUrl}`}
                      className="rounded-[16px] p-2.5 flex items-center justify-between gap-2.5"
                      style={{
                        background: 'var(--lg-surface-subtle)',
                        border: '1px solid var(--lg-border)',
                      }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {app.iconUrl ? (
                          <img
                            src={app.iconUrl}
                            alt=""
                            loading="lazy"
                            className="h-9 w-9 rounded-[10px] object-cover shrink-0 bg-slate-800"
                          />
                        ) : (
                          <div className="h-9 w-9 rounded-[10px] bg-sky-400/15 border border-sky-300/30 flex items-center justify-center shrink-0">
                            <AppWindow className="h-4 w-4 text-sky-400" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-[12.5px] font-semibold truncate">{app.name}</p>
                          <p
                            className="text-[10.5px] truncate"
                            style={{ color: 'var(--lg-text-secondary)' }}
                          >
                            v{app.version} • {formatBytes(app.sizeBytes)}
                          </p>
                        </div>
                      </div>

                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.94 }}
                        transition={LIQUID_SPRING}
                        disabled={signing}
                        onClick={() =>
                          void executeSigningFlow({
                            url: app.downloadUrl,
                            appName: app.name,
                            bundleId: app.bundleId || undefined,
                          })
                        }
                        className="shrink-0 rounded-full px-3 py-1.5 text-[11px] font-semibold text-slate-950 bg-sky-400 disabled:opacity-45"
                      >
                        Cloud Sign
                      </motion.button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Collapsible Advanced Customization Accordion + Primary Sign CTA */}
        {ipaMode !== 'repos' && (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => {
                haptics.selection();
                setShowAdvanced((v) => !v);
              }}
              className="w-full rounded-[14px] px-3.5 py-2.5 flex items-center justify-between text-[12px] font-semibold"
              style={{
                background: 'var(--lg-surface-subtle)',
                border: '1px solid var(--lg-border)',
                color: 'var(--lg-text-secondary)',
              }}
            >
              <span className="inline-flex items-center gap-2">
                <SlidersHorizontal className="h-3.5 w-3.5 text-sky-400" />
                Advanced Customization (Optional)
              </span>
              <ChevronDown
                className={`h-4 w-4 transition-transform duration-200 ${showAdvanced ? 'rotate-180' : ''}`}
              />
            </button>

            <AnimatePresence initial={false}>
              {showAdvanced && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden space-y-2.5"
                >
                  <div className="grid grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={customAppName}
                      onChange={(e) => setCustomAppName(e.target.value)}
                      placeholder="App Display Name"
                      className="liquid-input rounded-[14px] px-3.5 py-2.5 text-[12.5px]"
                    />
                    <input
                      type="text"
                      value={customBundleId}
                      onChange={(e) => setCustomBundleId(e.target.value)}
                      placeholder="Bundle ID (clone)"
                      className="liquid-input rounded-[14px] px-3.5 py-2.5 text-[12.5px]"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => tweakInputRef.current?.click()}
                      className="liquid-input rounded-[14px] px-3 py-2.5 flex items-center gap-2 text-[12px]"
                    >
                      <Layers className="h-4 w-4 text-indigo-400 shrink-0" />
                      <span className="truncate">
                        {tweakFiles.length > 0 ? `${tweakFiles.length} tweak(s)` : 'Inject .dylib / .deb'}
                      </span>
                    </button>
                    <input
                      ref={tweakInputRef}
                      type="file"
                      multiple
                      accept=".dylib,.deb"
                      className="hidden"
                      onChange={(e) => setTweakFiles(Array.from(e.target.files ?? []))}
                    />

                    <button
                      type="button"
                      onClick={() => iconInputRef.current?.click()}
                      className="liquid-input rounded-[14px] px-3 py-2.5 flex items-center gap-2 text-[12px]"
                    >
                      <ImagePlus className="h-4 w-4 text-cyan-400 shrink-0" />
                      <span className="truncate">
                        {customIconFile ? customIconFile.name : 'Custom App Icon'}
                      </span>
                    </button>
                    <input
                      ref={iconInputRef}
                      type="file"
                      accept="image/png,image/jpeg"
                      className="hidden"
                      onChange={(e) => setCustomIconFile(e.target.files?.[0] ?? null)}
                    />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              transition={LIQUID_SPRING}
              disabled={signing}
              onClick={() => void executeSigningFlow()}
              className="w-full rounded-full py-3.5 px-4 flex items-center justify-center gap-2 text-[14px] font-semibold text-white bg-gradient-to-r from-sky-500 to-blue-600 shadow-[0_10px_28px_-8px_rgba(2,132,199,0.65)] disabled:opacity-50"
            >
              {signing ? (
                <>
                  <Sparkles className="h-4 w-4 animate-spin" />
                  <span>
                    {uploadPct !== null && uploadPct < 100
                      ? `Uploading IPA (${uploadPct}%)...`
                      : 'Signing App...'}
                  </span>
                </>
              ) : (
                <>
                  <Cpu className="h-4 w-4" />
                  <span>Sign &amp; Generate OTA Install</span>
                </>
              )}
            </motion.button>

            {signing && slowEngineHint && (
              <p
                className="text-center text-[11.5px] font-medium"
                style={{ color: 'var(--lg-text-secondary)' }}
              >
                Waking cloud engine (~20–30s on first run)...
              </p>
            )}
          </div>
        )}
        </LiquidGlassCard>
      )}

      {/* 3. Recent Signed Builds */}
      {(canShowCloudWorkspace || signingJobs.length > 0) && (
        <div className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-[13.5px] font-semibold">Recent OTA Builds</h3>
          <span className="text-[11px]" style={{ color: 'var(--lg-text-muted)' }}>
            Expires after 24h
          </span>
        </div>

        {signingJobs.length === 0 ? (
          <LiquidGlassCard className="p-4 text-center">
            <p className="text-[12.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
              Signed apps will appear here with a 1-tap Install button.
            </p>
          </LiquidGlassCard>
        ) : (
          signingJobs.map((job) => (
            <LiquidGlassCard key={job.jobUuid} className="p-3.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[13.5px] font-semibold truncate">
                    {job.customAppName || job.originalFilename}
                  </p>
                  <p className="text-[11px] truncate" style={{ color: 'var(--lg-text-secondary)' }}>
                    {job.customBundleId || job.originalFilename} • {formatBytes(job.fileSizeBytes)}
                  </p>
                </div>

                {job.status === 'ready' && job.otaInstallUrl ? (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.95 }}
                    transition={LIQUID_SPRING}
                    onClick={() => {
                      haptics.impact('medium');
                      openExternalSafariLink(job.otaInstallUrl!);
                    }}
                    className="shrink-0 flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-semibold text-white bg-emerald-600"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Install OTA</span>
                  </motion.button>
                ) : job.status === 'signing' || job.status === 'queued' ? (
                  <span
                    className="shrink-0 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10.5px] font-bold uppercase"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-accent)',
                    }}
                  >
                    <Sparkles className="h-3 w-3 animate-spin" />
                    <span>Signing...</span>
                  </span>
                ) : (
                  <span
                    className="shrink-0 rounded-full px-2.5 py-1 text-[10.5px] font-bold uppercase"
                    style={{
                      background:
                        job.status === 'failed'
                          ? 'rgba(244, 63, 94, 0.14)'
                          : 'var(--lg-btn-sec-bg)',
                      border:
                        job.status === 'failed'
                          ? '1px solid rgba(244, 63, 94, 0.35)'
                          : '1px solid var(--lg-btn-sec-border)',
                      color: job.status === 'failed' ? '#e11d48' : 'var(--lg-accent)',
                    }}
                  >
                    {job.status}
                  </span>
                )}
              </div>
              {job.status === 'failed' && job.errorMessage && (
                <p className="mt-2 text-[11.5px] text-rose-500 leading-snug break-words">
                  {job.errorMessage}
                </p>
              )}
            </LiquidGlassCard>
          ))
        )}
        </div>
      )}

      {/* 4. Compact Collapsible Certificate Inspector Tool */}
      <LiquidGlassCard className="p-3.5">
        <button
          type="button"
          onClick={() => {
            haptics.selection();
            setShowInspector((v) => !v);
          }}
          className="w-full flex items-center justify-between gap-2 text-left"
        >
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4.5 w-4.5 text-sky-400 shrink-0" />
            <div>
              <h3 className="text-[13.5px] font-semibold">Certificate Inspector</h3>
              <p className="text-[11px]" style={{ color: 'var(--lg-text-secondary)' }}>
                Check Apple OCSP revoke status &amp; UDID match
              </p>
            </div>
          </div>
          <ChevronDown
            className={`h-4 w-4 shrink-0 transition-transform duration-200 ${showInspector ? 'rotate-180' : ''}`}
            style={{ color: 'var(--lg-text-secondary)' }}
          />
        </button>

        <AnimatePresence initial={false}>
          {showInspector && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden pt-3.5 space-y-3"
            >
              <div
                className="grid grid-cols-2 gap-1 rounded-full p-0.5 text-[11.5px] font-semibold"
                style={{ background: 'var(--lg-input-bg)', border: '1px solid var(--lg-border)' }}
              >
                {(['vault', 'file'] as const).map((src) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setOcspSource(src)}
                    className="rounded-full py-1.5"
                    style={{
                      background: ocspSource === src ? 'var(--lg-pill-active)' : 'transparent',
                      color: ocspSource === src ? 'var(--lg-text-primary)' : 'var(--lg-text-muted)',
                    }}
                  >
                    {src === 'vault' ? 'Saved Certificate' : 'Upload .p12 File'}
                  </button>
                ))}
              </div>

              {ocspSource === 'file' ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => ocspP12Ref.current?.click()}
                      className="liquid-input rounded-[14px] px-3 py-2.5 flex items-center gap-2 text-[12px]"
                    >
                      <FileKey2 className="h-4 w-4 text-sky-400 shrink-0" />
                      <span className="truncate">{ocspP12File ? ocspP12File.name : 'Upload .p12'}</span>
                    </button>
                    <input
                      ref={ocspP12Ref}
                      type="file"
                      accept=".p12"
                      className="hidden"
                      onChange={(e) => setOcspP12File(e.target.files?.[0] ?? null)}
                    />

                    <button
                      type="button"
                      onClick={() => ocspProvRef.current?.click()}
                      className="liquid-input rounded-[14px] px-3 py-2.5 flex items-center gap-2 text-[12px]"
                    >
                      <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
                      <span className="truncate">
                        {ocspProvFile ? ocspProvFile.name : 'Optional .prov'}
                      </span>
                    </button>
                    <input
                      ref={ocspProvRef}
                      type="file"
                      accept=".mobileprovision"
                      className="hidden"
                      onChange={(e) => setOcspProvFile(e.target.files?.[0] ?? null)}
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={ocspPassword}
                      onChange={(e) => setOcspPassword(e.target.value)}
                      placeholder=".p12 password"
                      className="liquid-input flex-1 rounded-full px-3.5 py-2 text-[12.5px]"
                    />
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.95 }}
                      transition={LIQUID_SPRING}
                      disabled={ocspLoading}
                      onClick={handleRunOcspCheck}
                      className="rounded-full px-4 py-2 text-[12px] font-semibold shrink-0"
                      style={{
                        background: 'var(--lg-pill-active)',
                        border: '1px solid var(--lg-border-strong)',
                      }}
                    >
                      {ocspLoading ? 'Checking...' : 'Inspect'}
                    </motion.button>
                  </div>
                </div>
              ) : (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  transition={LIQUID_SPRING}
                  disabled={ocspLoading || vaultCerts.length === 0}
                  onClick={handleRunOcspCheck}
                  className="w-full rounded-full py-2.5 text-[12.5px] font-semibold disabled:opacity-45"
                  style={{
                    background: 'var(--lg-pill-active)',
                    border: '1px solid var(--lg-border-strong)',
                  }}
                >
                  {ocspLoading
                    ? 'Querying Apple OCSP...'
                    : activeVaultCert
                      ? `Verify "${activeVaultCert.label}" with Apple OCSP`
                      : 'No Saved Certificate'}
                </motion.button>
              )}

              {ocspLoading && slowEngineHint && (
                <p
                  className="text-center text-[11.5px] font-medium"
                  style={{ color: 'var(--lg-text-secondary)' }}
                >
                  Waking cloud engine (~20–30s on first run)...
                </p>
              )}

              {ocspResult && (
                <div
                  className="rounded-[18px] p-3.5 space-y-2.5 text-[12px]"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-border)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      {ocspResult.status === 'valid' ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                      ) : (
                        <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <p className="font-bold">
                          {ocspResult.status === 'valid'
                            ? 'Active (Good)'
                            : ocspResult.status.toUpperCase()}
                        </p>
                        <p className="truncate" style={{ color: 'var(--lg-text-secondary)' }}>
                          {ocspResult.teamName || ocspResult.commonName}
                        </p>
                      </div>
                    </div>
                    <span className="rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold bg-sky-400/15 text-sky-400 shrink-0">
                      {ocspResult.daysRemaining}d left
                    </span>
                  </div>

                  {ocspResult.revocationTime && (
                    <p className="text-[11px] text-rose-400">
                      Revoked: {ocspResult.revocationTime}
                      {ocspResult.revocationReason ? ` (${ocspResult.revocationReason})` : ''}
                    </p>
                  )}

                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    {ocspResult.certMatchesProfile !== null && (
                      <div className="flex items-center gap-1.5">
                        {ocspResult.certMatchesProfile ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                        )}
                        <span>
                          {ocspResult.certMatchesProfile ? 'Cert matches profile' : 'Profile mismatch'}
                        </span>
                      </div>
                    )}
                    {ocspResult.udidMatched !== null && (
                      <div className="flex items-center gap-1.5">
                        {ocspResult.udidMatched ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                        )}
                        <span>
                          {ocspResult.udidMatched ? 'Your UDID included' : 'UDID not in profile'}
                        </span>
                      </div>
                    )}
                  </div>

                  {ocspResult.entitlements.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {ocspResult.entitlements.map((ent) => (
                        <span
                          key={ent}
                          className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                          style={{
                            background: 'var(--lg-input-bg)',
                            border: '1px solid var(--lg-border)',
                          }}
                        >
                          {ent}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </LiquidGlassCard>
        </>
      )}
    </div>
  );
}
