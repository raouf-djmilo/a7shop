import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Box,
  Check,
  ChevronDown,
  Cloud,
  Copy,
  Grid2x2,
  ImagePlus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type {
  DeviceAppInfo,
  LiveContainerAppInfo,
  PatcherPlatform,
  PatcherTweakCategory,
} from '../types/domain';
import { LiquidGlassCard, LIQUID_SPRING } from './LiquidGlassCard';
import { PlatformIconPicker } from './PlatformIconPicker';
import { uploadFileToPresignedUrl } from '../lib/presignedUpload';
import { callServerless, ServerlessEndpointError } from '../lib/serverlessClient';
import { bindTelegramBackButton, haptics } from '../lib/telegram';
import { useAppStore } from '../store/useAppStore';

interface AppPatcherStudioProps {
  deviceApps: DeviceAppInfo[];
  lcApps: LiveContainerAppInfo[];
  liveContainerInstalled: boolean;
  bridgeReady: boolean;
  bridgeRunning: boolean;
  hasCloudCert: boolean;
  onScanDeviceApps: () => void;
  onLaunchLiveContainerPatch: (payload: {
    platformSlug: string;
    bundleId: string;
    bundleAliases: string[];
    name: string;
    ipaUrl: string;
    tweakUrls: Array<{ url: string; filename: string }>;
    liveContainerIpaUrl: string;
    customName?: string;
    customIconUrl?: string;
  }) => void;
  onLaunchFreeInstall: (payload: {
    url: string;
    name: string;
    customName?: string;
    customIconUrl?: string;
    cloneMode?: boolean;
  }) => void;
  onCloudJobStarted: () => void;
}

const CATEGORY_LABEL: Record<PatcherTweakCategory, string> = {
  adblock: 'Ad-Blocker',
  media: 'Media',
  privacy: 'Privacy',
  ui: 'Interface',
  other: 'Feature',
};

function formatBytes(bytes: number): string {
  if (!bytes) return '';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function renderSourceTo512PngFile(source: File | string): Promise<File> {
  const srcUrl =
    typeof source === 'string'
      ? source
      : await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error('Could not read image file.'));
          reader.onload = () => resolve(String(reader.result || ''));
          reader.readAsDataURL(source);
        });

  return new Promise<File>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onerror = () => reject(new Error('Could not decode selected icon image.'));
    img.onload = () => {
      const size = 512;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas unavailable.'));
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, size, size);
      const scale = Math.max(size / (img.width || size), size / (img.height || size));
      const w = (img.width || size) * scale;
      const h = (img.height || size) * scale;
      ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('Failed to encode 512x512 PNG icon.'));
            return;
          }
          resolve(new File([blob], 'custom-icon.png', { type: 'image/png' }));
        },
        'image/png',
        0.95
      );
    };
    img.src = srcUrl;
  });
}

function matchesPlatformInList<T extends { bundleId: string }>(
  platform: PatcherPlatform,
  apps: T[]
): T | null {
  if (!apps.length) return null;
  const targets = new Set(
    [platform.bundleId, ...(platform.bundleAliases || [])]
      .filter(Boolean)
      .map((s) => s.toLowerCase())
  );
  for (const app of apps) {
    const id = (app.bundleId || '').toLowerCase();
    if (!id) continue;
    if (targets.has(id)) return app;
    for (const target of targets) {
      if (id.startsWith(`${target}.`)) return app;
    }
  }
  return null;
}

