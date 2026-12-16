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
  Globe,
  ImagePlus,
  Layers,
  Lock,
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

interface BridgeInstalledApp {
  bundleId: string;
  originalId: string;
  name: string;
  version: string;
  expires: number;
  daysLeft: number;
  iconUrl?: string;
}

interface BridgeTaskState {
  commandId?: string;
  title: string;
  step: string;
  progress: number | null;
  done: boolean;
  error: string | null;
}

interface BridgeSessionState {
  connected: boolean;
  status: 'offline' | 'online' | 'busy' | 'needs_setup' | 'installing_engine' | 'error';
  message?: string;
  version?: string;
  paired?: boolean;
  signedIn?: boolean;
  deviceName?: string;
  appleEmail?: string;
  wifiOk?: boolean;
  vpnOk?: boolean;
  networkError?: 'wifi_required' | 'vpn_required' | null;
  networkMessage?: string | null;
  installedApps?: BridgeInstalledApp[];
  task?: BridgeTaskState | null;
  idleRemainingSec?: number;
}

function getOrCreateBridgeToken(): string {
  const key = 'a7pass_bridge_token';
  try {
    const existing = localStorage.getItem(key);
    if (existing && /^[0-9a-f]{24,64}$/i.test(existing)) return existing;
  } catch {
    // ignore storage errors
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  try {
    localStorage.setItem(key, hex);
  } catch {
    // ignore storage errors
  }
  return hex;
}

function triggerA7PassBridge(edgeOrigin: string, command: string, label?: string): void {
  const params = new URLSearchParams({ target: 'bridge', cmd: command, name: 'A7Pass' });
  if (label) params.set('label', label);
  openExternalSafariLink(`${edgeOrigin}/free/launch?${params.toString()}`);
}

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
  const refreshSigningJobs = useAppStore((s) => s.refreshSigningJobs);
  const refreshVaultCerts = useAppStore((s) => s.refreshVaultCerts);
  const showToast = useAppStore((s) => s.showToast);
  const clearToast = useAppStore((s) => s.clearToast);

  const ipaInputRef = useRef<HTMLInputElement | null>(null);
  const p12InputRef = useRef<HTMLInputElement | null>(null);
  const provInputRef = useRef<HTMLInputElement | null>(null);
  const tweakInputRef = useRef<HTMLInputElement | null>(null);
  const iconInputRef = useRef<HTMLInputElement | null>(null);
  const ocspP12Ref = useRef<HTMLInputElement | null>(null);
  const ocspProvRef = useRef<HTMLInputElement | null>(null);

  const hasVaultCert = vaultCerts.length > 0;
  const hasManagedCert = user?.certStatus === 'active';
  const hasReadyCert = hasVaultCert || hasManagedCert;
  const iosInfo = useMemo(() => parseIosBuildInfo(user?.iosVersion), [user?.iosVersion]);

  // Top-level 2-Mode Switcher: Cloud OTA (1-Year) vs Free (No PC)
  const userPickedTabRef = useRef(false);
  const [signerTab, setSignerTab] = useState<'cloud' | 'free'>(() =>
    !hasReadyCert && iosInfo.supportsPcFreePairing ? 'free' : 'cloud'
  );

  useEffect(() => {
    if (userPickedTabRef.current) return;
    if (!hasReadyCert && iosInfo.supportsPcFreePairing) {
      setSignerTab('free');
    } else if (hasReadyCert) {
      setSignerTab('cloud');
    }
  }, [hasReadyCert, iosInfo.supportsPcFreePairing]);

  const switchSignerTab = (tab: 'cloud' | 'free') => {
    if (tab === signerTab) return;
    userPickedTabRef.current = true;
    haptics.selection();
    clearToast();
    setSignerTab(tab);
  };

  // Dedicated Bottom Sheets (progressive disclosure — zero main-screen clutter)
  const [showCertModal, setShowCertModal] = useState(false);
  const [showOcspModal, setShowOcspModal] = useState(false);
  const [showA7SetupSheet, setShowA7SetupSheet] = useState(false);

  useEffect(() => {
    const anyOpen = showCertModal || showOcspModal || showA7SetupSheet;
    return bindTelegramBackButton(anyOpen, () => {
      if (showCertModal) setShowCertModal(false);
      else if (showOcspModal) setShowOcspModal(false);
      else if (showA7SetupSheet) setShowA7SetupSheet(false);
    });
  }, [showCertModal, showOcspModal, showA7SetupSheet]);

  // 3-way IPA Source (`repos` | `file` | `url`) — defaults to `repos` for instant 1-tap installs
  const [ipaMode, setIpaMode] = useState<'repos' | 'file' | 'url'>('repos');
  const [ipaFile, setIpaFile] = useState<File | null>(null);
  const [ipaInfo, setIpaInfo] = useState<ParsedIpaInfo | null>(null);
  const [inspectingIpa, setInspectingIpa] = useState(false);
  const [directIpaUrl, setDirectIpaUrl] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  // Repo Browser
  const [a7shopRepoUrl, setA7shopRepoUrl] = useState(
    'https://a7shop-edge-worker.a7flowdzd.workers.dev/repo/a7shop.json'
  );
  const [a7passShortcutUrl, setA7passShortcutUrl] = useState<string | null>(
    'https://www.icloud.com/shortcuts/c0c9a2f93b1045ad82422195594dc5ab'
  );
  const [curatedRepos, setCuratedRepos] = useState<CuratedRepo[]>([]);
  const [repoUrlInput, setRepoUrlInput] = useState('');
  const [repoName, setRepoName] = useState<string | null>(null);
  const [repoApps, setRepoApps] = useState<RepoApp[]>([]);
  const [repoSearch, setRepoSearch] = useState('');
  const [loadingRepo, setLoadingRepo] = useState(false);

  // Free (No PC) App-First Catalog + A7Pass Invisible Daemon (v1.5.0)
  const [bridgeToken] = useState<string>(() => getOrCreateBridgeToken());
  const [bridgeState, setBridgeState] = useState<BridgeSessionState>({
    connected: false,
    status: 'offline',
  });
  const [connectingBridge, setConnectingBridge] = useState(false);
  const [bridgeTimedOut, setBridgeTimedOut] = useState(false);
  const [sendingBridgeCmd, setSendingBridgeCmd] = useState(false);
  const [activeInstallAppName, setActiveInstallAppName] = useState<string | null>(null);
  const lastCompletedTaskKeyRef = useRef<string>('');
  const [a7StoreReady, setA7StoreReady] = useState<boolean>(() => {
    try {
      return localStorage.getItem('a7store_v151_verified') === '1';
    } catch {
      return false;
    }
  });
  const [selectedFreeApp, setSelectedFreeApp] = useState<{
    name: string;
    downloadUrl?: string;
  } | null>(null);
  const [freeCustomIpaUrl, setFreeCustomIpaUrl] = useState('');
  const [showManualFallback, setShowManualFallback] = useState(false);
  const [freeCatalogApps, setFreeCatalogApps] = useState<RepoApp[]>([]);
  const [freeCatalogLoading, setFreeCatalogLoading] = useState(false);
  const [freeSearch, setFreeSearch] = useState('');

  const markA7StoreReady = (ready: boolean) => {
    setA7StoreReady(ready);
    try {
      localStorage.setItem('a7store_v151_verified', ready ? '1' : '0');
    } catch {
      // ignore storage quota errors
    }
  };

  // Certificate Vault & Dedicated `.p12` Activation Modal State
  const [selectedVaultCertId, setSelectedVaultCertId] = useState<number>(vaultCerts[0]?.id ?? 0);
  const [p12File, setP12File] = useState<File | null>(null);
  const [provFile, setProvFile] = useState<File | null>(null);
  const [p12Password, setP12Password] = useState('');
  const [vaultLabel, setVaultLabel] = useState('');
  const [savingCert, setSavingCert] = useState(false);

  // Collapsible Advanced Customization (collapsed by default)
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customAppName, setCustomAppName] = useState('');
  const [customBundleId, setCustomBundleId] = useState('');
  const [tweakFiles, setTweakFiles] = useState<File[]>([]);
  const [customIconFile, setCustomIconFile] = useState<File | null>(null);

  // Signing Pipeline + Render Free Cold-Start & Async Polling
  const [signing, setSigning] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [slowEngineHint, setSlowEngineHint] = useState(false);
  const lastPrewarmAtRef = useRef<number>(0);
  const prevJobStatusRef = useRef<Map<string, string>>(new Map());

  // OCSP & Provisioning Inspector Modal State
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
    } else if (vaultCerts.length === 0) {
      setOcspSource('file');
    }
  }, [vaultCerts, selectedVaultCertId]);

  useEffect(() => {
    callServerless('getRepos', {})
      .then((res) => {
        if (res.a7shopRepoUrl) setA7shopRepoUrl(res.a7shopRepoUrl);
        if (res.a7passShortcutUrl) setA7passShortcutUrl(res.a7passShortcutUrl);
        setCuratedRepos(res.repos);
      })
      .catch(() => {});
  }, []);

  const edgeOrigin = useMemo(
    () => a7shopRepoUrl.replace(/\/repo\/a7shop\.json$/i, ''),
    [a7shopRepoUrl]
  );
  const freeLoopbackUrl = `${edgeOrigin}/free/loopback.yaml`;
  const clashMiBounceUrl = `${edgeOrigin}/free/launch?target=clashmi`;
  const shortcutsBounceUrl = `${edgeOrigin}/free/launch?target=shortcuts`;
  const sideStoreBounceUrl = `${edgeOrigin}/free/launch?target=sidestore`;
  const freeInstallCmd = `curl -fsSL ${edgeOrigin}/free/install.sh | sh`;
  // Zero-shell-operator pure Python command (avoids a-Shell ios_system `status 2` on ||, &&, ;)
  const daemonCmd = `python3 -c "exec(__import__('urllib.request').request.urlopen('${edgeOrigin}/free/boot.py').read())" ${bridgeToken} ${edgeOrigin}`;
  const bridgeBootstrapCmd = daemonCmd;

  const fetchBridgeState = async () => {
    if (!edgeOrigin.startsWith('https://')) return;
    try {
      const res = await fetch(`${edgeOrigin}/bridge/session/${bridgeToken}/state`, {
        method: 'GET',
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = (await res.json()) as BridgeSessionState;
      setBridgeState(data);
      if (data.connected) {
        setConnectingBridge(false);
        setBridgeTimedOut(false);
        if (!a7StoreReady) markA7StoreReady(true);
      } else if (data.status === 'needs_setup') {
        setConnectingBridge(false);
        setBridgeTimedOut(false);
        if (!a7StoreReady) markA7StoreReady(true);
      } else if (data.status === 'installing_engine') {
        setBridgeTimedOut(false);
      } else if (data.status === 'error') {
        setConnectingBridge(false);
        setBridgeTimedOut(false);
        if (data.message) showToast('error', data.message);
      }

      const task = data.task;
      if (task?.done) {
        const key = `${task.commandId || ''}|${task.title}|${task.step}|${task.error || ''}`;
        if (key && key !== lastCompletedTaskKeyRef.current) {
          lastCompletedTaskKeyRef.current = key;
          setActiveInstallAppName(null);
          if (task.error) {
            haptics.notify('error');
            showToast('error', task.error);
          } else {
            haptics.notify('success');
            showToast('success', task.step || `${task.title} complete!`);
          }
        }
      }
    } catch {
      // keep previous bridge state on transient hiccup
    }
  };

  // Check bridge state once when entering Free tab, and poll every 2.5s while connected or connecting
  useEffect(() => {
    if (signerTab !== 'free') return;
    void fetchBridgeState();
  }, [signerTab, edgeOrigin]);

  useEffect(() => {
    if (signerTab !== 'free') return;
    if (!bridgeState.connected && !connectingBridge && bridgeState.status !== 'installing_engine') {
      return;
    }
    const interval = window.setInterval(() => {
      void fetchBridgeState();
    }, 2500);
    return () => window.clearInterval(interval);
  }, [signerTab, bridgeState.connected, bridgeState.status, connectingBridge, edgeOrigin]);

  // Smart missing-app / timeout watchdog: if daemon hasn't reported back within 25s (and isn't actively installing), surface missing-app check
  useEffect(() => {
    if (!connectingBridge || bridgeState.status === 'installing_engine') return;
    const timer = window.setTimeout(() => {
      setConnectingBridge(false);
      setBridgeTimedOut(true);
    }, 25000);
    return () => window.clearTimeout(timer);
  }, [connectingBridge, bridgeState.status]);

  const sendBridgeCommand = async (payload: {
    action: 'install_url' | 'refresh_all' | 'delete' | 'ping' | 'stop';
    url?: string;
    name?: string;
    bundleId?: string;
  }): Promise<boolean> => {
    setSendingBridgeCmd(true);
    try {
      const res = await fetch(`${edgeOrigin}/bridge/session/${bridgeToken}/cmd`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return false;
      return true;
    } catch {
      return false;
    } finally {
      setSendingBridgeCmd(false);
    }
  };

  const handleConnectEngine = (queuedApp?: { name: string; downloadUrl: string }) => {
    haptics.impact('medium');
    setBridgeTimedOut(false);
    setConnectingBridge(true);
    if (queuedApp) {
      setActiveInstallAppName(queuedApp.name);
      void sendBridgeCommand({
        action: 'install_url',
        url: queuedApp.downloadUrl,
        name: queuedApp.name,
      });
      showToast(
        'info',
        `Connecting A7Pass Engine — ${queuedApp.name} will install in background once returned.`
      );
    } else {
      showToast(
        'info',
        'Connecting A7Pass Engine — Clash Mi VPN & background daemon starting (~1s)...'
      );
    }
    triggerA7PassBridge(edgeOrigin, daemonCmd, 'Connect Engine');
  };

  // Silent Render Free pre-warm ping when entering Cloud OTA (throttled to once per 8 min)
  useEffect(() => {
    if (signerTab !== 'cloud' || !edgeOrigin.startsWith('https://')) return;
    const now = Date.now();
    if (now - lastPrewarmAtRef.current < 8 * 60 * 1000) return;
    lastPrewarmAtRef.current = now;
    fetch(`${edgeOrigin}/engine/ping`, { method: 'GET' }).catch(() => {});
  }, [signerTab, edgeOrigin]);

  // Friendly cold-start notice if signing dispatch or OCSP takes > 5 seconds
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

  // Auto-load A7SHOP Official repo when entering State B Repos view so it is never empty
  useEffect(() => {
    if (
      signerTab === 'cloud' &&
      hasReadyCert &&
      ipaMode === 'repos' &&
      repoApps.length === 0 &&
      !loadingRepo &&
      a7shopRepoUrl.startsWith('https://')
    ) {
      void handleFetchRepo(a7shopRepoUrl, true);
    }
  }, [signerTab, hasReadyCert, ipaMode, a7shopRepoUrl]);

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

  const activeVaultCert = useMemo(
    () => vaultCerts.find((c) => c.id === selectedVaultCertId) ?? vaultCerts[0] ?? null,
    [vaultCerts, selectedVaultCertId]
  );

  const activeCertDisplayName = activeVaultCert
    ? activeVaultCert.label
    : user?.activeCertTier === 'vip'
      ? 'A7SHOP VIP Cert'
      : 'A7SHOP Official Cert';

  const copyTextWithToast = (text: string, successMsg: string) => {
    haptics.impact('light');
    navigator.clipboard
      .writeText(text)
      .then(() => showToast('success', successMsg))
      .catch(() => showToast('info', text));
  };

  const handleInstallFreeApp = (app?: { name: string; downloadUrl?: string }) => {
    haptics.impact('medium');
    if (!a7StoreReady && !bridgeState.connected) {
      setSelectedFreeApp(app ?? null);
      setShowA7SetupSheet(true);
      return;
    }

    // If background daemon is LIVE -> execute 100% silently inside Telegram Mini App!
    if (bridgeState.connected && app?.downloadUrl) {
      if (bridgeState.status === 'busy') {
        showToast('info', 'Another background task is currently running. Please wait.');
        return;
      }
      setActiveInstallAppName(app.name);
      void sendBridgeCommand({
        action: 'install_url',
        url: app.downloadUrl,
        name: app.name,
      }).then((ok) => {
        if (ok) {
          showToast('success', `Installing ${app.name} in background — stay right here!`);
          void fetchBridgeState();
        } else {
          setActiveInstallAppName(null);
          showToast('error', 'Could not reach background engine. Tap Connect Engine.');
        }
      });
      return;
    }

    // Engine installed but currently asleep -> queue app & auto-connect daemon (snaps back via tg://)
    if (app?.downloadUrl) {
      handleConnectEngine({ name: app.name, downloadUrl: app.downloadUrl });
      return;
    }

    // Generic open local A7Store UI (e.g., to pick a local .ipa from iPhone Files)
    showToast('info', 'Opening local A7Store UI...');
    triggerA7PassBridge(edgeOrigin, 'a7store', 'A7Store');
  };

  const handleInstallCustomFreeUrl = () => {
    const clean = freeCustomIpaUrl.trim();
    if (!clean.startsWith('https://')) {
      showToast('error', 'Paste a valid direct https:// .ipa link first.');
      return;
    }
    handleInstallFreeApp({ name: 'Custom IPA', downloadUrl: clean });
  };

  const handleGoToCertStore = () => {
    haptics.impact('light');
    clearToast();
    setSelectedCategory('ios_cert');
    setActiveTab('store');
  };

  const handleFetchRepo = async (explicitUrl?: string, silent = false) => {
    const clean = (explicitUrl ?? repoUrlInput).trim();
    if (!clean.startsWith('https://')) {
      if (!silent) showToast('error', 'Enter a valid HTTPS AltStore or Feather repository URL.');
      return;
    }
    if (loadingRepo) return;

    if (!silent) haptics.impact('light');
    setRepoUrlInput(clean);
    setLoadingRepo(true);
    try {
      const res = await callServerless('fetchRepoApps', { repoUrl: clean });
      setRepoName(res.repoName);
      setRepoApps(res.apps);
      if (!silent && res.apps.length === 0) {
        showToast('info', 'No downloadable .ipa apps found in this repository.');
      }
    } catch (err) {
      if (!silent) {
        showToast(
          'error',
          err instanceof ServerlessEndpointError ? err.message : 'Failed to load repository.'
        );
      }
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
        'File exceeds current 200 MB Cloud OTA limit. Choose a smaller .ipa or use Free (No PC).'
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

  // Dedicated Step 1: Verify & Save `.p12` + `.mobileprovision` into Personal Vault -> enters State B
  const handleSaveAndActivateCert = async () => {
    if (savingCert) return;
    if (!p12File || !provFile) {
      showToast('error', 'Select both your .p12 and .mobileprovision files first.');
      return;
    }

    haptics.impact('medium');
    setSavingCert(true);
    try {
      const label = vaultLabel.trim() || p12File.name.replace(/\.p12$/i, '');
      const saved = await callServerless('saveUserCertificate', {
        label,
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
      setSelectedVaultCertId(saved.certificate.id);
      setP12File(null);
      setProvFile(null);
      setP12Password('');
      setVaultLabel('');
      setShowCertModal(false);
      haptics.notify('success');
      showToast('success', `"${label}" activated! You're ready to sign and install apps.`);
    } catch (err) {
      showToast(
        'error',
        err instanceof ServerlessEndpointError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Could not save certificate.'
      );
    } finally {
      setSavingCert(false);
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

  // State B Signing Flow (guaranteed to have an active cert)
  const executeSigningFlow = async (overrideRemote?: {
    url: string;
    appName?: string;
    bundleId?: string;
  }) => {
    if (!hasReadyCert) {
      setShowCertModal(true);
      return;
    }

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

    haptics.impact('medium');
    setSigning(true);
    setUploadPct(null);
    try {
      const resolvedCertSource: CertSource = activeVaultCert
        ? 'vault'
        : user?.activeCertTier === 'vip'
          ? 'managed_vip'
          : 'managed_basic';

      const res = await callServerless('createSigningJob', {
        ...(isRemote
          ? { sourceIpaUrl: remoteUrl }
          : { filename: ipaFile!.name, fileSizeBytes: ipaFile!.size }),
        certSource: resolvedCertSource,
        vaultCertId: activeVaultCert?.id,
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
      if (customIconFile && res.uploadUrls.iconUploadUrl) {
        await uploadFileToPresignedUrl(res.uploadUrls.iconUploadUrl, customIconFile, {
          contentType: customIconFile.type || 'image/png',
        });
      }

      try {
        const triggered = await callServerless('triggerSigningJob', {
          jobUuid: res.job.jobUuid,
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
            : 'Signing engine unavailable — please retry shortly.'
        );
      }

      setIpaFile(null);
      setIpaInfo(null);
      setDirectIpaUrl('');
      setCustomAppName('');
      setCustomBundleId('');
      setTweakFiles([]);
      setCustomIconFile(null);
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

  const handleRunOcspCheck = async () => {
    if (ocspLoading) return;
    if (ocspSource === 'file' && !ocspP12File) {
      showToast('error', 'Upload a .p12 certificate file to check with Apple OCSP.');
      return;
    }
    if (ocspSource === 'vault' && vaultCerts.length === 0) {
      showToast('error', 'No saved certificate yet. Switch to Upload .p12 File.');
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

  return (
    <div className="space-y-4 pb-28">
      {/* Top 2-Mode Apple Segmented Control: Cloud OTA (1-Year) vs Free (No PC) */}
      <div
        className="grid grid-cols-2 gap-1.5 rounded-[20px] p-1.5"
        style={{
          background: 'var(--lg-seg-bg)',
          border: '1px solid var(--lg-border-strong)',
        }}
      >
        <button
          type="button"
          onClick={() => switchSignerTab('cloud')}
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
          onClick={() => switchSignerTab('free')}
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
          TAB 1: CLOUD OTA (1-YEAR) — STRICT SINGLE-FOCUS STATES (A OR B)
         ==================================================================== */}
      {signerTab === 'cloud' && (
        <>
          {/* STATE A: NO ACTIVE CERTIFICATE — ONE CLEAN CARD ONLY (ZERO DEAD-ENDS) */}
          {!hasReadyCert ? (
            <div className="space-y-3">
              {/* Subtle Top Utility Header (`OCSP Check` only) */}
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => {
                    haptics.selection();
                    setShowOcspModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] font-semibold"
                  style={{
                    background: 'var(--lg-btn-sec-bg)',
                    border: '1px solid var(--lg-btn-sec-border)',
                    color: 'var(--lg-btn-sec-text)',
                  }}
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                  <span>OCSP Check</span>
                </button>
              </div>

              <LiquidGlassCard elevated className="p-6 text-center space-y-5">
                <div className="mx-auto h-14 w-14 rounded-[20px] bg-gradient-to-br from-sky-500 to-blue-600 flex items-center justify-center shadow-[0_12px_28px_-8px_rgba(2,132,199,0.55)]">
                  <ShieldCheck className="h-7 w-7 text-white" />
                </div>

                <div className="space-y-1.5">
                  <h2 className="text-[19px] font-bold tracking-tight">1-Year Cloud Signing</h2>
                  <p
                    className="text-[13px] leading-relaxed max-w-[290px] mx-auto"
                    style={{ color: 'var(--lg-text-secondary)' }}
                  >
                    Install any IPA directly in Telegram — no VPN, no 7-day refresh.
                  </p>
                </div>

                <div className="space-y-2.5 pt-1">
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    transition={LIQUID_SPRING}
                    onClick={handleGoToCertStore}
                    className="w-full rounded-full py-3.5 px-4 flex items-center justify-center gap-2 text-[14px] font-semibold text-white bg-gradient-to-r from-sky-500 to-blue-600 shadow-[0_10px_26px_-8px_rgba(2,132,199,0.6)]"
                  >
                    <Store className="h-4 w-4" />
                    <span>Get 1-Year Certificate</span>
                  </motion.button>

                  <button
                    type="button"
                    onClick={() => {
                      haptics.selection();
                      setShowCertModal(true);
                    }}
                    className="w-full rounded-full py-2.5 px-4 flex items-center justify-center gap-1.5 text-[12.5px] font-semibold"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    <FileKey2 className="h-4 w-4 text-sky-600 shrink-0" />
                    <span>Use My Own .p12 Certificate</span>
                  </button>
                </div>
              </LiquidGlassCard>
            </div>
          ) : (
            /* STATE B: ACTIVE CERTIFICATE READY — COMPACT STATUS + SINGLE SIGNER CARD */
            <div className="space-y-4">
              {/* Compact Green Ready Bar + Manage & OCSP Utility Pills */}
              <div className="flex items-center justify-between gap-2">
                <div
                  className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 min-w-0"
                  style={{
                    background: 'var(--lg-success-bg)',
                    border: '1px solid var(--lg-success-border)',
                    color: 'var(--lg-success-text)',
                  }}
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="text-[11.5px] font-bold truncate">
                    Ready • {activeCertDisplayName}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      haptics.selection();
                      setShowCertModal(true);
                    }}
                    className="rounded-full px-2.5 py-1.5 text-[11px] font-semibold"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    Switch / Manage
                  </button>
                  <button
                    type="button"
                    aria-label="OCSP Check"
                    onClick={() => {
                      haptics.selection();
                      setShowOcspModal(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[11px] font-semibold"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    <ShieldCheck className="h-3.5 w-3.5 text-sky-600" />
                    <span>OCSP</span>
                  </button>
                </div>
              </div>

              {/* Main Single Focused Card: Install iOS App */}
              <LiquidGlassCard elevated className="p-4 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[17px] font-bold tracking-tight">Install iOS App</h2>
                    <p className="text-[12px]" style={{ color: 'var(--lg-text-secondary)' }}>
                      Fast OTA • Up to 200 MB
                    </p>
                  </div>
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10.5px] font-bold shrink-0"
                    style={{
                      background: 'var(--lg-success-bg)',
                      border: '1px solid var(--lg-success-border)',
                      color: 'var(--lg-success-text)',
                    }}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    Cloud Engine
                  </span>
                </div>

                {/* 3-Tab IPA Source Switcher (`Repos` default | `Upload` | `URL`) */}
                <div
                  className="grid grid-cols-3 gap-1 rounded-full p-1"
                  style={{
                    background: 'var(--lg-input-bg)',
                    border: '1px solid var(--lg-border)',
                  }}
                >
                  {(
                    [
                      { id: 'repos', label: 'Repos', icon: AppWindow },
                      { id: 'file', label: 'Upload', icon: UploadCloud },
                      { id: 'url', label: 'URL', icon: Globe },
                    ] as const
                  ).map((tab) => {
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
                                repoUrlInput === repo.url
                                  ? 'var(--lg-pill-active)'
                                  : 'var(--lg-surface-subtle)',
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
                        placeholder="Paste AltStore / Feather repo URL..."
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

                    {loadingRepo && repoApps.length === 0 ? (
                      <div className="py-6 flex flex-col items-center gap-2">
                        <Sparkles className="h-5 w-5 text-sky-500 animate-spin" />
                        <p className="text-[12px]" style={{ color: 'var(--lg-text-secondary)' }}>
                          Loading repository apps...
                        </p>
                      </div>
                    ) : (
                      repoApps.length > 0 && (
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

                          <div className="max-h-64 overflow-y-auto space-y-2 pr-0.5">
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
                                    <div className="h-9 w-9 rounded-[10px] bg-sky-500/15 border border-sky-400/30 flex items-center justify-center shrink-0">
                                      <AppWindow className="h-4 w-4 text-sky-500" />
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <p className="text-[12.5px] font-semibold truncate">
                                      {app.name}
                                    </p>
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
                                  className="shrink-0 rounded-full px-3 py-1.5 text-[11px] font-bold text-white bg-sky-600 disabled:opacity-45"
                                >
                                  Sign &amp; Install
                                </motion.button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )
                    )}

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
                          <div className="h-10 w-10 rounded-[14px] bg-sky-500/15 border border-sky-400/35 flex items-center justify-center shrink-0">
                            <FileArchive className="h-5 w-5 text-sky-500" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-[13.5px] font-semibold truncate">{ipaFile.name}</p>
                            <p className="text-[11.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                              {formatBytes(ipaFile.size)} •{' '}
                              {inspectingIpa ? 'Reading app info...' : 'Tap to change'}
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center gap-1.5">
                          <UploadCloud className="h-7 w-7 text-sky-500" />
                          <p className="text-[13.5px] font-medium">Choose .IPA file to install</p>
                          <p className="text-[11.5px]" style={{ color: 'var(--lg-text-muted)' }}>
                            Instant local check • Up to 200 MB
                          </p>
                        </div>
                      )}
                    </div>

                    {ipaInfo &&
                      (ipaInfo.displayName || ipaInfo.bundleId || ipaInfo.isEncryptedFairPlay) && (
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
                              <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold bg-sky-500/15 text-sky-500 shrink-0">
                                v{ipaInfo.version}
                              </span>
                            )}
                          </div>
                          {ipaInfo.bundleId && (
                            <p
                              className="font-mono text-[11px] truncate"
                              style={{ color: 'var(--lg-text-secondary)' }}
                            >
                              {ipaInfo.bundleId}
                              {ipaInfo.minOsVersion ? ` • iOS ${ipaInfo.minOsVersion}+` : ''}
                            </p>
                          )}
                          {ipaInfo.isEncryptedFairPlay && (
                            <p className="flex items-center gap-1.5 text-[11.5px] font-medium text-amber-500 pt-1">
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

                {/* Collapsible Advanced Customization + Single Sign & Install CTA */}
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
                        <SlidersHorizontal className="h-3.5 w-3.5 text-sky-500" />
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
                              <Layers className="h-4 w-4 text-indigo-500 shrink-0" />
                              <span className="truncate">
                                {tweakFiles.length > 0
                                  ? `${tweakFiles.length} tweak(s)`
                                  : 'Inject .dylib / .deb'}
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
                              <ImagePlus className="h-4 w-4 text-cyan-500 shrink-0" />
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
                          <span>Sign &amp; Install</span>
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

              {/* Recent OTA Builds — ONLY rendered when user actually has builds */}
              {signingJobs.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between px-1">
                    <h3 className="text-[13.5px] font-semibold">Recent OTA Builds</h3>
                    <span className="text-[11px]" style={{ color: 'var(--lg-text-muted)' }}>
                      Expires after 24h
                    </span>
                  </div>

                  {signingJobs.map((job) => (
                    <LiquidGlassCard key={job.jobUuid} className="p-3.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[13.5px] font-semibold truncate">
                            {job.customAppName || job.originalFilename}
                          </p>
                          <p
                            className="text-[11px] truncate"
                            style={{ color: 'var(--lg-text-secondary)' }}
                          >
                            {job.customBundleId || job.originalFilename} •{' '}
                            {formatBytes(job.fileSizeBytes)}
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
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* ====================================================================
          TAB 2: FREE (NO PC) — A7PASS INVISIBLE DAEMON IN-TELEGRAM STORE
         ==================================================================== */}
      {signerTab === 'free' && (
        <div className="space-y-3.5">
          {/* Top Live Background Engine Control Card */}
          <LiquidGlassCard className="p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="h-10 w-10 rounded-[14px] flex items-center justify-center shrink-0"
                  style={{
                    background: bridgeState.connected
                      ? 'var(--lg-success-bg)'
                      : bridgeState.status === 'error'
                        ? 'rgba(244, 63, 94, 0.14)'
                        : bridgeState.status === 'needs_setup'
                          ? 'rgba(245, 158, 11, 0.16)'
                          : '#0284c7',
                    border: bridgeState.connected
                      ? '1px solid var(--lg-success-border)'
                      : bridgeState.status === 'error'
                        ? '1px solid rgba(244, 63, 94, 0.35)'
                        : bridgeState.status === 'needs_setup'
                          ? '1px solid rgba(245, 158, 11, 0.4)'
                          : 'none',
                  }}
                >
                  {bridgeState.connected ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                  ) : connectingBridge || bridgeState.status === 'installing_engine' ? (
                    <Sparkles className="h-5 w-5 text-white animate-spin" />
                  ) : bridgeState.status === 'error' ? (
                    <XCircle className="h-5 w-5 text-rose-500" />
                  ) : bridgeState.status === 'needs_setup' ? (
                    <AlertTriangle className="h-5 w-5 text-amber-500" />
                  ) : (
                    <Terminal className="h-5 w-5 text-white" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <p className="text-[13px] font-bold leading-snug truncate">
                      {bridgeState.connected
                        ? 'Engine Connected'
                        : bridgeState.status === 'installing_engine'
                          ? 'Installing A7Store v1.5.1...'
                          : connectingBridge
                            ? 'Connecting Engine...'
                            : bridgeState.status === 'error'
                              ? 'Engine Launch Error'
                              : bridgeState.status === 'needs_setup'
                                ? '1-Time Setup Needed'
                                : 'A7Pass Background Engine'}
                    </p>
                    {bridgeState.connected ? (
                      <span
                        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold shrink-0"
                        style={{
                          background: 'var(--lg-success-bg)',
                          color: 'var(--lg-success-text)',
                          border: '1px solid var(--lg-success-border)',
                        }}
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                        Background Active
                      </span>
                    ) : (
                      iosInfo.supportsPcFreePairing && (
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
                      )
                    )}
                  </div>
                  <p
                    className="text-[11.5px] truncate"
                    style={{ color: 'var(--lg-text-secondary)' }}
                  >
                    {bridgeState.connected
                      ? `${bridgeState.deviceName || 'iPhone'} • v${bridgeState.version || '1.5.1'} • Stay inside Telegram`
                      : bridgeState.status === 'installing_engine'
                        ? bridgeState.message || 'Downloading & activating A7Store v1.5.1...'
                        : bridgeState.status === 'error'
                          ? bridgeState.message || 'Could not start A7Store daemon.'
                          : bridgeState.status === 'needs_setup'
                            ? 'Finish one-time Pairing & Apple ID in A7Store'
                            : a7StoreReady
                              ? 'Tap Connect Engine to install apps silently in-app'
                              : '3-tap setup once • Silent background installs'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {bridgeState.connected ? (
                  <button
                    type="button"
                    disabled={sendingBridgeCmd}
                    onClick={() => {
                      haptics.impact('light');
                      void sendBridgeCommand({ action: 'stop' }).then(() => {
                        setBridgeState({ connected: false, status: 'offline' });
                        showToast('info', 'Background engine stopped.');
                      });
                    }}
                    className="rounded-full px-3 py-1.5 text-[11px] font-bold text-rose-600"
                    style={{
                      background: 'rgba(244, 63, 94, 0.12)',
                      border: '1px solid rgba(244, 63, 94, 0.3)',
                    }}
                  >
                    Stop
                  </button>
                ) : a7StoreReady ? (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    transition={LIQUID_SPRING}
                    onClick={() => handleConnectEngine()}
                    className="rounded-full px-3.5 py-2 text-[11.5px] font-bold text-white bg-emerald-600 shadow-sm"
                  >
                    {connectingBridge ? 'Waiting...' : 'Connect Engine'}
                  </motion.button>
                ) : (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    transition={LIQUID_SPRING}
                    onClick={() => {
                      haptics.selection();
                      setSelectedFreeApp(null);
                      setShowA7SetupSheet(true);
                    }}
                    className="rounded-full px-3.5 py-2 text-[12px] font-bold text-white bg-gradient-to-r from-sky-500 to-blue-600 shadow-sm"
                  >
                    Setup (3 Taps)
                  </motion.button>
                )}

                {a7StoreReady && (
                  <button
                    type="button"
                    onClick={() => {
                      haptics.selection();
                      setSelectedFreeApp(null);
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
                )}
              </div>
            </div>

            {/* Explicit Bootstrap / Daemon Error Box (immediate feedback from boot.py) */}
            {!bridgeState.connected && bridgeState.status === 'error' && bridgeState.message && (
              <div
                className="rounded-[14px] p-3 flex items-start gap-2 text-[11.5px]"
                style={{
                  background: 'rgba(244, 63, 94, 0.14)',
                  border: '1px solid rgba(244, 63, 94, 0.35)',
                }}
              >
                <XCircle className="h-4 w-4 text-rose-500 shrink-0 mt-0.5" />
                <p className="leading-snug break-words min-w-0 flex-1">{bridgeState.message}</p>
              </div>
            )}

            {/* Missing App / Shortcut Not Detected Diagnostic (triggers if no heartbeat after 25s) */}
            {!bridgeState.connected && !connectingBridge && bridgeTimedOut && (
              <div
                className="rounded-[16px] p-3 space-y-2.5 text-[11.5px]"
                style={{
                  background: 'rgba(245, 158, 11, 0.14)',
                  border: '1px solid rgba(245, 158, 11, 0.35)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="font-bold text-[12px]">
                        Engine Didn&apos;t Respond — Quick App Check
                      </p>
                      <p className="leading-snug mt-0.5" style={{ color: 'var(--lg-text-secondary)' }}>
                        If one of the helper apps or Shortcut is missing on your iPhone, install it
                        below, then tap Retry:
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Dismiss check"
                    onClick={() => setBridgeTimedOut(false)}
                    className="h-6 w-6 rounded-full flex items-center justify-center shrink-0"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      openExternalSafariLink('https://apps.apple.com/app/a-shell-mini/id1543537943')
                    }
                    className="rounded-[10px] py-1.5 px-2 font-semibold text-center truncate"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    1. a-Shell mini
                  </button>
                  <button
                    type="button"
                    onClick={() => openExternalSafariLink(clashMiBounceUrl)}
                    className="rounded-[10px] py-1.5 px-2 font-semibold text-center truncate"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    2. Clash Mi VPN
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBridgeTimedOut(false);
                      setShowA7SetupSheet(true);
                    }}
                    className="rounded-[10px] py-1.5 px-2 font-bold text-white bg-sky-600 text-center truncate"
                  >
                    3. Fix Shortcut
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => handleConnectEngine()}
                  className="w-full rounded-full py-2 font-bold text-white bg-emerald-600 text-[12px]"
                >
                  Retry Connect Engine
                </button>
              </div>
            )}

            {/* Explicit Wi-Fi / Clash Mi VPN Diagnostic Banner */}
            {bridgeState.connected && bridgeState.networkError && bridgeState.networkMessage && (
              <div
                className="rounded-[14px] p-2.5 flex items-center justify-between gap-2 text-[11.5px]"
                style={{
                  background: 'rgba(245, 158, 11, 0.14)',
                  border: '1px solid rgba(245, 158, 11, 0.35)',
                }}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
                  <p className="leading-snug">{bridgeState.networkMessage}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    haptics.impact('light');
                    void sendBridgeCommand({ action: 'ping' }).then(() => void fetchBridgeState());
                  }}
                  className="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold bg-amber-500 text-slate-950"
                >
                  Recheck
                </button>
              </div>
            )}

            {/* Live Background Task Progress Bar (Rendered right inside Telegram Mini App!) */}
            {bridgeState.task && !bridgeState.task.done && (
              <div
                className="rounded-[16px] p-3 space-y-2"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-accent-solid)',
                }}
              >
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-bold flex items-center gap-1.5 truncate">
                    <Sparkles className="h-3.5 w-3.5 text-sky-500 animate-spin shrink-0" />
                    <span className="truncate">{bridgeState.task.title || 'Working...'}</span>
                  </span>
                  {typeof bridgeState.task.progress === 'number' && (
                    <span className="font-mono text-[11px] font-bold text-sky-500 shrink-0">
                      {bridgeState.task.progress}%
                    </span>
                  )}
                </div>
                <p className="text-[11px] truncate" style={{ color: 'var(--lg-text-secondary)' }}>
                  {bridgeState.task.step || 'Running silently in background...'}
                </p>
                <div className="h-1.5 w-full rounded-full overflow-hidden bg-slate-400/25">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-sky-500 to-emerald-500 transition-all duration-500"
                    style={{
                      width: `${
                        typeof bridgeState.task.progress === 'number'
                          ? Math.max(8, Math.min(100, bridgeState.task.progress))
                          : 45
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}
          </LiquidGlassCard>

          {/* Main Interactive Live App Catalog (`a7shop.json`) */}
          <LiquidGlassCard elevated className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-[16px] font-bold tracking-tight">A7Store Free Catalog</h2>
                <p className="text-[11.5px]" style={{ color: 'var(--lg-text-secondary)' }}>
                  {bridgeState.connected
                    ? '1-tap silent background installs • Stay in Telegram'
                    : 'Live apps from A7SHOP Official Repo • 0 DZD'}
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
                {filteredFreeApps.map((app) => {
                  const isInstallingThis =
                    Boolean(bridgeState.task && !bridgeState.task.done) &&
                    (activeInstallAppName === app.name ||
                      bridgeState.task?.title.toLowerCase().includes(app.name.toLowerCase()));
                  const pct =
                    isInstallingThis && typeof bridgeState.task?.progress === 'number'
                      ? bridgeState.task.progress
                      : null;

                  return (
                    <div
                      key={`${app.bundleId}-${app.version}`}
                      className="rounded-[18px] p-3 space-y-2"
                      style={{
                        background: 'var(--lg-surface-subtle)',
                        border: `1px solid ${isInstallingThis ? 'var(--lg-accent-solid)' : 'var(--lg-border-strong)'}`,
                      }}
                    >
                      <div className="flex items-center justify-between gap-3">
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
                          disabled={sendingBridgeCmd || (bridgeState.status === 'busy' && !isInstallingThis)}
                          onClick={() =>
                            handleInstallFreeApp({
                              name: app.name,
                              downloadUrl: app.downloadUrl,
                            })
                          }
                          className="shrink-0 rounded-full px-3.5 py-2 text-[12px] font-bold text-white bg-emerald-600 shadow-sm disabled:opacity-45"
                        >
                          {isInstallingThis
                            ? pct !== null
                              ? `${pct}%`
                              : 'Installing...'
                            : 'Install Free'}
                        </motion.button>
                      </div>

                      {isInstallingThis && bridgeState.task && (
                        <div className="space-y-1 pt-0.5">
                          <p className="text-[11px] truncate" style={{ color: 'var(--lg-accent)' }}>
                            {bridgeState.task.step || 'Installing silently in background...'}
                          </p>
                          <div className="h-1.5 w-full rounded-full overflow-hidden bg-slate-400/25">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-sky-500 to-emerald-500 transition-all duration-500"
                              style={{ width: `${pct !== null ? Math.max(8, pct) : 45}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Direct Custom `.ipa` URL 1-Tap Bridge Bar */}
            <div
              className="rounded-[16px] p-3 space-y-2"
              style={{
                background: 'var(--lg-surface-subtle)',
                border: '1px solid var(--lg-border-strong)',
              }}
            >
              <p className="text-[11.5px] font-bold" style={{ color: 'var(--lg-text-secondary)' }}>
                Install Any Direct .IPA Link (0 DZD)
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="url"
                  value={freeCustomIpaUrl}
                  onChange={(e) => setFreeCustomIpaUrl(e.target.value)}
                  placeholder="https://example.com/App.ipa"
                  className="liquid-input flex-1 rounded-full px-3.5 py-2 text-[12px]"
                />
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.95 }}
                  transition={LIQUID_SPRING}
                  disabled={sendingBridgeCmd || bridgeState.status === 'busy'}
                  onClick={handleInstallCustomFreeUrl}
                  className="shrink-0 rounded-full px-3.5 py-2 text-[11.5px] font-bold text-white bg-sky-600 disabled:opacity-45"
                >
                  Install
                </motion.button>
              </div>
            </div>

            <div
              className="rounded-[14px] px-3 py-2.5 flex items-center justify-between gap-2 text-[11.5px]"
              style={{
                background: 'var(--lg-btn-sec-bg)',
                border: '1px solid var(--lg-btn-sec-border)',
              }}
            >
              <span style={{ color: 'var(--lg-text-secondary)' }}>
                Have a local <strong>.ipa</strong> in iPhone Files? Open <strong>A7Store</strong> &amp; tap{' '}
                <strong>Add IPA</strong>.
              </span>
              <button
                type="button"
                onClick={() => handleInstallFreeApp()}
                className="shrink-0 font-bold underline"
                style={{ color: 'var(--lg-accent)' }}
              >
                Open
              </button>
            </div>
          </LiquidGlassCard>

          {/* My Installed Apps (7-Day) + 1-Tap Background Refresh All */}
          {bridgeState.installedApps && bridgeState.installedApps.length > 0 && (
            <LiquidGlassCard className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-[15px] font-bold tracking-tight">My Installed Apps</h3>
                  <p className="text-[11px]" style={{ color: 'var(--lg-text-secondary)' }}>
                    7-day free sideloaded apps • Renew silently in background
                  </p>
                </div>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.95 }}
                  transition={LIQUID_SPRING}
                  disabled={!bridgeState.connected || sendingBridgeCmd || bridgeState.status === 'busy'}
                  onClick={() => {
                    haptics.impact('medium');
                    void sendBridgeCommand({ action: 'refresh_all' }).then((ok) => {
                      if (ok) {
                        showToast('success', 'Refreshing all 7-day apps silently in background...');
                        void fetchBridgeState();
                      }
                    });
                  }}
                  className="shrink-0 rounded-full px-3 py-1.5 text-[11.5px] font-bold text-white bg-sky-600 disabled:opacity-45"
                >
                  Refresh All
                </motion.button>
              </div>

              <div className="space-y-2">
                {bridgeState.installedApps.map((app) => (
                  <div
                    key={app.bundleId}
                    className="rounded-[14px] p-2.5 flex items-center justify-between gap-2.5"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border)',
                    }}
                  >
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold truncate">{app.name}</p>
                      <p className="text-[11px] truncate" style={{ color: 'var(--lg-text-secondary)' }}>
                        {app.version ? `v${app.version} • ` : ''}
                        {app.originalId}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className="rounded-full px-2 py-0.5 text-[10.5px] font-bold"
                        style={{
                          background:
                            app.daysLeft <= 2 ? 'rgba(245, 158, 11, 0.16)' : 'var(--lg-success-bg)',
                          color: app.daysLeft <= 2 ? '#d97706' : 'var(--lg-success-text)',
                          border:
                            app.daysLeft <= 2
                              ? '1px solid rgba(245, 158, 11, 0.35)'
                              : '1px solid var(--lg-success-border)',
                        }}
                      >
                        {app.daysLeft}d left
                      </span>
                      {bridgeState.connected && (
                        <button
                          type="button"
                          aria-label={`Delete ${app.name}`}
                          disabled={bridgeState.status === 'busy'}
                          onClick={() => {
                            haptics.impact('light');
                            void sendBridgeCommand({
                              action: 'delete',
                              bundleId: app.bundleId,
                              name: app.name,
                            }).then((ok) => {
                              if (ok) {
                                showToast('info', `Removing ${app.name} in background...`);
                                void fetchBridgeState();
                              }
                            });
                          }}
                          className="h-7 w-7 rounded-full flex items-center justify-center text-rose-500 disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </LiquidGlassCard>
          )}
        </div>
      )}

      {/* ====================================================================
          BOTTOM SHEET 1: CERTIFICATE MANAGER & `.p12` ACTIVATION MODAL
         ==================================================================== */}
      <AnimatePresence>
        {showCertModal && (
          <div className="fixed inset-0 z-50 flex items-end justify-center">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setShowCertModal(false)}
              className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
            />

            <motion.div
              initial={{ y: '100%', opacity: 0.85 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: '100%', opacity: 0.85 }}
              transition={LIQUID_SPRING}
              className="liquid-glass-elevated relative z-10 w-full max-w-[430px] rounded-t-[32px] px-5 pt-3 max-h-[88vh] overflow-y-auto space-y-4"
              style={{ paddingBottom: 'calc(var(--safe-bottom) + 22px)' }}
            >
              <div className="mx-auto h-1 w-10 rounded-full bg-slate-400/50" />

              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-[18px] font-bold tracking-tight">
                    {vaultCerts.length > 0 ? 'Manage Certificates' : 'Activate .p12 Certificate'}
                  </h2>
                  <p className="text-[12px] mt-0.5" style={{ color: 'var(--lg-text-secondary)' }}>
                    Encrypted with AES-256 in your Personal Vault for 1-tap cloud signing.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close certificate sheet"
                  onClick={() => setShowCertModal(false)}
                  className="h-8 w-8 rounded-full flex items-center justify-center shrink-0"
                  style={{
                    background: 'var(--lg-btn-sec-bg)',
                    border: '1px solid var(--lg-btn-sec-border)',
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Saved Vault Certificates Switcher */}
              {vaultCerts.length > 0 && (
                <div className="space-y-2">
                  <p
                    className="text-[11px] font-bold uppercase tracking-wider"
                    style={{ color: 'var(--lg-text-muted)' }}
                  >
                    Saved Certificates
                  </p>
                  {vaultCerts.map((cert) => {
                    const selected = activeVaultCert?.id === cert.id;
                    return (
                      <div
                        key={cert.id}
                        onClick={() => {
                          haptics.selection();
                          setSelectedVaultCertId(cert.id);
                          setShowCertModal(false);
                        }}
                        className="rounded-[16px] p-3 flex items-center justify-between gap-2 cursor-pointer"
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
                            <span className="text-[13px] font-semibold truncate">{cert.label}</span>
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
                          className="h-8 w-8 rounded-full flex items-center justify-center text-rose-500 shrink-0"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Upload & Activate New .p12 Form */}
              <div className="space-y-2.5">
                {vaultCerts.length > 0 && (
                  <p
                    className="text-[11px] font-bold uppercase tracking-wider pt-1"
                    style={{ color: 'var(--lg-text-muted)' }}
                  >
                    Add New .p12 Certificate
                  </p>
                )}

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => p12InputRef.current?.click()}
                    className="liquid-input rounded-[16px] p-3 text-left flex items-center gap-2"
                  >
                    <FileKey2 className="h-4 w-4 text-sky-500 shrink-0" />
                    <span className="text-[12px] truncate">
                      {p12File ? p12File.name : 'Upload .p12'}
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
                    <ShieldCheck className="h-4 w-4 text-emerald-500 shrink-0" />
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
                  placeholder=".p12 password (leave blank if none)"
                  className="liquid-input w-full rounded-[14px] px-3.5 py-2.5 text-[13px]"
                />

                <input
                  type="text"
                  value={vaultLabel}
                  onChange={(e) => setVaultLabel(e.target.value)}
                  placeholder="Optional nickname (e.g. My iPhone Cert)"
                  className="liquid-input w-full rounded-[14px] px-3.5 py-2.5 text-[13px]"
                />

                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  transition={LIQUID_SPRING}
                  disabled={savingCert || !p12File || !provFile}
                  onClick={() => void handleSaveAndActivateCert()}
                  className="w-full rounded-full py-3.5 px-4 flex items-center justify-center gap-2 text-[14px] font-semibold text-white bg-gradient-to-r from-sky-500 to-blue-600 shadow-[0_10px_26px_-8px_rgba(2,132,199,0.6)] disabled:opacity-45"
                >
                  {savingCert ? (
                    <>
                      <Sparkles className="h-4 w-4 animate-spin" />
                      <span>Saving &amp; Activating...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4" />
                      <span>Verify &amp; Save Certificate</span>
                    </>
                  )}
                </motion.button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ====================================================================
          BOTTOM SHEET 2: CERTIFICATE INSPECTOR (ON-DEMAND OCSP CHECK)
         ==================================================================== */}
      <AnimatePresence>
        {showOcspModal && (
          <div className="fixed inset-0 z-50 flex items-end justify-center">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setShowOcspModal(false)}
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
                  <h2 className="text-[18px] font-bold tracking-tight">Certificate Inspector</h2>
                  <p className="text-[12px] mt-0.5" style={{ color: 'var(--lg-text-secondary)' }}>
                    Live Apple WWDR OCSP revoke check &amp; UDID verification.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close inspector sheet"
                  onClick={() => setShowOcspModal(false)}
                  className="h-8 w-8 rounded-full flex items-center justify-center shrink-0"
                  style={{
                    background: 'var(--lg-btn-sec-bg)',
                    border: '1px solid var(--lg-btn-sec-border)',
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {vaultCerts.length > 0 && (
                <div
                  className="grid grid-cols-2 gap-1 rounded-full p-0.5 text-[11.5px] font-semibold"
                  style={{
                    background: 'var(--lg-input-bg)',
                    border: '1px solid var(--lg-border)',
                  }}
                >
                  {(['vault', 'file'] as const).map((src) => (
                    <button
                      key={src}
                      type="button"
                      onClick={() => setOcspSource(src)}
                      className="rounded-full py-1.5"
                      style={{
                        background: ocspSource === src ? 'var(--lg-pill-active)' : 'transparent',
                        color:
                          ocspSource === src ? 'var(--lg-text-primary)' : 'var(--lg-text-muted)',
                      }}
                    >
                      {src === 'vault' ? 'Saved Certificate' : 'Upload .p12 File'}
                    </button>
                  ))}
                </div>
              )}

              {ocspSource === 'file' || vaultCerts.length === 0 ? (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => ocspP12Ref.current?.click()}
                      className="liquid-input rounded-[14px] px-3 py-2.5 flex items-center gap-2 text-[12px]"
                    >
                      <FileKey2 className="h-4 w-4 text-sky-500 shrink-0" />
                      <span className="truncate">
                        {ocspP12File ? ocspP12File.name : 'Upload .p12'}
                      </span>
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
                      <ShieldCheck className="h-4 w-4 text-emerald-500 shrink-0" />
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
                      className="liquid-input flex-1 rounded-full px-3.5 py-2.5 text-[12.5px]"
                    />
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.95 }}
                      transition={LIQUID_SPRING}
                      disabled={ocspLoading}
                      onClick={() => void handleRunOcspCheck()}
                      className="rounded-full px-5 py-2.5 text-[12.5px] font-semibold text-white bg-sky-600 shrink-0 disabled:opacity-45"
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
                  onClick={() => void handleRunOcspCheck()}
                  className="w-full rounded-full py-3 text-[13px] font-semibold text-white bg-sky-600 disabled:opacity-45"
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
                        <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                      ) : (
                        <ShieldAlert className="h-4 w-4 text-rose-500 shrink-0 mt-0.5" />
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
                    <span className="rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold bg-sky-500/15 text-sky-500 shrink-0">
                      {ocspResult.daysRemaining}d left
                    </span>
                  </div>

                  {ocspResult.revocationTime && (
                    <p className="text-[11px] text-rose-500">
                      Revoked: {ocspResult.revocationTime}
                      {ocspResult.revocationReason ? ` (${ocspResult.revocationReason})` : ''}
                    </p>
                  )}

                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    {ocspResult.certMatchesProfile !== null && (
                      <div className="flex items-center gap-1.5">
                        {ocspResult.certMatchesProfile ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                        )}
                        <span>
                          {ocspResult.certMatchesProfile ? 'Cert matches profile' : 'Profile mismatch'}
                        </span>
                      </div>
                    )}
                    {ocspResult.udidMatched !== null && (
                      <div className="flex items-center gap-1.5">
                        {ocspResult.udidMatched ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 text-rose-500 shrink-0" />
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
          </div>
        )}
      </AnimatePresence>

      {/* ====================================================================
          BOTTOM SHEET 3: ON-DEMAND A7STORE QUICK-SETUP SHEET (FREE TAB)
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
                    Setup A7Pass Bridge (3 Taps)
                  </h2>
                  <p className="text-[12px] mt-0.5" style={{ color: 'var(--lg-text-secondary)' }}>
                    {selectedFreeApp?.name
                      ? `Zero-typing setup to install ${selectedFreeApp.name} free on iPhone.`
                      : 'Auto-VPN + silent command bridge — never type in terminal.'}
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
                    onClick={() => openExternalSafariLink(sideStoreBounceUrl)}
                    className="w-full rounded-[12px] py-2 text-[12px] font-semibold text-white bg-sky-600"
                  >
                    Add A7SHOP Repo to SideStore
                  </button>
                </div>
              )}

              {/* Step 1: 2 Free App Store Apps */}
              <div
                className="rounded-[18px] p-3.5 space-y-2.5"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border-strong)',
                }}
              >
                <p className="text-[13px] font-bold">1. Install 2 Free App Store Tools (Once)</p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      openExternalSafariLink('https://apps.apple.com/app/a-shell-mini/id1543537943')
                    }
                    className="rounded-[12px] py-2.5 px-2.5 flex items-center justify-center gap-1.5 text-[12px] font-semibold"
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
                      openExternalSafariLink('https://apps.apple.com/app/clash-mi/id6744321968')
                    }
                    className="rounded-[12px] py-2.5 px-2.5 flex items-center justify-center gap-1.5 text-[12px] font-semibold"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                    <span>Clash Mi</span>
                  </button>
                </div>
              </div>

              {/* Step 2: 1-Tap Clash Mi Deep Link (Zero Copying!) */}
              <div
                className="rounded-[18px] p-3.5 space-y-2"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px solid var(--lg-border-strong)',
                }}
              >
                <p className="text-[13px] font-bold">2. Add Loopback VPN (1-Tap)</p>
                <p
                  className="text-[11.5px] leading-relaxed"
                  style={{ color: 'var(--lg-text-secondary)' }}
                >
                  Imports A7SHOP&apos;s loopback profile straight into <strong>Clash Mi</strong> —
                  tap <strong>Add</strong> inside Clash Mi.
                </p>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  transition={LIQUID_SPRING}
                  onClick={() => {
                    haptics.impact('medium');
                    openExternalSafariLink(clashMiBounceUrl);
                  }}
                  className="w-full rounded-[12px] py-2.5 px-3 flex items-center justify-center gap-2 text-[12.5px] font-bold text-white bg-sky-600"
                >
                  <ExternalLink className="h-4 w-4 shrink-0" />
                  <span>Add to Clash Mi (1-Tap)</span>
                </motion.button>
                <button
                  type="button"
                  onClick={() =>
                    copyTextWithToast(
                      freeLoopbackUrl,
                      'VPN URL copied (fallback) — paste in Clash Mi → Profiles → +.'
                    )
                  }
                  className="w-full text-center text-[11px] font-semibold underline pt-0.5"
                  style={{ color: 'var(--lg-text-muted)' }}
                >
                  Copy VPN URL manually (fallback)
                </button>
              </div>

              {/* Step 3: Add A7Pass Bridge Shortcut & 1-Tap Auto-Install */}
              <div
                className="rounded-[18px] p-3.5 space-y-2.5"
                style={{
                  background: 'var(--lg-success-bg)',
                  border: '1px solid var(--lg-success-border)',
                  color: 'var(--lg-success-text)',
                }}
              >
                <p className="text-[13px] font-bold">3. Add A7Pass Bridge &amp; Auto-Install</p>
                {a7passShortcutUrl ? (
                  <p className="text-[11.5px] leading-relaxed opacity-95">
                    Add the official <strong>A7Pass</strong> Shortcut once, then tap{' '}
                    <strong>Auto-Install Engine</strong> — runs silently in background!
                  </p>
                ) : (
                  <div className="text-[11.5px] leading-relaxed opacity-95 space-y-1">
                    <p>
                      In <strong>A7Pass</strong> Shortcut, use <strong>Execute Long Command</strong>{' '}
                      so it runs silently in background without opening the terminal:
                    </p>
                    <p className="font-mono text-[10.5px]">
                      1) Set VPN → Connect → Clash Mi
                      <br />
                      2) If Shortcut Input has any value → Execute Long Command (a-Shell mini):
                      Shortcut Input
                      <br />
                      3) Otherwise → Execute Command: a7store
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      haptics.impact('light');
                      openExternalSafariLink(a7passShortcutUrl || shortcutsBounceUrl);
                    }}
                    className="w-full rounded-[12px] py-2.5 px-3 flex items-center justify-center gap-1.5 text-[12px] font-bold"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                    <span>
                      {a7passShortcutUrl
                        ? 'Add A7Pass Shortcut (iCloud)'
                        : 'Open Apple Shortcuts'}
                    </span>
                  </button>

                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    transition={LIQUID_SPRING}
                    onClick={() => {
                      haptics.notify('success');
                      markA7StoreReady(true);
                      setBridgeTimedOut(false);
                      setConnectingBridge(true);
                      setShowA7SetupSheet(false);
                      showToast(
                        'success',
                        'Updating to A7Store v1.5.1 & starting invisible background engine...'
                      );
                      triggerA7PassBridge(edgeOrigin, bridgeBootstrapCmd, 'Install v1.5.1 Engine');
                    }}
                    className="w-full rounded-[12px] py-2.5 px-3 flex items-center justify-center gap-2 text-[12.5px] font-bold text-white bg-emerald-600 shadow-sm"
                  >
                    <Sparkles className="h-4 w-4 shrink-0" />
                    <span>Auto-Install / Update v1.5.1 Engine (1-Tap)</span>
                  </motion.button>
                </div>
              </div>

              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                transition={LIQUID_SPRING}
                onClick={() => {
                  haptics.notify('success');
                  markA7StoreReady(true);
                  setShowA7SetupSheet(false);
                  if (selectedFreeApp?.downloadUrl) {
                    handleConnectEngine({
                      name: selectedFreeApp.name,
                      downloadUrl: selectedFreeApp.downloadUrl,
                    });
                  } else {
                    handleConnectEngine();
                  }
                }}
                className="w-full rounded-full py-3 px-4 flex items-center justify-center gap-2 text-[13.5px] font-bold text-white bg-gradient-to-r from-sky-500 to-blue-600 shadow-sm"
              >
                <Check className="h-4 w-4" />
                <span>
                  {selectedFreeApp?.name
                    ? `Connect Engine & Install ${selectedFreeApp.name}`
                    : 'I Already Installed — Connect Engine'}
                </span>
              </motion.button>

              {/* Subtle Collapsible Manual Command Fallback (hidden by default) */}
              <div className="pt-0.5">
                <button
                  type="button"
                  onClick={() => setShowManualFallback((v) => !v)}
                  className="w-full flex items-center justify-center gap-1.5 text-[11px] font-semibold py-1"
                  style={{ color: 'var(--lg-text-muted)' }}
                >
                  <span>Manual Terminal Fallback (without Shortcut)</span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${showManualFallback ? 'rotate-180' : ''}`}
                  />
                </button>
                {showManualFallback && (
                  <div
                    className="mt-2 rounded-[14px] p-3 space-y-2 text-[11px]"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border)',
                    }}
                  >
                    <p style={{ color: 'var(--lg-text-secondary)' }}>
                      If you prefer manual terminal commands, open <strong>a-Shell mini</strong>,
                      paste the install line, then type <code className="font-mono font-bold">a7store</code>:
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          copyTextWithToast(
                            freeInstallCmd,
                            'Install command copied! Paste in a-Shell mini.'
                          )
                        }
                        className="rounded-[10px] py-2 px-2 flex items-center justify-center gap-1.5 font-semibold"
                        style={{
                          background: 'var(--lg-btn-sec-bg)',
                          border: '1px solid var(--lg-btn-sec-border)',
                          color: 'var(--lg-btn-sec-text)',
                        }}
                      >
                        <Copy className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                        <span>Copy Install Cmd</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          copyTextWithToast('a7store', 'Copied "a7store"! Type it in a-Shell mini.')
                        }
                        className="rounded-[10px] py-2 px-2 flex items-center justify-center gap-1.5 font-semibold"
                        style={{
                          background: 'var(--lg-btn-sec-bg)',
                          border: '1px solid var(--lg-btn-sec-border)',
                          color: 'var(--lg-btn-sec-text)',
                        }}
                      >
                        <Copy className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                        <span>Copy &quot;a7store&quot;</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
