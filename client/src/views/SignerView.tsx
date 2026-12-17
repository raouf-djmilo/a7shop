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
  DeviceAppInfo,
  LiveContainerAppInfo,
  OcspCheckResult,
  ParsedIpaInfo,
  RepoApp,
} from '../types/domain';
import { AppPatcherStudio } from '../components/AppPatcherStudio';
import { LiquidGlassCard, LIQUID_SPRING } from '../components/LiquidGlassCard';
import { parseIosBuildInfo } from '../lib/iosVersion';
import { inspectIpaFile } from '../lib/ipaInspector';
import { uploadFileToPresignedUrl } from '../lib/presignedUpload';
import { callServerless, ServerlessEndpointError } from '../lib/serverlessClient';
import { bindTelegramBackButton, haptics, openExternalSafariLink } from '../lib/telegram';
import { useAppStore } from '../store/useAppStore';

const MAX_CLOUD_IPA_BYTES = 200 * 1024 * 1024;
const MAX_FREE_IPA_BYTES = 500 * 1024 * 1024;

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

interface BridgeQuestion {
  id: number | string;
  kind: string;
  title: string;
  message: string;
  options: string[];
}

interface BridgeSessionState {
  connected: boolean;
  running?: boolean;
  ready?: boolean;
  status:
    | 'idle'
    | 'running'
    | 'busy'
    | 'online'
    | 'offline'
    | 'needs_setup'
    | 'installing_engine'
    | 'error';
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
  deviceApps?: DeviceAppInfo[];
  liveContainerInstalled?: boolean;
  liveContainerBundleId?: string;
  lcApps?: LiveContainerAppInfo[];
  lastSyncAt?: number;
  task?: BridgeTaskState | null;
  question?: BridgeQuestion | null;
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

function buildA7PassBounceUrl(edgeOrigin: string, command: string, label?: string): string {
  const params = new URLSearchParams({ target: 'bridge', cmd: command, name: 'A7Pass' });
  if (label) params.set('label', label);
  return `${edgeOrigin}/free/launch?${params.toString()}`;
}

function triggerA7PassBridge(edgeOrigin: string, command: string, label?: string): void {
  // Telegram iOS WKWebView ignores custom `shortcuts://` schemes directly, so opening the
  // lightweight `/free/launch` HTTPS handoff via `Telegram.WebApp.openLink` starts A7Pass reliably.
  openExternalSafariLink(buildA7PassBounceUrl(edgeOrigin, command, label));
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
  const signerInitialSubTab = useAppStore((s) => s.signerInitialSubTab);
  const prefillSignerIpa = useAppStore((s) => s.prefillSignerIpa);
  const clearSignerInitialSubTab = useAppStore((s) => s.clearSignerInitialSubTab);
  const clearPrefillSignerIpa = useAppStore((s) => s.clearPrefillSignerIpa);
  const showToast = useAppStore((s) => s.showToast);
  const clearToast = useAppStore((s) => s.clearToast);

  const ipaInputRef = useRef<HTMLInputElement | null>(null);
  const p12InputRef = useRef<HTMLInputElement | null>(null);
  const provInputRef = useRef<HTMLInputElement | null>(null);
  const tweakInputRef = useRef<HTMLInputElement | null>(null);
  const iconInputRef = useRef<HTMLInputElement | null>(null);
  const ocspP12Ref = useRef<HTMLInputElement | null>(null);
  const ocspProvRef = useRef<HTMLInputElement | null>(null);
  const freeIpaInputRef = useRef<HTMLInputElement | null>(null);

  const hasVaultCert = vaultCerts.length > 0;
  const hasManagedCert = user?.certStatus === 'active';
  const hasReadyCert = hasVaultCert || hasManagedCert;
  const iosInfo = useMemo(() => parseIosBuildInfo(user?.iosVersion), [user?.iosVersion]);

  // Top-level 3-Mode Switcher: Cloud OTA (1-Year) vs Free (No PC) vs App Mods
  const userPickedTabRef = useRef(false);
  const [signerTab, setSignerTab] = useState<'cloud' | 'free' | 'mods'>(() =>
    signerInitialSubTab ?? (!hasReadyCert && iosInfo.supportsPcFreePairing ? 'free' : 'cloud')
  );

  useEffect(() => {
    if (signerInitialSubTab) {
      userPickedTabRef.current = true;
      setSignerTab(signerInitialSubTab);
      clearSignerInitialSubTab();
    }
  }, [signerInitialSubTab, clearSignerInitialSubTab]);

  useEffect(() => {
    if (userPickedTabRef.current) return;
    if (!hasReadyCert && iosInfo.supportsPcFreePairing) {
      setSignerTab('free');
    } else if (hasReadyCert) {
      setSignerTab('cloud');
    }
  }, [hasReadyCert, iosInfo.supportsPcFreePairing]);

  const switchSignerTab = (tab: 'cloud' | 'free' | 'mods') => {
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

  type PendingFreeAction =
    | {
        kind: 'catalog_install';
        app: {
          name: string;
          bundleId?: string;
          version?: string;
          sizeBytes?: number;
          iconUrl?: string | null;
          description?: string;
          downloadUrl: string;
        };
      }
    | {
        kind: 'upload_ipa';
        file: File;
        parsed: ParsedIpaInfo;
      }
    | {
        kind: 'refresh_all';
      }
    | {
        kind: 'delete';
        app: BridgeInstalledApp;
      };
  const [pendingFreeAction, setPendingFreeAction] = useState<PendingFreeAction | null>(null);
  const [freeUploadingIpa, setFreeUploadingIpa] = useState(false);
  const [freeUploadProgress, setFreeUploadProgress] = useState(0);
  const [pendingLaunchLabel, setPendingLaunchLabel] = useState<string>('A7Store');

  useEffect(() => {
    const anyOpen = showCertModal || showOcspModal || showA7SetupSheet || pendingFreeAction !== null;
    return bindTelegramBackButton(anyOpen, () => {
      if (pendingFreeAction && !freeUploadingIpa) setPendingFreeAction(null);
      else if (showCertModal) setShowCertModal(false);
      else if (showOcspModal) setShowOcspModal(false);
      else if (showA7SetupSheet) setShowA7SetupSheet(false);
    });
  }, [showCertModal, showOcspModal, showA7SetupSheet, pendingFreeAction, freeUploadingIpa]);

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

  // Free (No PC) App-First Catalog + A7Pass On-Demand Runner (v1.5.3)
  const [bridgeToken] = useState<string>(() => getOrCreateBridgeToken());
  const [bridgeState, setBridgeState] = useState<BridgeSessionState>({
    connected: false,
    running: false,
    ready: false,
    status: 'idle',
  });
  const [connectingBridge, setConnectingBridge] = useState(false);
  const [bridgeTimedOut, setBridgeTimedOut] = useState(false);
  const [sendingBridgeCmd, setSendingBridgeCmd] = useState(false);
  const [activeInstallAppName, setActiveInstallAppName] = useState<string | null>(null);
  const [activeCommandId, setActiveCommandId] = useState<string | null>(null);
  const activeCommandIdRef = useRef<string | null>(null);
  const connectingBridgeRef = useRef<boolean>(false);
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string>('');
  const lastCompletedTaskKeyRef = useRef<string>('');
  const [a7StoreReady, setA7StoreReady] = useState<boolean>(() => {
    try {
      return (
        localStorage.getItem('a7store_v153_verified') === '1' ||
        localStorage.getItem('a7store_v152_verified') === '1' ||
        localStorage.getItem('a7store_v151_verified') === '1'
      );
    } catch {
      return false;
    }
  });
  const [selectedFreeApp, setSelectedFreeApp] = useState<{
    name: string;
    downloadUrl?: string;
  } | null>(null);
  const [showManualFallback, setShowManualFallback] = useState(false);
  const [freeCatalogApps, setFreeCatalogApps] = useState<RepoApp[]>([]);
  const [freeCatalogLoading, setFreeCatalogLoading] = useState(false);
  const [freeSearch, setFreeSearch] = useState('');

  const markA7StoreReady = (ready: boolean) => {
    setA7StoreReady(ready);
    try {
      localStorage.setItem('a7store_v153_verified', ready ? '1' : '0');
      localStorage.setItem('a7store_v152_verified', ready ? '1' : '0');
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
  // Zero-quote, zero-argv command: token & edge URL are embedded directly inside `/free/boot/:token`
  const daemonCmd = `curl -fsSL ${edgeOrigin}/free/boot/${bridgeToken} | python3`;

  const isBridgeRunning = Boolean(
    bridgeState.running ||
      bridgeState.connected ||
      bridgeState.status === 'running' ||
      bridgeState.status === 'busy' ||
      bridgeState.status === 'installing_engine'
  );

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

      const runningNow = Boolean(
        data.running ||
          data.connected ||
          data.status === 'running' ||
          data.status === 'busy' ||
          data.status === 'installing_engine'
      );

      if (runningNow) {
        connectingBridgeRef.current = false;
        setConnectingBridge(false);
        setBridgeTimedOut(false);
        if (!a7StoreReady) markA7StoreReady(true);
      } else {
        if (data.ready && !a7StoreReady) markA7StoreReady(true);
        if (data.status === 'needs_setup') {
          connectingBridgeRef.current = false;
          setConnectingBridge(false);
          setBridgeTimedOut(false);
          setActiveInstallAppName(null);
          activeCommandIdRef.current = null;
          setActiveCommandId(null);
          if (!a7StoreReady) markA7StoreReady(true);
        } else if (data.status === 'error') {
          connectingBridgeRef.current = false;
          setConnectingBridge(false);
          setBridgeTimedOut(false);
          setActiveInstallAppName(null);
          activeCommandIdRef.current = null;
          setActiveCommandId(null);
        }
      }

      const task = data.task;
      if (task?.done) {
        const expectedCmdId = activeCommandIdRef.current;
        const isOldPreviousTask =
          connectingBridgeRef.current && expectedCmdId !== null && task.commandId !== expectedCmdId;
        if (!isOldPreviousTask) {
          connectingBridgeRef.current = false;
          setConnectingBridge(false);
          setBridgeTimedOut(false);
          setActiveInstallAppName(null);
          activeCommandIdRef.current = null;
          setActiveCommandId(null);
          const key = `${task.commandId || ''}|${task.title}|${task.step}|${task.error || ''}`;
          if (key && key !== lastCompletedTaskKeyRef.current) {
            const hadPrev = lastCompletedTaskKeyRef.current !== '';
            lastCompletedTaskKeyRef.current = key;
            // Only notify on live transitions (or if user explicitly initiated a command in this session)
            if (hadPrev || (expectedCmdId !== null && task.commandId === expectedCmdId)) {
              if (task.error) {
                haptics.notify('error');
                showToast('error', task.error);
              } else if (task.step) {
                haptics.notify('success');
                showToast('success', task.step);
              }
            }
          }
        }
      }
    } catch {
      // keep previous bridge state on transient hiccup
    }
  };

  // Check bridge state on entering Free or App Mods tab & immediately on app resume
  useEffect(() => {
    if (signerTab !== 'free' && signerTab !== 'mods') return;
    void fetchBridgeState();
    const onResume = () => {
      if (document.visibilityState === 'visible') {
        void fetchBridgeState();
      }
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('focus', onResume);
    return () => {
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('focus', onResume);
    };
  }, [signerTab, edgeOrigin]);

  useEffect(() => {
    if (signerTab !== 'free' && signerTab !== 'mods') return;
    if (!isBridgeRunning && !connectingBridge) {
      return;
    }
    const interval = window.setInterval(() => {
      void fetchBridgeState();
    }, 2000);
    return () => window.clearInterval(interval);
  }, [signerTab, isBridgeRunning, connectingBridge, edgeOrigin]);

  // Timeout watchdog: 40s while awaiting Shortcuts launch
  useEffect(() => {
    if (!connectingBridge || isBridgeRunning) return;
    const timer = window.setTimeout(() => {
      connectingBridgeRef.current = false;
      activeCommandIdRef.current = null;
      setActiveCommandId(null);
      setConnectingBridge(false);
      setBridgeTimedOut(true);
    }, 40000);
    return () => window.clearTimeout(timer);
  }, [connectingBridge, isBridgeRunning]);

  const sendBridgeCommand = async (payload: {
    action:
      | 'install_url'
      | 'lc_patch_app'
      | 'refresh_all'
      | 'delete'
      | 'sync'
      | 'answer'
      | 'ping'
      | 'stop';
    url?: string;
    name?: string;
    bundleId?: string;
    platformSlug?: string;
    bundleAliases?: string[];
    tweakUrls?: Array<{ url: string; filename: string }>;
    liveContainerIpaUrl?: string;
    forceReinstall?: boolean;
    customName?: string;
    customIconUrl?: string;
    cloneMode?: boolean;
    removeExtensions?: boolean;
    questionId?: number | string;
    value?: unknown;
  }): Promise<{ ok: boolean; id?: string; status?: number; error?: string }> => {
    setSendingBridgeCmd(true);
    try {
      const res = await fetch(`${edgeOrigin}/bridge/session/${bridgeToken}/cmd`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok) return { ok: false, status: res.status, error: json.error };
      return { ok: true, id: json.id };
    } catch {
      return { ok: false };
    } finally {
      setSendingBridgeCmd(false);
    }
  };

  const launchA7PassTask = async (payload: {
    action: 'sync' | 'install_url' | 'lc_patch_app' | 'refresh_all' | 'delete';
    url?: string;
    name?: string;
    bundleId?: string;
    platformSlug?: string;
    bundleAliases?: string[];
    tweakUrls?: Array<{ url: string; filename: string }>;
    liveContainerIpaUrl?: string;
    forceReinstall?: boolean;
    customName?: string;
    customIconUrl?: string;
    cloneMode?: boolean;
    label: string;
  }) => {
    haptics.impact('medium');
    if (isBridgeRunning) {
      showToast('info', 'A task is already running on your iPhone.');
      return;
    }
    setBridgeTimedOut(false);
    setDismissedErrorKey('ALL');
    connectingBridgeRef.current = true;
    activeCommandIdRef.current = '__pending__';
    setConnectingBridge(true);
    setActiveInstallAppName(
      payload.action === 'install_url' || payload.action === 'lc_patch_app'
        ? payload.name || null
        : null
    );

    const res = await sendBridgeCommand({
      action: payload.action,
      url: payload.url,
      name: payload.name,
      bundleId: payload.bundleId,
      platformSlug: payload.platformSlug,
      bundleAliases: payload.bundleAliases,
      tweakUrls: payload.tweakUrls,
      liveContainerIpaUrl: payload.liveContainerIpaUrl,
      forceReinstall: payload.forceReinstall,
      customName: payload.customName,
      customIconUrl: payload.customIconUrl,
      cloneMode: payload.cloneMode,
    });
    if (!res.ok) {
      connectingBridgeRef.current = false;
      activeCommandIdRef.current = null;
      setConnectingBridge(false);
      setActiveInstallAppName(null);
      showToast('error', res.error || 'Could not queue command.');
      return;
    }
    activeCommandIdRef.current = res.id || null;
    setActiveCommandId(res.id || null);
    setPendingLaunchLabel(payload.label);
    showToast('info', `Opening A7Pass for ${payload.label}...`);
    triggerA7PassBridge(edgeOrigin, daemonCmd, payload.label);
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

  const handleInstallFreeApp = (app?: {
    name: string;
    bundleId?: string;
    version?: string;
    sizeBytes?: number;
    iconUrl?: string | null;
    description?: string;
    downloadUrl?: string;
  }) => {
    haptics.impact('medium');
    if (!a7StoreReady && !bridgeState.ready && !isBridgeRunning) {
      setSelectedFreeApp(app ?? null);
      setShowA7SetupSheet(true);
      return;
    }

    if (app?.downloadUrl) {
      setPendingFreeAction({
        kind: 'catalog_install',
        app: {
          name: app.name,
          bundleId: app.bundleId,
          version: app.version,
          sizeBytes: app.sizeBytes,
          iconUrl: app.iconUrl,
          description: app.description,
          downloadUrl: app.downloadUrl,
        },
      });
      return;
    }

    setSelectedFreeApp(null);
    setShowA7SetupSheet(true);
  };

  useEffect(() => {
    if (!prefillSignerIpa?.url) return;
    const target = prefillSignerIpa;
    clearPrefillSignerIpa();
    userPickedTabRef.current = true;
    if (target.mode === 'free') {
      setSignerTab('free');
      handleInstallFreeApp({
        name: target.name || 'Store App',
        downloadUrl: target.url,
      });
    } else {
      setSignerTab('cloud');
      setIpaMode('url');
      setDirectIpaUrl(target.url);
    }
  }, [prefillSignerIpa]);

  const handleSelectFreeIpaFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.ipa')) {
      showToast('error', 'Choose a valid .ipa file.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_FREE_IPA_BYTES) {
      showToast('error', 'IPA file must be between 1 B and 500 MB.');
      return;
    }
    haptics.impact('light');
    const parsed = await inspectIpaFile(file);
    setPendingFreeAction({ kind: 'upload_ipa', file, parsed });
  };

  const handleConfirmFreeAction = async () => {
    const current = pendingFreeAction;
    if (!current || freeUploadingIpa) return;

    if (current.kind === 'catalog_install') {
      setPendingFreeAction(null);
      await launchA7PassTask({
        action: 'install_url',
        url: current.app.downloadUrl,
        name: current.app.name,
        label: current.app.name,
      });
      return;
    }

    if (current.kind === 'refresh_all') {
      setPendingFreeAction(null);
      await launchA7PassTask({ action: 'refresh_all', label: 'Renew All' });
      return;
    }

    if (current.kind === 'delete') {
      setPendingFreeAction(null);
      await launchA7PassTask({
        action: 'delete',
        bundleId: current.app.bundleId,
        name: current.app.name,
        label: `Remove ${current.app.name}`,
      });
      return;
    }

    // Upload local `.ipa` to R2, then hand off HTTPS URL to A7Pass
    const { file, parsed } = current;
    if (parsed.isEncryptedFairPlay) {
      showToast('error', 'This App Store IPA is FairPlay-encrypted and cannot be sideloaded.');
      return;
    }
    if (!a7StoreReady && !bridgeState.ready && !isBridgeRunning) {
      setPendingFreeAction(null);
      setSelectedFreeApp(null);
      setShowA7SetupSheet(true);
      return;
    }

    const appDisplayName =
      parsed.displayName || file.name.replace(/\.ipa$/i, '').slice(0, 64) || 'Custom App';

    setFreeUploadingIpa(true);
    setFreeUploadProgress(1);
    try {
      const presignRes = await fetch(`${edgeOrigin}/bridge/session/${bridgeToken}/ipa/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, fileSizeBytes: file.size }),
      });
      const presignJson = (await presignRes.json().catch(() => ({}))) as {
        ok?: boolean;
        uploadUrl?: string;
        downloadUrl?: string;
        error?: string;
      };
      if (!presignRes.ok || !presignJson.uploadUrl || !presignJson.downloadUrl) {
        throw new Error(presignJson.error || 'Could not initialize IPA upload.');
      }

      await uploadFileToPresignedUrl(presignJson.uploadUrl, file, {
        onProgress: (pct) => setFreeUploadProgress(pct),
      });

      setPendingFreeAction(null);
      setFreeUploadingIpa(false);
      setFreeUploadProgress(0);
      await launchA7PassTask({
        action: 'install_url',
        url: presignJson.downloadUrl,
        name: appDisplayName,
        label: appDisplayName,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'IPA upload failed.';
      haptics.notify('error');
      showToast('error', msg);
      setFreeUploadingIpa(false);
      setFreeUploadProgress(0);
    }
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
      {/* Top 3-Mode Apple Segmented Control: Cloud OTA | Free (No PC) | App Mods */}
      <div
        className="grid grid-cols-3 gap-1 rounded-[20px] p-1.5"
        style={{
          background: 'var(--lg-seg-bg)',
          border: '1px solid var(--lg-border-strong)',
        }}
      >
        <button
          type="button"
          onClick={() => switchSignerTab('cloud')}
          className="rounded-[15px] py-2.5 px-2 flex items-center justify-center gap-1.5 text-[12px] font-bold transition-all"
          style={{
            background: signerTab === 'cloud' ? 'var(--lg-seg-active)' : 'transparent',
            color: signerTab === 'cloud' ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
            boxShadow: signerTab === 'cloud' ? '0 2px 8px rgba(15, 23, 42, 0.12)' : 'none',
          }}
        >
          <Cloud className="h-3.5 w-3.5 text-[#007AFF] shrink-0" />
          <span className="truncate">Cloud OTA</span>
        </button>

        <button
          type="button"
          onClick={() => switchSignerTab('free')}
          className="rounded-[15px] py-2.5 px-2 flex items-center justify-center gap-1.5 text-[12px] font-bold transition-all"
          style={{
            background: signerTab === 'free' ? 'var(--lg-seg-active)' : 'transparent',
            color: signerTab === 'free' ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
            boxShadow: signerTab === 'free' ? '0 2px 8px rgba(15, 23, 42, 0.12)' : 'none',
          }}
        >
          <Smartphone className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
          <span className="truncate">Free</span>
          {iosInfo.supportsPcFreePairing && (
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />
          )}
        </button>

        <button
          type="button"
          onClick={() => switchSignerTab('mods')}
          className="rounded-[15px] py-2.5 px-2 flex items-center justify-center gap-1.5 text-[12px] font-bold transition-all"
          style={{
            background: signerTab === 'mods' ? 'var(--lg-seg-active)' : 'transparent',
            color: signerTab === 'mods' ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
            boxShadow: signerTab === 'mods' ? '0 2px 8px rgba(15, 23, 42, 0.12)' : 'none',
          }}
        >
          <SlidersHorizontal className="h-3.5 w-3.5 text-[#007AFF] shrink-0" />
          <span className="truncate">App Mods</span>
        </button>
      </div>

      {/* ====================================================================
          TAB 3: APP MODS — MODULAR APP PATCHER STUDIO (7 PLATFORMS)
         ==================================================================== */}
      {signerTab === 'mods' && (
        <AppPatcherStudio
          deviceApps={bridgeState?.deviceApps || []}
          lcApps={bridgeState?.lcApps || []}
          liveContainerInstalled={Boolean(bridgeState?.liveContainerInstalled)}
          bridgeReady={Boolean(bridgeState?.ready)}
          bridgeRunning={isBridgeRunning || connectingBridge}
          hasCloudCert={hasReadyCert}
          onScanDeviceApps={() => {
            void launchA7PassTask({ action: 'sync', label: 'Scan iPhone Apps' });
          }}
          onLaunchLiveContainerPatch={(p) => {
            switchSignerTab('free');
            void launchA7PassTask({
              action: 'lc_patch_app',
              platformSlug: p.platformSlug,
              bundleId: p.bundleId,
              bundleAliases: p.bundleAliases,
              url: p.ipaUrl,
              tweakUrls: p.tweakUrls,
              liveContainerIpaUrl: p.liveContainerIpaUrl,
              name: p.name,
              customName: p.customName,
              customIconUrl: p.customIconUrl,
              label: `${p.name} (LiveContainer)`,
            });
          }}
          onLaunchFreeInstall={(p) => {
            switchSignerTab('free');
            void launchA7PassTask({
              action: 'install_url',
              url: p.url,
              name: p.name,
              customName: p.customName,
              customIconUrl: p.customIconUrl,
              cloneMode: p.cloneMode,
              label: p.name,
            });
          }}
          onCloudJobStarted={() => {
            void refreshSigningJobs();
            switchSignerTab('cloud');
          }}
        />
      )}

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

                <div className="space-y-1">
                  <h2 className="text-[19px] font-bold tracking-tight">1-Year Cloud Signing</h2>
                  <p
                    className="text-[13px] leading-relaxed max-w-[270px] mx-auto"
                    style={{ color: 'var(--lg-text-secondary)' }}
                  >
                    Install any IPA in Telegram — no VPN, no 7-day refresh.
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

              {/* Main Single Focused Card: Install App */}
              <LiquidGlassCard elevated className="p-4 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[16.5px] font-bold tracking-tight">Install App</h2>
                  <span className="text-[11px] font-medium" style={{ color: 'var(--lg-text-muted)' }}>
                    Cloud OTA • Max 200 MB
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
          TAB 2: FREE (NO PC) — CLEAN ENGINE STATE MACHINE + UNIFIED CATALOG
         ==================================================================== */}
      {signerTab === 'free' && (() => {
        const lastErrorObj =
          bridgeState.status === 'error' && bridgeState.message
            ? {
                key: `status:${bridgeState.message}`,
                text: bridgeState.message,
              }
            : bridgeState.task?.done && bridgeState.task.error
              ? {
                  key: `task:${bridgeState.task.commandId || ''}:${bridgeState.task.error}`,
                  text: bridgeState.task.title
                    ? `${bridgeState.task.title}: ${bridgeState.task.error}`
                    : bridgeState.task.error,
                }
              : null;

        const visibleError =
          lastErrorObj && dismissedErrorKey !== 'ALL' && dismissedErrorKey !== lastErrorObj.key
            ? lastErrorObj
            : null;

        const enginePhase: 'running' | 'awaiting' | 'needs_setup' | 'error' | 'ready' | 'setup' =
          isBridgeRunning
            ? 'running'
            : connectingBridge
              ? 'awaiting'
              : bridgeState.status === 'needs_setup'
                ? 'needs_setup'
                : visibleError
                  ? 'error'
                  : bridgeState.ready || a7StoreReady
                    ? 'ready'
                    : 'setup';

        const activeTask =
          enginePhase === 'running' && bridgeState.task && !bridgeState.task.done
            ? bridgeState.task
            : null;
        const activeQuestion = enginePhase === 'running' ? bridgeState.question ?? null : null;

        return (
          <div className="space-y-3">
            {/* 1. Compact Honest A7Pass Runner Card */}
            <LiquidGlassCard className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className="h-9 w-9 rounded-[12px] flex items-center justify-center shrink-0"
                    style={{
                      background:
                        enginePhase === 'ready'
                          ? 'var(--lg-success-bg)'
                          : enginePhase === 'error'
                            ? 'rgba(244, 63, 94, 0.14)'
                            : enginePhase === 'needs_setup'
                              ? 'rgba(245, 158, 11, 0.16)'
                              : '#0284c7',
                      border:
                        enginePhase === 'ready'
                          ? '1px solid var(--lg-success-border)'
                          : enginePhase === 'error'
                            ? '1px solid rgba(244, 63, 94, 0.35)'
                            : enginePhase === 'needs_setup'
                              ? '1px solid rgba(245, 158, 11, 0.4)'
                              : 'none',
                    }}
                  >
                    {enginePhase === 'ready' ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    ) : enginePhase === 'running' || enginePhase === 'awaiting' ? (
                      <Sparkles className="h-4 w-4 text-white animate-spin" />
                    ) : enginePhase === 'error' ? (
                      <XCircle className="h-4 w-4 text-rose-500" />
                    ) : enginePhase === 'needs_setup' ? (
                      <AlertTriangle className="h-4 w-4 text-amber-500" />
                    ) : (
                      <Terminal className="h-4 w-4 text-white" />
                    )}
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="text-[13px] font-bold truncate">
                        {enginePhase === 'running'
                          ? bridgeState.status === 'installing_engine'
                            ? 'Updating A7Store...'
                            : activeTask?.title || 'Running on iPhone...'
                          : enginePhase === 'awaiting'
                            ? 'Waiting for A7Pass...'
                            : enginePhase === 'error'
                              ? 'Task Failed'
                              : enginePhase === 'needs_setup'
                                ? 'Setup Needed'
                                : enginePhase === 'ready'
                                  ? 'A7Pass Ready'
                                  : 'A7Pass Setup'}
                      </p>
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[9.5px] font-bold shrink-0"
                        style={{
                          background:
                            enginePhase === 'ready' || enginePhase === 'running'
                              ? 'var(--lg-success-bg)'
                              : 'var(--lg-surface-subtle)',
                          color:
                            enginePhase === 'ready' || enginePhase === 'running'
                              ? 'var(--lg-success-text)'
                              : 'var(--lg-text-secondary)',
                          border:
                            enginePhase === 'ready' || enginePhase === 'running'
                              ? '1px solid var(--lg-success-border)'
                              : '1px solid var(--lg-border)',
                        }}
                      >
                        {enginePhase === 'running'
                          ? 'Live'
                          : iosInfo.supportsPcFreePairing
                            ? iosInfo.displayLabel
                            : 'No PC'}
                      </span>
                    </div>
                    <p
                      className="text-[11px] truncate"
                      style={{ color: 'var(--lg-text-secondary)' }}
                    >
                      {enginePhase === 'running'
                        ? activeTask?.step || bridgeState.message || 'Working on your iPhone...'
                        : enginePhase === 'awaiting'
                          ? 'Confirm in Shortcuts if prompted'
                          : enginePhase === 'needs_setup'
                            ? 'Pair device & sign in inside A7Store'
                            : enginePhase === 'error'
                              ? 'Check the error below'
                              : enginePhase === 'ready'
                                ? `${bridgeState.deviceName || 'iPhone'} • v${bridgeState.version || '1.5.6'}`
                                : '3-tap setup required once'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {enginePhase === 'running' || enginePhase === 'awaiting' ? (
                    <button
                      type="button"
                      onClick={() => {
                        connectingBridgeRef.current = false;
                        activeCommandIdRef.current = null;
                        setConnectingBridge(false);
                        setBridgeTimedOut(false);
                        setActiveInstallAppName(null);
                        setActiveCommandId(null);
                        if (enginePhase === 'running') {
                          void sendBridgeCommand({ action: 'stop' });
                          setBridgeState((prev) => ({
                            ...prev,
                            connected: false,
                            running: false,
                            status: 'idle',
                            task: null,
                          }));
                        }
                      }}
                      className="rounded-full px-3 py-1.5 text-[11px] font-semibold"
                      style={{
                        background: 'var(--lg-btn-sec-bg)',
                        border: '1px solid var(--lg-btn-sec-border)',
                        color: 'var(--lg-btn-sec-text)',
                      }}
                    >
                      Cancel
                    </button>
                  ) : enginePhase === 'needs_setup' ? (
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.96 }}
                      transition={LIQUID_SPRING}
                      disabled={sendingBridgeCmd}
                      onClick={() => void launchA7PassTask({ action: 'sync', label: 'Verify Setup' })}
                      className="rounded-full px-3.5 py-1.5 text-[11.5px] font-bold text-white bg-[#007AFF] shadow-sm disabled:opacity-45"
                    >
                      Verify
                    </motion.button>
                  ) : a7StoreReady || bridgeState.ready ? (
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.96 }}
                      transition={LIQUID_SPRING}
                      disabled={sendingBridgeCmd}
                      onClick={() => void launchA7PassTask({ action: 'sync', label: 'Sync Device' })}
                      className="rounded-full px-3.5 py-1.5 text-[11.5px] font-bold text-white bg-emerald-600 shadow-sm disabled:opacity-45"
                    >
                      Sync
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
                      className="rounded-full px-3.5 py-1.5 text-[11.5px] font-bold text-white bg-gradient-to-r from-sky-500 to-blue-600 shadow-sm"
                    >
                      Setup
                    </motion.button>
                  )}

                  {(a7StoreReady || bridgeState.ready) &&
                    enginePhase !== 'running' &&
                    enginePhase !== 'awaiting' &&
                    enginePhase !== 'needs_setup' && (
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

              {/* Mutually-exclusive inline state banner */}
              {enginePhase === 'needs_setup' && (
                <div
                  className="rounded-[15px] p-3 space-y-2.5"
                  style={{
                    background: 'rgba(245, 158, 11, 0.08)',
                    border: '1px solid rgba(245, 158, 11, 0.28)',
                  }}
                >
                  <div className="grid grid-cols-2 gap-2">
                    <div
                      className="rounded-[11px] px-2.5 py-1.5 flex items-center justify-between text-[11px] font-semibold"
                      style={{
                        background: 'var(--lg-surface-subtle)',
                        border: '1px solid var(--lg-border)',
                      }}
                    >
                      <span style={{ color: 'var(--lg-text-secondary)' }}>Pairing</span>
                      <span className={bridgeState.paired ? 'text-emerald-600' : 'text-amber-600'}>
                        {bridgeState.paired ? 'Done ✓' : 'Pending'}
                      </span>
                    </div>
                    <div
                      className="rounded-[11px] px-2.5 py-1.5 flex items-center justify-between text-[11px] font-semibold"
                      style={{
                        background: 'var(--lg-surface-subtle)',
                        border: '1px solid var(--lg-border)',
                      }}
                    >
                      <span style={{ color: 'var(--lg-text-secondary)' }}>Apple ID</span>
                      <span className={bridgeState.signedIn ? 'text-emerald-600' : 'text-amber-600'}>
                        {bridgeState.signedIn ? 'Done ✓' : 'Pending'}
                      </span>
                    </div>
                  </div>

                  <p className="text-[11.5px] leading-snug" style={{ color: 'var(--lg-text-secondary)' }}>
                    Tap below to connect <strong>Clash Mi</strong> &amp; open <strong>a-Shell mini</strong> with <code>a7store</code> copied. Paste &amp; press <strong>Return</strong> to finish Pairing + Apple ID once, then return here and tap <strong>Verify</strong>.
                  </p>

                  <button
                    type="button"
                    onClick={() => {
                      haptics.impact('medium');
                      if (navigator.clipboard?.writeText) {
                        void navigator.clipboard.writeText('a7store');
                      }
                      const setupCmd = `curl -fsSL ${edgeOrigin}/free/boot/${bridgeToken}?setup=1 | python3`;
                      showToast('info', 'Connecting Clash Mi & opening a-Shell mini...');
                      triggerA7PassBridge(edgeOrigin, setupCmd, 'A7Store Setup');
                    }}
                    className="w-full rounded-full py-2.5 px-4 text-[12.5px] font-bold text-white bg-[#007AFF] shadow-sm transition-all active:scale-[0.985]"
                  >
                    Connect VPN &amp; Open A7Store Setup
                  </button>

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        haptics.selection();
                        if (navigator.clipboard?.writeText) {
                          void navigator.clipboard.writeText('a7store');
                        }
                        showToast('info', 'Copied "a7store" — paste & press Return in a-Shell mini.');
                        openExternalSafariLink(`${edgeOrigin}/free/launch?target=ashell`);
                      }}
                      className="text-[11px] font-semibold underline"
                      style={{ color: 'var(--lg-text-muted)' }}
                    >
                      Fallback: Copy &amp; Open a-Shell
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        haptics.selection();
                        setSelectedFreeApp(null);
                        setShowA7SetupSheet(true);
                      }}
                      className="text-[11px] font-semibold text-[#007AFF]"
                    >
                      Setup Guide
                    </button>
                  </div>
                </div>
              )}

              {enginePhase === 'awaiting' && (
                <div
                  className="rounded-[14px] p-2.5 space-y-2"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-border)',
                  }}
                >
                  <p className="text-[11px] leading-snug" style={{ color: 'var(--lg-text-secondary)' }}>
                    Tap <strong>Open</strong> in Shortcuts to run <strong>{pendingLaunchLabel}</strong> — live progress appears here.
                  </p>
                  <div className="h-1 w-full rounded-full overflow-hidden bg-slate-400/20">
                    <motion.div
                      className="h-full w-1/2 rounded-full bg-gradient-to-r from-sky-500 to-emerald-500"
                      animate={{ x: ['-100%', '220%'] }}
                      transition={{ repeat: Infinity, duration: 1.25, ease: 'easeInOut' }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      openExternalSafariLink(
                        buildA7PassBounceUrl(edgeOrigin, daemonCmd, pendingLaunchLabel)
                      )
                    }
                    className="w-full rounded-full py-1.5 px-3 text-center text-[11px] font-bold text-white bg-sky-600"
                  >
                    Open {pendingLaunchLabel} in A7Pass
                  </button>
                </div>
              )}

              {enginePhase === 'error' && visibleError && (
                <div
                  className="rounded-[14px] p-2.5 flex items-start justify-between gap-2 text-[11.5px]"
                  style={{
                    background: 'rgba(244, 63, 94, 0.12)',
                    border: '1px solid rgba(244, 63, 94, 0.3)',
                  }}
                >
                  <p className="leading-snug break-words min-w-0 flex-1">{visibleError.text}</p>
                  <button
                    type="button"
                    aria-label="Dismiss error"
                    onClick={() => setDismissedErrorKey(visibleError.key)}
                    className="h-5 w-5 rounded-full flex items-center justify-center shrink-0"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {(enginePhase === 'ready' || enginePhase === 'setup') && bridgeTimedOut && (
                <div
                  className="rounded-[14px] p-2.5 space-y-2 text-[11.5px]"
                  style={{
                    background: 'rgba(245, 158, 11, 0.12)',
                    border: '1px solid rgba(245, 158, 11, 0.32)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="leading-snug" style={{ color: 'var(--lg-text-secondary)' }}>
                      {a7StoreReady
                        ? 'A7Pass did not report back yet. Tap Open in A7Pass to retry.'
                        : 'Missing a-Shell mini, Clash Mi VPN, or A7Pass Shortcut?'}
                    </p>
                    <button
                      type="button"
                      aria-label="Dismiss notice"
                      onClick={() => setBridgeTimedOut(false)}
                      className="h-5 w-5 rounded-full flex items-center justify-center shrink-0"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {!a7StoreReady ? (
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
                        a-Shell mini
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
                        Clash Mi
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBridgeTimedOut(false);
                          setShowA7SetupSheet(true);
                        }}
                        className="rounded-[10px] py-1.5 px-2 font-bold text-white bg-sky-600 text-center truncate"
                      >
                        Setup
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setBridgeTimedOut(false);
                        openExternalSafariLink(
                          buildA7PassBounceUrl(edgeOrigin, daemonCmd, pendingLaunchLabel)
                        );
                      }}
                      className="w-full rounded-[10px] py-1.5 px-3 font-bold text-white bg-sky-600 text-center"
                    >
                      Open {pendingLaunchLabel} in A7Pass
                    </button>
                  )}
                </div>
              )}

              {enginePhase === 'ready' && bridgeState.networkError && bridgeState.networkMessage && (
                <div
                  className="rounded-[14px] p-2.5 flex items-center justify-between gap-2 text-[11.5px]"
                  style={{
                    background: 'rgba(245, 158, 11, 0.12)',
                    border: '1px solid rgba(245, 158, 11, 0.32)',
                  }}
                >
                  <p className="leading-snug min-w-0 flex-1">{bridgeState.networkMessage}</p>
                  <button
                    type="button"
                    onClick={() => void launchA7PassTask({ action: 'sync', label: 'Recheck Network' })}
                    className="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold bg-amber-500 text-slate-950"
                  >
                    Recheck
                  </button>
                </div>
              )}

              {activeQuestion && (
                <div
                  className="rounded-[14px] p-3 space-y-2 text-[11.5px]"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-accent-solid)',
                  }}
                >
                  <p className="font-bold text-[12px]">{activeQuestion.title}</p>
                  {activeQuestion.message && (
                    <p className="leading-snug" style={{ color: 'var(--lg-text-secondary)' }}>
                      {activeQuestion.message}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {activeQuestion.options.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() =>
                          void sendBridgeCommand({
                            action: 'answer',
                            questionId: activeQuestion.id,
                            value: opt,
                          }).then(() => void fetchBridgeState())
                        }
                        className="rounded-full px-3 py-1.5 text-[11px] font-bold text-white bg-sky-600"
                      >
                        {opt}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() =>
                        void sendBridgeCommand({
                          action: 'answer',
                          questionId: activeQuestion.id,
                          value: null,
                        }).then(() => void fetchBridgeState())
                      }
                      className="rounded-full px-3 py-1.5 text-[11px] font-semibold"
                      style={{
                        background: 'var(--lg-btn-sec-bg)',
                        border: '1px solid var(--lg-btn-sec-border)',
                        color: 'var(--lg-btn-sec-text)',
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {enginePhase === 'running' && (
                <div
                  className="rounded-[14px] p-2.5 space-y-1.5"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-accent-solid)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="font-bold flex items-center gap-1.5 truncate">
                      <Sparkles className="h-3.5 w-3.5 text-sky-500 animate-spin shrink-0" />
                      <span className="truncate">
                        {activeTask?.title || bridgeState.message || 'Running...'}
                      </span>
                    </span>
                    {typeof activeTask?.progress === 'number' && (
                      <span className="font-mono text-[11px] font-bold text-sky-500 shrink-0">
                        {activeTask.progress}%
                      </span>
                    )}
                  </div>
                  {activeTask?.step && (
                    <p className="text-[11px] truncate" style={{ color: 'var(--lg-text-secondary)' }}>
                      {activeTask.step}
                    </p>
                  )}
                  <div className="h-1.5 w-full rounded-full overflow-hidden bg-slate-400/20">
                    {typeof activeTask?.progress === 'number' ? (
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-sky-500 to-emerald-500 transition-all duration-300"
                        style={{ width: `${Math.max(4, Math.min(100, activeTask.progress))}%` }}
                      />
                    ) : (
                      <motion.div
                        className="h-full w-1/2 rounded-full bg-gradient-to-r from-sky-500 to-emerald-500"
                        animate={{ x: ['-100%', '220%'] }}
                        transition={{ repeat: Infinity, duration: 1.25, ease: 'easeInOut' }}
                      />
                    )}
                  </div>
                </div>
              )}
            </LiquidGlassCard>

            {/* 2. Unified Free Apps Catalog Card (Stores + Direct IPA Upload) */}
            <LiquidGlassCard elevated className="p-4 space-y-3">
              <input
                ref={freeIpaInputRef}
                type="file"
                accept=".ipa,application/octet-stream"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void handleSelectFreeIpaFile(f);
                }}
              />
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-[15.5px] font-bold tracking-tight truncate">Free Apps</h2>
                  {freeCatalogApps.length > 0 && (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10px] font-semibold shrink-0"
                      style={{
                        background: 'var(--lg-surface-subtle)',
                        border: '1px solid var(--lg-border)',
                        color: 'var(--lg-text-secondary)',
                      }}
                    >
                      {freeCatalogApps.length}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.95 }}
                    transition={LIQUID_SPRING}
                    disabled={sendingBridgeCmd || isBridgeRunning || connectingBridge || freeUploadingIpa}
                    onClick={() => {
                      haptics.impact('light');
                      freeIpaInputRef.current?.click();
                    }}
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-r from-sky-500 to-blue-600 shadow-sm disabled:opacity-45"
                  >
                    <UploadCloud className="h-3 w-3 shrink-0" />
                    <span>Upload IPA</span>
                  </motion.button>
                  <button
                    type="button"
                    onClick={() => loadFreeCatalog(a7shopRepoUrl)}
                    className="rounded-full px-2.5 py-1 text-[11px] font-semibold"
                    style={{
                      background: 'var(--lg-btn-sec-bg)',
                      border: '1px solid var(--lg-btn-sec-border)',
                      color: 'var(--lg-btn-sec-text)',
                    }}
                  >
                    {freeCatalogLoading ? '...' : 'Sync'}
                  </button>
                </div>
              </div>

              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5"
                  style={{ color: 'var(--lg-text-muted)' }}
                />
                <input
                  type="search"
                  value={freeSearch}
                  onChange={(e) => setFreeSearch(e.target.value)}
                  placeholder="Search apps..."
                  className="liquid-input w-full rounded-full py-1.5 pl-8 pr-3 text-[12px]"
                />
              </div>

              {freeCatalogLoading && freeCatalogApps.length === 0 ? (
                <div className="py-6 flex flex-col items-center gap-2">
                  <Sparkles className="h-5 w-5 text-sky-600 animate-spin" />
                  <p className="text-[12px]" style={{ color: 'var(--lg-text-secondary)' }}>
                    Loading apps...
                  </p>
                </div>
              ) : filteredFreeApps.length === 0 ? (
                <p className="py-5 text-center text-[12px]" style={{ color: 'var(--lg-text-secondary)' }}>
                  No apps found
                </p>
              ) : (
                <div className="space-y-2">
                  {filteredFreeApps.map((app) => {
                    const matchesCommand =
                      Boolean(activeTask) &&
                      (activeCommandId && activeTask?.commandId
                        ? activeTask.commandId === activeCommandId && activeInstallAppName === app.name
                        : activeInstallAppName === app.name &&
                          activeTask!.title.toLowerCase().includes(app.name.toLowerCase()));
                    const pct =
                      matchesCommand && typeof activeTask?.progress === 'number'
                        ? activeTask.progress
                        : null;

                    return (
                      <div
                        key={`${app.bundleId}-${app.version}`}
                        className="rounded-[16px] p-2.5 flex items-center justify-between gap-2.5"
                        style={{
                          background: 'var(--lg-surface-subtle)',
                          border: `1px solid ${matchesCommand ? 'var(--lg-accent-solid)' : 'var(--lg-border)'}`,
                        }}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {app.iconUrl ? (
                            <img
                              src={app.iconUrl}
                              alt={app.name}
                              className="h-10 w-10 rounded-[12px] object-cover shrink-0 border border-slate-200/40"
                            />
                          ) : (
                            <div className="h-10 w-10 rounded-[12px] bg-gradient-to-br from-sky-500 to-blue-600 flex items-center justify-center shrink-0">
                              <AppWindow className="h-5 w-5 text-white" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="text-[13.5px] font-bold truncate">{app.name}</p>
                            <p
                              className="text-[11px] truncate"
                              style={{ color: 'var(--lg-text-secondary)' }}
                            >
                              v{app.version} • {formatBytes(app.sizeBytes)}
                            </p>
                          </div>
                        </div>

                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.95 }}
                          transition={LIQUID_SPRING}
                          disabled={
                            sendingBridgeCmd ||
                            ((isBridgeRunning || connectingBridge) && !matchesCommand)
                          }
                          onClick={() =>
                            handleInstallFreeApp({
                              name: app.name,
                              bundleId: app.bundleId,
                              version: app.version,
                              sizeBytes: app.sizeBytes,
                              iconUrl: app.iconUrl,
                              description: app.description,
                              downloadUrl: app.downloadUrl,
                            })
                          }
                          className="shrink-0 rounded-full px-3.5 py-1.5 text-[11.5px] font-bold text-white bg-emerald-600 shadow-sm disabled:opacity-45"
                        >
                          {matchesCommand
                            ? pct !== null
                              ? `${pct}%`
                              : 'Installing...'
                            : 'Install'}
                        </motion.button>
                      </div>
                    );
                  })}
                </div>
              )}
            </LiquidGlassCard>

            {/* 3. Installed 7-Day Apps Card (compact) */}
            {bridgeState.installedApps && bridgeState.installedApps.length > 0 && (
              <LiquidGlassCard className="p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[14.5px] font-bold tracking-tight">
                    Installed ({bridgeState.installedApps.length})
                  </h3>
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.95 }}
                    transition={LIQUID_SPRING}
                    disabled={sendingBridgeCmd || isBridgeRunning || connectingBridge}
                    onClick={() => {
                      haptics.impact('medium');
                      setPendingFreeAction({ kind: 'refresh_all' });
                    }}
                    className="shrink-0 rounded-full px-3 py-1 text-[11px] font-bold text-white bg-sky-600 disabled:opacity-45"
                  >
                    Renew All
                  </motion.button>
                </div>

                <div className="space-y-1.5">
                  {bridgeState.installedApps.map((app) => (
                    <div
                      key={app.bundleId}
                      className="rounded-[13px] px-3 py-2 flex items-center justify-between gap-2"
                      style={{
                        background: 'var(--lg-surface-subtle)',
                        border: '1px solid var(--lg-border)',
                      }}
                    >
                      <div className="min-w-0">
                        <p className="text-[13px] font-semibold truncate">{app.name}</p>
                        <p className="text-[10.5px] truncate" style={{ color: 'var(--lg-text-secondary)' }}>
                          {app.version ? `v${app.version}` : app.originalId}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className="rounded-full px-2 py-0.5 text-[10px] font-bold"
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
                          {app.daysLeft}d
                        </span>
                        <button
                          type="button"
                          aria-label={`Delete ${app.name}`}
                          disabled={sendingBridgeCmd || isBridgeRunning || connectingBridge}
                          onClick={() => {
                            haptics.impact('medium');
                            setPendingFreeAction({ kind: 'delete', app });
                          }}
                          className="h-7 w-7 rounded-full flex items-center justify-center text-rose-500 disabled:opacity-40"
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
        );
      })()}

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
                      markA7StoreReady(true);
                      setShowA7SetupSheet(false);
                      void launchA7PassTask({ action: 'sync', label: 'A7Store v1.5.3' });
                    }}
                    className="w-full rounded-[12px] py-2.5 px-3 flex items-center justify-center gap-2 text-[12.5px] font-bold text-white bg-emerald-600 shadow-sm"
                  >
                    <Sparkles className="h-4 w-4 shrink-0" />
                    <span>Auto-Install / Update v1.5.3</span>
                  </motion.button>
                </div>
              </div>

              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                transition={LIQUID_SPRING}
                onClick={() => {
                  markA7StoreReady(true);
                  setShowA7SetupSheet(false);
                  if (selectedFreeApp?.downloadUrl) {
                    void launchA7PassTask({
                      action: 'install_url',
                      url: selectedFreeApp.downloadUrl,
                      name: selectedFreeApp.name,
                      label: selectedFreeApp.name,
                    });
                  } else {
                    void launchA7PassTask({ action: 'sync', label: 'Sync Device' });
                  }
                }}
                className="w-full rounded-full py-3 px-4 flex items-center justify-center gap-2 text-[13.5px] font-bold text-white bg-gradient-to-r from-sky-500 to-blue-600 shadow-sm"
              >
                <Check className="h-4 w-4" />
                <span>
                  {selectedFreeApp?.name
                    ? `Install ${selectedFreeApp.name}`
                    : 'Done — Sync Device'}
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

      {/* ====================================================================
          CENTERED DIALOG: IN-APP CONFIRMATION & IPA UPLOAD MODAL
         ==================================================================== */}
      <AnimatePresence>
        {pendingFreeAction && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={() => {
                if (!freeUploadingIpa) setPendingFreeAction(null);
              }}
              className="absolute inset-0 bg-slate-950/60 backdrop-blur-md"
            />

            <motion.div
              initial={{ scale: 0.94, opacity: 0, y: 12 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.94, opacity: 0, y: 12 }}
              transition={LIQUID_SPRING}
              className="liquid-glass-modal relative z-10 w-full max-w-sm rounded-[28px] p-5 max-h-[85dvh] overflow-y-auto space-y-4"
            >

              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  {pendingFreeAction.kind === 'catalog_install' &&
                  pendingFreeAction.app.iconUrl ? (
                    <img
                      src={pendingFreeAction.app.iconUrl}
                      alt={pendingFreeAction.app.name}
                      className="h-12 w-12 rounded-[14px] object-cover shrink-0 border border-slate-200/40"
                    />
                  ) : (
                    <div
                      className="h-12 w-12 rounded-[14px] flex items-center justify-center shrink-0"
                      style={{
                        background:
                          pendingFreeAction.kind === 'delete'
                            ? 'rgba(244, 63, 94, 0.14)'
                            : 'linear-gradient(135deg, #0ea5e9, #2563eb)',
                        border:
                          pendingFreeAction.kind === 'delete'
                            ? '1px solid rgba(244, 63, 94, 0.32)'
                            : 'none',
                      }}
                    >
                      {pendingFreeAction.kind === 'delete' ? (
                        <Trash2 className="h-5 w-5 text-rose-500" />
                      ) : pendingFreeAction.kind === 'upload_ipa' ? (
                        <FileArchive className="h-5 w-5 text-white" />
                      ) : (
                        <Sparkles className="h-5 w-5 text-white" />
                      )}
                    </div>
                  )}

                  <div className="min-w-0">
                    <h3 className="text-[16.5px] font-bold truncate">
                      {pendingFreeAction.kind === 'catalog_install'
                        ? `Install ${pendingFreeAction.app.name}`
                        : pendingFreeAction.kind === 'upload_ipa'
                          ? pendingFreeAction.parsed.displayName ||
                            pendingFreeAction.file.name.replace(/\.ipa$/i, '')
                          : pendingFreeAction.kind === 'refresh_all'
                            ? 'Renew All 7-Day Apps'
                            : `Remove ${pendingFreeAction.app.name}`}
                    </h3>
                    <p className="text-[11.5px] truncate" style={{ color: 'var(--lg-text-secondary)' }}>
                      {pendingFreeAction.kind === 'catalog_install'
                        ? `${pendingFreeAction.app.version ? `v${pendingFreeAction.app.version} • ` : ''}${formatBytes(pendingFreeAction.app.sizeBytes || 0)}`
                        : pendingFreeAction.kind === 'upload_ipa'
                          ? `${pendingFreeAction.parsed.version ? `v${pendingFreeAction.parsed.version} • ` : ''}${formatBytes(pendingFreeAction.file.size)}`
                          : pendingFreeAction.kind === 'refresh_all'
                            ? `${bridgeState.installedApps?.length || 0} installed app(s) • Personal 7-Day`
                            : `${pendingFreeAction.app.version ? `v${pendingFreeAction.app.version} • ` : ''}${pendingFreeAction.app.originalId}`}
                    </p>
                  </div>
                </div>

                {!freeUploadingIpa && (
                  <button
                    type="button"
                    aria-label="Close"
                    onClick={() => setPendingFreeAction(null)}
                    className="h-8 w-8 rounded-full flex items-center justify-center shrink-0"
                    style={{ background: 'var(--lg-btn-sec-bg)', color: 'var(--lg-btn-sec-text)' }}
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              {pendingFreeAction.kind === 'upload_ipa' && (
                <div
                  className="rounded-[16px] p-3 space-y-1.5 text-[11.5px]"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span style={{ color: 'var(--lg-text-secondary)' }}>File</span>
                    <span className="font-mono font-semibold truncate max-w-[220px]">
                      {pendingFreeAction.file.name}
                    </span>
                  </div>
                  {pendingFreeAction.parsed.bundleId && (
                    <div className="flex items-center justify-between gap-2">
                      <span style={{ color: 'var(--lg-text-secondary)' }}>Bundle ID</span>
                      <span className="font-mono truncate max-w-[220px]">
                        {pendingFreeAction.parsed.bundleId}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span style={{ color: 'var(--lg-text-secondary)' }}>Mode</span>
                    <span className="font-semibold text-emerald-600">
                      Upload to Cloud → A7Pass (7-Day)
                    </span>
                  </div>
                </div>
              )}

              {pendingFreeAction.kind === 'upload_ipa' &&
                pendingFreeAction.parsed.isEncryptedFairPlay && (
                  <div
                    className="rounded-[14px] p-3 flex items-start gap-2 text-[11.5px]"
                    style={{
                      background: 'rgba(244, 63, 94, 0.12)',
                      border: '1px solid rgba(244, 63, 94, 0.32)',
                    }}
                  >
                    <ShieldAlert className="h-4 w-4 text-rose-500 shrink-0 mt-0.5" />
                    <p className="leading-snug">
                      This App Store IPA is FairPlay-encrypted and cannot be installed. Use a decrypted `.ipa` file instead.
                    </p>
                  </div>
                )}

              {pendingFreeAction.kind === 'catalog_install' &&
                pendingFreeAction.app.description && (
                  <p className="text-[12px] leading-relaxed" style={{ color: 'var(--lg-text-secondary)' }}>
                    {pendingFreeAction.app.description}
                  </p>
                )}

              {pendingFreeAction.kind !== 'upload_ipa' && (
                <div
                  className="rounded-[14px] p-3 text-[11.5px] leading-snug"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-border)',
                    color: 'var(--lg-text-secondary)',
                  }}
                >
                  {pendingFreeAction.kind === 'delete'
                    ? 'Removes this app registration from your 7-day A7Pass slots and iPhone.'
                    : 'Keep Wi-Fi on. Tapping Confirm opens A7Pass to complete this task and syncs live progress here.'}
                </div>
              )}

              {freeUploadingIpa && (
                <div
                  className="rounded-[14px] p-3 space-y-2"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-accent-solid)',
                  }}
                >
                  <div className="flex items-center justify-between text-[12px] font-semibold">
                    <span>Uploading IPA to A7 Pass...</span>
                    <span className="font-mono text-sky-500">{freeUploadProgress}%</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full overflow-hidden bg-slate-400/20">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-sky-500 to-emerald-500 transition-all duration-200"
                      style={{ width: `${Math.max(4, Math.min(100, freeUploadProgress))}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={freeUploadingIpa}
                  onClick={() => setPendingFreeAction(null)}
                  className="rounded-full py-3 px-4 text-[13px] font-semibold disabled:opacity-45"
                  style={{
                    background: 'var(--lg-btn-sec-bg)',
                    border: '1px solid var(--lg-btn-sec-border)',
                    color: 'var(--lg-btn-sec-text)',
                  }}
                >
                  Cancel
                </button>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  transition={LIQUID_SPRING}
                  disabled={
                    freeUploadingIpa ||
                    sendingBridgeCmd ||
                    (pendingFreeAction.kind === 'upload_ipa' &&
                      pendingFreeAction.parsed.isEncryptedFairPlay)
                  }
                  onClick={() => void handleConfirmFreeAction()}
                  className={`rounded-full py-3 px-4 text-[13px] font-bold text-white shadow-sm disabled:opacity-45 ${
                    pendingFreeAction.kind === 'delete'
                      ? 'bg-rose-600'
                      : 'bg-gradient-to-r from-emerald-500 to-sky-600'
                  }`}
                >
                  {freeUploadingIpa
                    ? `Uploading ${freeUploadProgress}%`
                    : pendingFreeAction.kind === 'delete'
                      ? 'Confirm Delete'
                      : pendingFreeAction.kind === 'upload_ipa'
                        ? 'Upload & Install'
                        : pendingFreeAction.kind === 'refresh_all'
                          ? 'Confirm Renew'
                          : 'Confirm Install'}
                </motion.button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