export function AppPatcherStudio({
  deviceApps,
  lcApps,
  liveContainerInstalled,
  bridgeReady,
  bridgeRunning,
  hasCloudCert,
  onScanDeviceApps,
  onLaunchLiveContainerPatch,
  onLaunchFreeInstall,
  onCloudJobStarted,
}: AppPatcherStudioProps) {
  const showToast = useAppStore((s) => s.showToast);

  const [platforms, setPlatforms] = useState<PatcherPlatform[]>([]);
  const [isAdminCatalog, setIsAdminCatalog] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showUninstalled, setShowUninstalled] = useState(false);

  // Selected platform Studio Modal state
  const [activePlatform, setActivePlatform] = useState<PatcherPlatform | null>(null);
  const [selectedTweakIds, setSelectedTweakIds] = useState<number[]>([]);
  const [customAppName, setCustomAppName] = useState('');
  const [cloneMode, setCloneMode] = useState(true);
  const [installMode, setInstallMode] = useState<'livecontainer' | 'cloud' | 'free'>(() =>
    hasCloudCert ? 'cloud' : 'livecontainer'
  );
  const [riskAccepted, setRiskAccepted] = useState(false);

  // Custom Icon state
  const iconFileInputRef = useRef<HTMLInputElement | null>(null);
  const [showIconPicker, setShowIconPicker] = useState(false);
  const [customIconPreview, setCustomIconPreview] = useState<string | null>(null);
  const [customIconFile, setCustomIconFile] = useState<File | null>(null);

  const [building, setBuilding] = useState(false);
  const [buildStep, setBuildStep] = useState<string | null>(null);

  const loadCatalog = async () => {
    setLoading(true);
    try {
      const res = await callServerless('getPatcherCatalog', {});
      setPlatforms(res.platforms || []);
      setIsAdminCatalog(Boolean(res.isAdmin));
    } catch (err) {
      const msg =
        err instanceof ServerlessEndpointError ? err.message : 'Could not load App Mods catalog.';
      showToast('error', msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCatalog();
  }, []);

  useEffect(() => {
    if (!activePlatform || showIconPicker) return;
    return bindTelegramBackButton(true, () => {
      if (!building) setActivePlatform(null);
    });
  }, [activePlatform, showIconPicker, building]);

  const { detectedList, notInstalledList } = useMemo(() => {
    const detected: Array<{
      platform: PatcherPlatform;
      installed: DeviceAppInfo | null;
      inLc: LiveContainerAppInfo | null;
    }> = [];
    const missing: PatcherPlatform[] = [];
    for (const p of platforms) {
      const match = matchesPlatformInList(p, deviceApps);
      const lcMatch = matchesPlatformInList(p, lcApps);
      if (match || lcMatch) detected.push({ platform: p, installed: match, inLc: lcMatch });
      else missing.push(p);
    }
    return { detectedList: detected, notInstalledList: missing };
  }, [platforms, deviceApps, lcApps]);

  const hasDeviceScan = deviceApps.length > 0 || lcApps.length > 0;
  const activeInLiveContainer = activePlatform
    ? Boolean(matchesPlatformInList(activePlatform, lcApps))
    : false;

  const openStudio = (platform: PatcherPlatform) => {
    haptics.impact('light');
    setActivePlatform(platform);
    setSelectedTweakIds(platform.tweaks.filter((t) => t.defaultEnabled).map((t) => t.id));
    setCustomAppName(platform.name);
    setCloneMode(true);
    setInstallMode(hasCloudCert ? 'cloud' : 'livecontainer');
    setRiskAccepted(!platform.highBanRisk);
    setCustomIconPreview(null);
    setCustomIconFile(null);
    setBuildStep(null);
  };

  const toggleTweak = (tweakId: number) => {
    haptics.selection();
    setSelectedTweakIds((prev) =>
      prev.includes(tweakId) ? prev.filter((id) => id !== tweakId) : [...prev, tweakId]
    );
  };

  const handleIconFileSelected = async (file: File | undefined) => {
    if (!file) return;
    try {
      const pngFile = await renderSourceTo512PngFile(file);
      const previewUrl = URL.createObjectURL(pngFile);
      setCustomIconFile(pngFile);
      setCustomIconPreview(previewUrl);
      haptics.notify('success');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Invalid image file.');
    }
  };

  const handleIconPickerSelect = async (svgDataUrl: string) => {
    try {
      const pngFile = await renderSourceTo512PngFile(svgDataUrl);
      setCustomIconFile(pngFile);
      setCustomIconPreview(svgDataUrl);
      setShowIconPicker(false);
      haptics.notify('success');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not render icon.');
    }
  };

  const handleBuildAndInstall = async () => {
    if (!activePlatform) return;
    if (!activePlatform.hasBaseIpa) {
      showToast('error', `${activePlatform.name} base IPA is not configured yet in Admin → App Mods.`);
      return;
    }
    if (activePlatform.highBanRisk && !riskAccepted) {
      showToast('error', 'Confirm the Snapchat account-risk warning before continuing.');
      return;
    }
    if ((installMode === 'free' || installMode === 'livecontainer') && bridgeRunning) {
      showToast('info', 'Another A7Pass task is currently running on your iPhone.');
      return;
    }

    haptics.impact('medium');
    setBuilding(true);
    try {
      let customIconR2Key: string | null = null;
      if (customIconFile) {
        setBuildStep('Uploading custom icon...');
        const iconPresign = await callServerless('buildPatchedApp', {
          action: 'presignIcon',
          fileSizeBytes: customIconFile.size,
        });
        if (!iconPresign.uploadUrl || !iconPresign.r2Key) {
          throw new Error('Could not prepare custom icon upload.');
        }
        await uploadFileToPresignedUrl(iconPresign.uploadUrl, customIconFile);
        customIconR2Key = iconPresign.r2Key;
      }

      setBuildStep(
        installMode === 'livecontainer'
          ? 'Preparing LiveContainer patch...'
          : selectedTweakIds.length > 0
            ? `Applying ${selectedTweakIds.length} tweak${selectedTweakIds.length > 1 ? 's' : ''}...`
            : 'Preparing patched build...'
      );

      const trimmedName = customAppName.trim();
      const nameChanged =
        trimmedName && trimmedName !== activePlatform.name ? trimmedName : undefined;

      const res = await callServerless('buildPatchedApp', {
        action: 'build',
        platformSlug: activePlatform.slug,
        tweakIds: selectedTweakIds,
        customAppName: nameChanged,
        customIconR2Key,
        cloneMode,
        installMode,
      });

      if (res.mode === 'livecontainer' && res.ipaUrl) {
        setActivePlatform(null);
        onLaunchLiveContainerPatch({
          platformSlug: res.platformSlug || activePlatform.slug,
          bundleId: res.bundleId || activePlatform.bundleId,
          bundleAliases: res.bundleAliases || activePlatform.bundleAliases || [activePlatform.bundleId],
          name: res.displayName || activePlatform.name,
          ipaUrl: res.ipaUrl,
          tweakUrls: res.tweakUrls || [],
          liveContainerIpaUrl: res.liveContainerIpaUrl || '',
          customName: res.customName || undefined,
          customIconUrl: res.customIconUrl || undefined,
        });
        return;
      }

      if (res.mode === 'free' && res.ipaUrl) {
        setActivePlatform(null);
        onLaunchFreeInstall({
          url: res.ipaUrl,
          name: res.displayName || activePlatform.name,
          customName: res.customName || undefined,
          customIconUrl: res.customIconUrl || undefined,
          cloneMode: res.cloneMode,
        });
        return;
      }

      if (res.mode === 'cloud') {
        haptics.notify('success');
        showToast('success', `${trimmedName || activePlatform.name} sent to Cloud Signer!`);
        setActivePlatform(null);
        onCloudJobStarted();
        return;
      }

      throw new Error('Unexpected build response from server.');
    } catch (err) {
      const msg =
        err instanceof ServerlessEndpointError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Build failed.';
      haptics.notify('error');
      showToast('error', msg);
    } finally {
      setBuilding(false);
      setBuildStep(null);
    }
  };

  const renderPlatformCard = (
    platform: PatcherPlatform,
    installedInfo: DeviceAppInfo | null,
    inLc: LiveContainerAppInfo | null
  ) => {
    return (
      <button
        key={platform.slug}
        type="button"
        onClick={() => openStudio(platform)}
        className="w-full rounded-[18px] p-3 flex items-center gap-3 text-left transition-all active:scale-[0.985]"
        style={{
          background: 'var(--lg-surface-subtle)',
          border: '1px solid var(--lg-border)',
        }}
      >
        <div
          className="h-12 w-12 rounded-[14px] flex items-center justify-center shrink-0 overflow-hidden"
          style={{
            background: '#FFFFFF',
            border: '1px solid var(--lg-border)',
          }}
        >
          {platform.iconUrl ? (
            <img
              src={platform.iconUrl}
              alt={platform.name}
              className="h-7 w-7 object-contain"
              loading="lazy"
            />
          ) : (
            <Wrench className="h-5 w-5 text-[#007AFF]" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <p
              className="text-[14px] font-bold truncate"
              style={{ color: 'var(--lg-text-primary)' }}
            >
              {platform.name}
            </p>
            {inLc && (
              <span className="rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold bg-[#007AFF]/12 text-[#007AFF]">
                In LiveContainer
              </span>
            )}
            {platform.highBanRisk && (
              <span className="rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300">
                High Risk
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
            {installedInfo && (
              <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                Installed{installedInfo.version ? ` v${installedInfo.version}` : ''}
              </span>
            )}
            <span className="text-[11px]" style={{ color: 'var(--lg-text-muted)' }}>
              {platform.tweaks.length > 0
                ? `${platform.tweaks.length} mod${platform.tweaks.length > 1 ? 's' : ''}`
                : 'Name & Icon'}
              {platform.hasBaseIpa ? '' : ' • Admin Upload Needed'}
            </span>
          </div>
        </div>

        <span
          className="shrink-0 rounded-full px-3 py-1.5 text-[11.5px] font-semibold"
          style={{
            background: platform.hasBaseIpa ? '#007AFF' : 'var(--lg-surface-muted)',
            color: platform.hasBaseIpa ? '#FFFFFF' : 'var(--lg-text-muted)',
          }}
        >
          {platform.hasBaseIpa ? 'Customize' : 'Admin'}
        </span>
      </button>
    );
  };

  return (
    <div className="space-y-3.5">
      {/* Engine & LiveContainer Scanner Card */}
      <LiquidGlassCard elevated className="p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="h-10 w-10 rounded-[13px] flex items-center justify-center shrink-0"
              style={{
                background: liveContainerInstalled
                  ? 'rgba(16, 185, 129, 0.12)'
                  : 'rgba(0, 122, 255, 0.12)',
              }}
            >
              {liveContainerInstalled ? (
                <ShieldCheck className="h-5 w-5 text-emerald-600" />
              ) : (
                <Box className="h-5 w-5 text-[#007AFF]" />
              )}
            </div>
            <div className="min-w-0">
              <p
                className="text-[14px] font-bold truncate"
                style={{ color: 'var(--lg-text-primary)' }}
              >
                App Patcher Studio
              </p>
              <p
                className="text-[11.5px] truncate"
                style={{ color: 'var(--lg-text-secondary)' }}
              >
                {liveContainerInstalled
                  ? `LiveContainer Ready • ${lcApps.length} guest app${lcApps.length === 1 ? '' : 's'}`
                  : hasDeviceScan
                    ? `${detectedList.length} supported app${detectedList.length === 1 ? '' : 's'} detected`
                    : hasCloudCert
                      ? 'Cloud OTA ready — or scan iPhone for LiveContainer'
                      : bridgeReady
                        ? 'Tap Scan iPhone to detect apps & LiveContainer'
                        : 'Connect A7Pass for unlimited LiveContainer mods'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onScanDeviceApps}
            disabled={bridgeRunning}
            className="shrink-0 rounded-full px-3.5 py-2 text-[12px] font-semibold flex items-center gap-1.5 transition-all active:scale-95 disabled:opacity-50"
            style={{
              background: '#007AFF',
              color: '#FFFFFF',
            }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${bridgeRunning ? 'animate-spin' : ''}`} />
            <span>{hasDeviceScan ? 'Rescan' : 'Scan iPhone'}</span>
          </button>
        </div>
      </LiquidGlassCard>

      {/* Main Platforms List */}
      <LiquidGlassCard elevated className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-[#007AFF]" />
            <h3 className="text-[14px] font-bold" style={{ color: 'var(--lg-text-primary)' }}>
              {hasDeviceScan && !hasCloudCert ? 'Detected on Your iPhone' : 'Available App Mods'}
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            {isAdminCatalog && (
              <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold bg-[#007AFF]/12 text-[#007AFF]">
                Admin View
              </span>
            )}
            <span
              className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
              style={{
                background: 'var(--lg-surface-muted)',
                color: 'var(--lg-text-secondary)',
              }}
            >
              {hasDeviceScan && !hasCloudCert ? detectedList.length : platforms.length}
            </span>
          </div>
        </div>

        {loading ? (
          <div className="space-y-2.5">
            {[1, 2, 3].map((k) => (
              <div
                key={k}
                className="h-16 rounded-[18px] animate-pulse"
                style={{ background: 'var(--lg-surface-subtle)' }}
              />
            ))}
          </div>
        ) : platforms.length === 0 ? (
          <div
            className="rounded-[16px] p-5 text-center space-y-1.5"
            style={{
              background: 'var(--lg-surface-subtle)',
              border: '1px solid var(--lg-border)',
            }}
          >
            <p className="text-[13.5px] font-bold" style={{ color: 'var(--lg-text-primary)' }}>
              No modded apps published yet
            </p>
            <p className="text-[12px]" style={{ color: 'var(--lg-text-muted)' }}>
              New ad-free &amp; customized apps will appear here automatically as soon as the store
              admin publishes them.
            </p>
          </div>
        ) : hasDeviceScan && !hasCloudCert ? (
          detectedList.length > 0 ? (
            <div className="space-y-2">
              {detectedList.map(({ platform, installed, inLc }) =>
                renderPlatformCard(platform, installed, inLc)
              )}
            </div>
          ) : (
            <div
              className="rounded-[16px] p-4 text-center space-y-1.5"
              style={{
                background: 'var(--lg-surface-subtle)',
                border: '1px solid var(--lg-border)',
              }}
            >
              <p className="text-[13px] font-semibold" style={{ color: 'var(--lg-text-primary)' }}>
                No matching apps detected on your iPhone yet
              </p>
              <p className="text-[11.5px]" style={{ color: 'var(--lg-text-muted)' }}>
                Install the app from the App Store first and tap Rescan, or open the list below to
                install inside LiveContainer directly.
              </p>
            </div>
          )
        ) : (
          <div className="space-y-2">
            {platforms.map((platform) =>
              renderPlatformCard(
                platform,
                matchesPlatformInList(platform, deviceApps),
                matchesPlatformInList(platform, lcApps)
              )
            )}
          </div>
        )}

        {/* Collapsible uninstalled apps section when filtered by iPhone scan */}
        {hasDeviceScan && !hasCloudCert && notInstalledList.length > 0 && (
          <div className="pt-2 border-t" style={{ borderColor: 'var(--lg-border)' }}>
            <button
              type="button"
              onClick={() => {
                haptics.selection();
                setShowUninstalled((v) => !v);
              }}
              className="w-full flex items-center justify-between py-1.5 text-[12px] font-semibold"
              style={{ color: 'var(--lg-text-muted)' }}
            >
              <span>Other Available Apps ({notInstalledList.length})</span>
              <ChevronDown
                className={`h-4 w-4 transition-transform ${showUninstalled ? 'rotate-180' : ''}`}
              />
            </button>

            {showUninstalled && (
              <div className="mt-2 space-y-2">
                {notInstalledList.map((platform) => renderPlatformCard(platform, null, null))}
              </div>
            )}
          </div>
        )}
      </LiquidGlassCard>

      {/* Centered Liquid Glass Patcher Studio Modal */}
      <AnimatePresence>
        {activePlatform && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{
              background: 'rgba(15, 23, 42, 0.55)',
              backdropFilter: 'blur(12px)',
              WebkitBackdropFilter: 'blur(12px)',
            }}
            onClick={() => {
              if (!building) setActivePlatform(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 12 }}
              transition={LIQUID_SPRING}
              className="liquid-glass-modal w-full max-w-[440px] max-h-[86vh] overflow-y-auto rounded-[28px] p-5 space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="h-12 w-12 rounded-[15px] bg-white border border-black/5 flex items-center justify-center overflow-hidden shrink-0">
                    {customIconPreview ? (
                      <img
                        src={customIconPreview}
                        alt="Custom icon"
                        className="h-full w-full object-cover"
                      />
                    ) : activePlatform.iconUrl ? (
                      <img
                        src={activePlatform.iconUrl}
                        alt={activePlatform.name}
                        className="h-7 w-7 object-contain"
                      />
                    ) : (
                      <Wrench className="h-5 w-5 text-[#007AFF]" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h3
                      className="text-[16px] font-bold truncate"
                      style={{ color: 'var(--lg-text-primary)' }}
                    >
                      {activePlatform.name} Studio
                    </h3>
                    <p
                      className="text-[11.5px] truncate"
                      style={{ color: 'var(--lg-text-secondary)' }}
                    >
                      {activePlatform.hasBaseIpa
                        ? `${activePlatform.baseVersion ? `v${activePlatform.baseVersion}` : 'Ready'}${activePlatform.baseSizeBytes ? ` • ${formatBytes(activePlatform.baseSizeBytes)}` : ''}`
                        : 'Base IPA not uploaded yet'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={building}
                  onClick={() => setActivePlatform(null)}
                  className="h-8 w-8 rounded-full flex items-center justify-center shrink-0"
                  style={{
                    background: 'var(--lg-surface-muted)',
                    color: 'var(--lg-text-secondary)',
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Snapchat High-Ban-Risk Banner */}
              {activePlatform.highBanRisk && (
                <div className="rounded-[16px] p-3.5 bg-amber-500/12 border border-amber-500/30 space-y-2.5">
                  <div className="flex items-start gap-2.5">
                    <ShieldAlert className="h-4.5 w-4.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="text-[12.5px] font-bold text-amber-800 dark:text-amber-300">
                        High Account Ban Risk (Snapchat)
                      </p>
                      <p className="text-[11.5px] leading-relaxed text-amber-900/80 dark:text-amber-200/85">
                        {activePlatform.riskNote ||
                          'Snapchat actively detects sideloaded or modified builds and may lock or ban accounts. Only use a secondary account.'}
                      </p>
                    </div>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer text-[12px] font-semibold text-amber-900 dark:text-amber-200">
                    <input
                      type="checkbox"
                      checked={riskAccepted}
                      onChange={(e) => setRiskAccepted(e.target.checked)}
                      className="h-4 w-4 accent-amber-600 rounded"
                    />
                    <span>I understand the ban risk and want to proceed</span>
                  </label>
                </div>
              )}

              {/* Base IPA Missing Notice (Admin preview only) */}
              {!activePlatform.hasBaseIpa && (
                <div className="rounded-[16px] p-3.5 bg-sky-500/10 border border-sky-500/25 flex items-start gap-2.5">
                  <AlertTriangle className="h-4 w-4 text-sky-600 shrink-0 mt-0.5" />
                  <p
                    className="text-[12px] leading-relaxed"
                    style={{ color: 'var(--lg-text-secondary)' }}
                  >
                    Upload the decrypted Base IPA for <strong>{activePlatform.name}</strong> in{' '}
                    <strong>Admin → App Mods</strong> to publish it to users.
                  </p>
                </div>
              )}

              {/* Modular Features / Tweaks */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span
                    className="text-[12px] font-bold uppercase tracking-wide"
                    style={{ color: 'var(--lg-text-secondary)' }}
                  >
                    Features &amp; Tweaks
                  </span>
                  <span className="text-[11px]" style={{ color: 'var(--lg-text-muted)' }}>
                    {selectedTweakIds.length} selected
                  </span>
                </div>

                {activePlatform.tweaks.length === 0 ? (
                  <div
                    className="rounded-[14px] p-3 text-[12px]"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      color: 'var(--lg-text-muted)',
                    }}
                  >
                    No extra tweak modules added yet — you can customize the App Name &amp; Icon
                    below.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {activePlatform.tweaks.map((tw) => {
                      const on = selectedTweakIds.includes(tw.id);
                      return (
                        <button
                          key={tw.id}
                          type="button"
                          onClick={() => toggleTweak(tw.id)}
                          className="w-full rounded-[15px] p-3 flex items-center justify-between gap-3 text-left transition-all"
                          style={{
                            background: on
                              ? 'rgba(0, 122, 255, 0.1)'
                              : 'var(--lg-surface-subtle)',
                            border: on
                              ? '1px solid rgba(0, 122, 255, 0.35)'
                              : '1px solid var(--lg-border)',
                          }}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className="text-[13px] font-semibold"
                                style={{ color: 'var(--lg-text-primary)' }}
                              >
                                {tw.name}
                              </span>
                              <span
                                className="rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold"
                                style={{
                                  background: 'var(--lg-surface-muted)',
                                  color: 'var(--lg-text-secondary)',
                                }}
                              >
                                {CATEGORY_LABEL[tw.category] || 'Feature'}
                              </span>
                            </div>
                            {tw.description && (
                              <p
                                className="text-[11px] mt-0.5 line-clamp-2"
                                style={{ color: 'var(--lg-text-muted)' }}
                              >
                                {tw.description}
                              </p>
                            )}
                          </div>
                          <div
                            className="h-5 w-5 rounded-full flex items-center justify-center shrink-0"
                            style={{
                              background: on ? '#007AFF' : 'transparent',
                              border: on ? 'none' : '1.5px solid var(--lg-border-strong)',
                              color: '#FFFFFF',
                            }}
                          >
                            {on && <Check className="h-3 w-3" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Custom App Name & Custom Icon */}
              <div className="space-y-2.5">
                <span
                  className="text-[12px] font-bold uppercase tracking-wide block"
                  style={{ color: 'var(--lg-text-secondary)' }}
                >
                  App Name &amp; Icon
                </span>

                <input
                  type="text"
                  value={customAppName}
                  onChange={(e) => setCustomAppName(e.target.value)}
                  maxLength={60}
                  placeholder={activePlatform.name}
                  className="w-full rounded-[14px] px-3.5 py-2.5 text-[13.5px] font-medium outline-none"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-border-strong)',
                    color: 'var(--lg-text-primary)',
                  }}
                />

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => iconFileInputRef.current?.click()}
                    className="rounded-[14px] py-2.5 px-3 text-[12px] font-semibold flex items-center justify-center gap-1.5"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border)',
                      color: 'var(--lg-text-primary)',
                    }}
                  >
                    <ImagePlus className="h-4 w-4 text-[#007AFF]" />
                    <span>Upload Icon</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      haptics.selection();
                      setShowIconPicker(true);
                    }}
                    className="rounded-[14px] py-2.5 px-3 text-[12px] font-semibold flex items-center justify-center gap-1.5"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border)',
                      color: 'var(--lg-text-primary)',
                    }}
                  >
                    <Grid2x2 className="h-4 w-4 text-[#007AFF]" />
                    <span>3,400+ Logos</span>
                  </button>
                </div>

                {customIconPreview && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomIconPreview(null);
                      setCustomIconFile(null);
                    }}
                    className="text-[11.5px] font-semibold text-rose-500"
                  >
                    Reset to original app icon
                  </button>
                )}

                <input
                  ref={iconFileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    void handleIconFileSelected(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </div>

              {/* Delivery Engine Selector (3 modes: LiveContainer | Cloud OTA | Free Slot) */}
              <div className="space-y-1.5">
                <span
                  className="text-[12px] font-bold uppercase tracking-wide block"
                  style={{ color: 'var(--lg-text-secondary)' }}
                >
                  Install Engine
                </span>
                <div
                  className="grid grid-cols-3 gap-1 rounded-[15px] p-1"
                  style={{
                    background: 'var(--lg-seg-bg)',
                    border: '1px solid var(--lg-border)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      haptics.selection();
                      setInstallMode('livecontainer');
                    }}
                    className="rounded-[11px] py-2 px-1.5 text-[11px] font-semibold flex items-center justify-center gap-1"
                    style={{
                      background:
                        installMode === 'livecontainer' ? 'var(--lg-seg-active)' : 'transparent',
                      color:
                        installMode === 'livecontainer'
                          ? 'var(--lg-text-primary)'
                          : 'var(--lg-text-secondary)',
                    }}
                  >
                    <Box className="h-3.5 w-3.5 text-[#007AFF] shrink-0" />
                    <span className="truncate">LiveContainer</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      haptics.selection();
                      setInstallMode('cloud');
                    }}
                    className="rounded-[11px] py-2 px-1.5 text-[11px] font-semibold flex items-center justify-center gap-1"
                    style={{
                      background: installMode === 'cloud' ? 'var(--lg-seg-active)' : 'transparent',
                      color:
                        installMode === 'cloud'
                          ? 'var(--lg-text-primary)'
                          : 'var(--lg-text-secondary)',
                    }}
                  >
                    <Cloud className="h-3.5 w-3.5 text-[#007AFF] shrink-0" />
                    <span className="truncate">Cloud 1-Yr</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      haptics.selection();
                      setInstallMode('free');
                    }}
                    className="rounded-[11px] py-2 px-1.5 text-[11px] font-semibold flex items-center justify-center gap-1"
                    style={{
                      background: installMode === 'free' ? 'var(--lg-seg-active)' : 'transparent',
                      color:
                        installMode === 'free'
                          ? 'var(--lg-text-primary)'
                          : 'var(--lg-text-secondary)',
                    }}
                  >
                    <Smartphone className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    <span className="truncate">Free 7d</span>
                  </button>
                </div>

                <p className="text-[11px] leading-snug" style={{ color: 'var(--lg-text-muted)' }}>
                  {installMode === 'livecontainer'
                    ? activeInLiveContainer
                      ? 'Fast Mode: already in LiveContainer — tweaks, name & icon update in ~2 seconds via house_arrest!'
                      : liveContainerInstalled
                        ? 'Unlimited apps inside LiveContainer with direct .dylib/.deb injection via house_arrest.'
                        : 'Auto-installs LiveContainer (1 free slot), then installs & injects tweaks automatically.'
                    : installMode === 'cloud'
                      ? 'Standalone Home Screen app signed with your 1-Year Cert (no Scan iPhone required).'
                      : 'Standalone Home Screen app using 1 of your 3 free 7-day Apple ID slots.'}
                </p>
              </div>

              {/* Clone vs Replace (shown for standalone Cloud / Free modes) */}
              {installMode !== 'livecontainer' && (
                <div className="space-y-1.5">
                  <span
                    className="text-[12px] font-bold uppercase tracking-wide block"
                    style={{ color: 'var(--lg-text-secondary)' }}
                  >
                    Install Mode
                  </span>
                  <div
                    className="grid grid-cols-2 gap-1.5 rounded-[15px] p-1"
                    style={{
                      background: 'var(--lg-seg-bg)',
                      border: '1px solid var(--lg-border)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        haptics.selection();
                        setCloneMode(true);
                      }}
                      className="rounded-[11px] py-2 px-2 text-[12px] font-semibold flex items-center justify-center gap-1.5"
                      style={{
                        background: cloneMode ? 'var(--lg-seg-active)' : 'transparent',
                        color: cloneMode ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
                      }}
                    >
                      <Copy className="h-3.5 w-3.5 text-[#007AFF]" />
                      <span>Clone (Side-by-Side)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        haptics.selection();
                        setCloneMode(false);
                      }}
                      className="rounded-[11px] py-2 px-2 text-[12px] font-semibold flex items-center justify-center gap-1.5"
                      style={{
                        background: !cloneMode ? 'var(--lg-seg-active)' : 'transparent',
                        color: !cloneMode ? 'var(--lg-text-primary)' : 'var(--lg-text-secondary)',
                      }}
                    >
                      <Sparkles className="h-3.5 w-3.5 text-[#007AFF]" />
                      <span>Replace Original</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={building}
                  onClick={() => setActivePlatform(null)}
                  className="rounded-full py-3 text-[13.5px] font-semibold"
                  style={{
                    background: 'var(--lg-surface-muted)',
                    color: 'var(--lg-text-primary)',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    building ||
                    !activePlatform.hasBaseIpa ||
                    (activePlatform.highBanRisk && !riskAccepted)
                  }
                  onClick={() => void handleBuildAndInstall()}
                  className="rounded-full py-3 text-[13.5px] font-semibold text-white transition-all active:scale-95 disabled:opacity-45"
                  style={{ background: '#007AFF' }}
                >
                  {building
                    ? buildStep || 'Building...'
                    : installMode === 'livecontainer'
                      ? activeInLiveContainer
                        ? 'Apply Patch'
                        : 'Install & Patch'
                      : 'Build & Install'}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 3,400+ Platform Logo Picker */}
      <PlatformIconPicker
        open={showIconPicker}
        onClose={() => setShowIconPicker(false)}
        onSelect={(dataUrl) => void handleIconPickerSelect(dataUrl)}
        onError={(msg) => showToast('error', msg)}
      />
    </div>
  );
}
