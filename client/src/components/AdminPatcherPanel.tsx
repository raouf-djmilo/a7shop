import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  FileArchive,
  Link2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  UploadCloud,
  Wrench,
} from 'lucide-react';
import type { PatcherPlatform, PatcherTweakCategory } from '../types/domain';
import { LiquidGlassCard } from './LiquidGlassCard';
import { inspectIpaFile } from '../lib/ipaInspector';
import { uploadFileToPresignedUrl } from '../lib/presignedUpload';
import { callServerless, ServerlessEndpointError } from '../lib/serverlessClient';
import { haptics } from '../lib/telegram';
import { useAppStore } from '../store/useAppStore';

const MAX_BASE_IPA_BYTES = 350 * 1024 * 1024;
const MAX_TWEAK_BYTES = 50 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function AdminPatcherPanel() {
  const showToast = useAppStore((s) => s.showToast);

  const [platforms, setPlatforms] = useState<PatcherPlatform[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedSlug, setSelectedSlug] = useState<string>('youtube');

  // Base IPA Upload / URL state
  const baseIpaInputRef = useRef<HTMLInputElement | null>(null);
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [baseVersionInput, setBaseVersionInput] = useState('');
  const [uploadingBase, setUploadingBase] = useState(false);
  const [baseUploadPct, setBaseUploadPct] = useState(0);
  const [savingPlatform, setSavingPlatform] = useState(false);

  // Add Modular Tweak state
  const tweakFileInputRef = useRef<HTMLInputElement | null>(null);
  const [tweakName, setTweakName] = useState('');
  const [tweakCategory, setTweakCategory] = useState<PatcherTweakCategory>('adblock');
  const [tweakDescription, setTweakDescription] = useState('');
  const [tweakVersion, setTweakVersion] = useState('1.0');
  const [tweakDefaultOn, setTweakDefaultOn] = useState(true);
  const [tweakFile, setTweakFile] = useState<File | null>(null);
  const [uploadingTweak, setUploadingTweak] = useState(false);
  const [tweakUploadPct, setTweakUploadPct] = useState(0);

  const loadPlatforms = async () => {
    setLoading(true);
    try {
      const res = await callServerless('adminManagePatcher', { action: 'list' });
      const list = res.platforms || [];
      setPlatforms(list);
      if (list.length > 0 && !list.some((p) => p.slug === selectedSlug)) {
        setSelectedSlug(list[0].slug);
      }
    } catch (err) {
      const msg = err instanceof ServerlessEndpointError ? err.message : 'Failed to load App Mods.';
      showToast('error', msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPlatforms();
  }, []);

  const currentPlatform = platforms.find((p) => p.slug === selectedSlug) || null;

  useEffect(() => {
    if (!currentPlatform) return;
    setBaseUrlInput(currentPlatform.baseIpaUrl || '');
    setBaseVersionInput(currentPlatform.baseVersion || '');
  }, [currentPlatform?.slug, currentPlatform?.baseIpaUrl, currentPlatform?.baseVersion]);

  const handleUploadBaseIpa = async (file: File | undefined) => {
    if (!file || !currentPlatform) return;
    if (!file.name.toLowerCase().endsWith('.ipa')) {
      showToast('error', 'Base app package must end in .ipa');
      return;
    }
    if (file.size > MAX_BASE_IPA_BYTES) {
      showToast('error', 'Base IPA exceeds 350 MB limit.');
      return;
    }

    setUploadingBase(true);
    setBaseUploadPct(0);
    try {
      let detectedVersion = baseVersionInput.trim();
      try {
        const meta = await inspectIpaFile(file);
        if (meta.version) detectedVersion = meta.version;
      } catch {
        // non-fatal
      }

      const presign = await callServerless('adminManagePatcher', {
        action: 'presignBaseIpa',
        platformSlug: currentPlatform.slug,
        filename: file.name,
        fileSizeBytes: file.size,
      });
      if (!presign.uploadUrl || !presign.r2Key) {
        throw new Error('Could not obtain R2 upload URL.');
      }

      await uploadFileToPresignedUrl(presign.uploadUrl, file, {
        onProgress: (pct) => setBaseUploadPct(pct),
      });

      const saved = await callServerless('adminManagePatcher', {
        action: 'savePlatform',
        platformSlug: currentPlatform.slug,
        baseIpaR2Key: presign.r2Key,
        baseVersion: detectedVersion || null,
        baseSizeBytes: file.size,
      });
      if (saved.platforms) setPlatforms(saved.platforms);
      haptics.notify('success');
      showToast('success', `${currentPlatform.name} Base IPA uploaded!`);
    } catch (err) {
      const msg =
        err instanceof ServerlessEndpointError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Base IPA upload failed.';
      showToast('error', msg);
    } finally {
      setUploadingBase(false);
      setBaseUploadPct(0);
    }
  };

  const handleSaveBaseUrl = async () => {
    if (!currentPlatform) return;
    const url = baseUrlInput.trim();
    if (url && !url.startsWith('https://')) {
      showToast('error', 'Direct IPA URL must start with https://');
      return;
    }
    setSavingPlatform(true);
    try {
      const saved = await callServerless('adminManagePatcher', {
        action: 'savePlatform',
        platformSlug: currentPlatform.slug,
        baseIpaUrl: url || null,
        baseVersion: baseVersionInput.trim() || null,
      });
      if (saved.platforms) setPlatforms(saved.platforms);
      haptics.notify('success');
      showToast('success', `${currentPlatform.name} settings saved.`);
    } catch (err) {
      showToast('error', err instanceof ServerlessEndpointError ? err.message : 'Save failed.');
    } finally {
      setSavingPlatform(false);
    }
  };

  const handleTogglePlatformActive = async (platform: PatcherPlatform) => {
    try {
      const saved = await callServerless('adminManagePatcher', {
        action: 'savePlatform',
        platformSlug: platform.slug,
        isActive: !platform.isActive,
      });
      if (saved.platforms) setPlatforms(saved.platforms);
      haptics.selection();
    } catch (err) {
      showToast('error', err instanceof ServerlessEndpointError ? err.message : 'Update failed.');
    }
  };

  const handleCreateTweak = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPlatform) return;
    if (!tweakName.trim()) {
      showToast('error', 'Enter a feature/tweak name (e.g. Ad-Blocker).');
      return;
    }
    if (!tweakFile) {
      showToast('error', 'Select a .dylib or .deb file to upload.');
      return;
    }
    const lower = tweakFile.name.toLowerCase();
    if (!lower.endsWith('.dylib') && !lower.endsWith('.deb')) {
      showToast('error', 'Tweak file must end in .dylib or .deb');
      return;
    }
    if (tweakFile.size > MAX_TWEAK_BYTES) {
      showToast('error', 'Tweak file exceeds 50 MB limit.');
      return;
    }

    setUploadingTweak(true);
    setTweakUploadPct(0);
    try {
      const presign = await callServerless('adminManagePatcher', {
        action: 'presignTweak',
        platformSlug: currentPlatform.slug,
        filename: tweakFile.name,
        fileSizeBytes: tweakFile.size,
      });
      if (!presign.uploadUrl || !presign.r2Key) {
        throw new Error('Could not obtain tweak upload URL.');
      }

      await uploadFileToPresignedUrl(presign.uploadUrl, tweakFile, {
        onProgress: (pct) => setTweakUploadPct(pct),
      });

      const created = await callServerless('adminManagePatcher', {
        action: 'createTweak',
        platformSlug: currentPlatform.slug,
        name: tweakName.trim(),
        category: tweakCategory,
        description: tweakDescription.trim(),
        version: tweakVersion.trim() || '1.0',
        defaultEnabled: tweakDefaultOn,
        tweakR2Key: presign.r2Key,
        tweakFilename: presign.safeFilename || tweakFile.name,
        tweakSizeBytes: tweakFile.size,
      });
      if (created.platforms) setPlatforms(created.platforms);
      setTweakName('');
      setTweakDescription('');
      setTweakVersion('1.0');
      setTweakFile(null);
      haptics.notify('success');
      showToast('success', `Added "${tweakName.trim()}" to ${currentPlatform.name}!`);
    } catch (err) {
      const msg =
        err instanceof ServerlessEndpointError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Could not upload tweak.';
      showToast('error', msg);
    } finally {
      setUploadingTweak(false);
      setTweakUploadPct(0);
    }
  };

  const handleToggleTweak = async (tweakId: number, currentActive: boolean) => {
    try {
      const res = await callServerless('adminManagePatcher', {
        action: 'toggleTweak',
        tweakId,
        isActive: !currentActive,
      });
      if (res.platforms) setPlatforms(res.platforms);
      haptics.selection();
    } catch (err) {
      showToast('error', err instanceof ServerlessEndpointError ? err.message : 'Toggle failed.');
    }
  };

  const handleDeleteTweak = async (tweakId: number) => {
    try {
      const res = await callServerless('adminManagePatcher', {
        action: 'deleteTweak',
        tweakId,
      });
      if (res.platforms) setPlatforms(res.platforms);
      haptics.notify('success');
      showToast('success', 'Tweak removed.');
    } catch (err) {
      showToast('error', err instanceof ServerlessEndpointError ? err.message : 'Delete failed.');
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Platform Selector Strip */}
      <LiquidGlassCard elevated className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wrench className="h-4 w-4 text-[#007AFF]" />
            <h3 className="text-[14px] font-bold" style={{ color: 'var(--lg-text-primary)' }}>
              App Patcher Platforms (7)
            </h3>
          </div>
          <button
            type="button"
            onClick={() => void loadPlatforms()}
            className="h-8 w-8 rounded-full flex items-center justify-center"
            style={{ background: 'var(--lg-surface-muted)', color: 'var(--lg-text-secondary)' }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {platforms.map((p) => {
            const active = p.slug === selectedSlug;
            return (
              <button
                key={p.slug}
                type="button"
                onClick={() => {
                  haptics.selection();
                  setSelectedSlug(p.slug);
                }}
                className="rounded-[15px] p-2.5 flex items-center gap-2.5 text-left transition-all"
                style={{
                  background: active ? 'rgba(0, 122, 255, 0.1)' : 'var(--lg-surface-subtle)',
                  border: active
                    ? '1px solid rgba(0, 122, 255, 0.45)'
                    : '1px solid var(--lg-border)',
                  opacity: p.isActive ? 1 : 0.55,
                }}
              >
                <div className="h-9 w-9 rounded-[10px] bg-white flex items-center justify-center shrink-0">
                  {p.iconUrl ? (
                    <img src={p.iconUrl} alt={p.name} className="h-5 w-5 object-contain" />
                  ) : (
                    <Wrench className="h-4 w-4 text-[#007AFF]" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p
                    className="text-[12.5px] font-bold truncate"
                    style={{ color: 'var(--lg-text-primary)' }}
                  >
                    {p.name}
                  </p>
                  <p
                    className={`text-[10.5px] font-medium truncate ${
                      p.hasBaseIpa ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'
                    }`}
                  >
                    {p.hasBaseIpa ? `IPA Ready • ${p.tweaks.length} mods` : 'Upload Base IPA'}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </LiquidGlassCard>

      {/* Selected Platform Configuration */}
      {currentPlatform && (
        <>
          <LiquidGlassCard elevated className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h4
                    className="text-[14.5px] font-bold truncate"
                    style={{ color: 'var(--lg-text-primary)' }}
                  >
                    {currentPlatform.name} Base IPA
                  </h4>
                  {currentPlatform.highBanRisk && (
                    <ShieldAlert className="h-4 w-4 text-amber-500 shrink-0" />
                  )}
                </div>
                <p className="text-[11px] truncate" style={{ color: 'var(--lg-text-muted)' }}>
                  {currentPlatform.bundleId}
                </p>
              </div>

              <button
                type="button"
                onClick={() => void handleTogglePlatformActive(currentPlatform)}
                className="rounded-full px-3 py-1.5 text-[11.5px] font-semibold flex items-center gap-1"
                style={{
                  background: currentPlatform.isActive
                    ? 'rgba(16, 185, 129, 0.14)'
                    : 'var(--lg-surface-muted)',
                  color: currentPlatform.isActive ? '#059669' : 'var(--lg-text-muted)',
                }}
              >
                {currentPlatform.isActive ? (
                  <>
                    <Eye className="h-3.5 w-3.5" /> Visible
                  </>
                ) : (
                  <>
                    <EyeOff className="h-3.5 w-3.5" /> Hidden
                  </>
                )}
              </button>
            </div>

            {currentPlatform.hasBaseIpa && (
              <div className="rounded-[14px] p-2.5 bg-emerald-500/10 border border-emerald-500/25 flex items-center gap-2 text-[12px] text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  Active Base ({currentPlatform.baseSourceType === 'r2' ? 'Cloud R2' : 'HTTPS URL'})
                  {currentPlatform.baseVersion ? ` • v${currentPlatform.baseVersion}` : ''}
                  {currentPlatform.baseSizeBytes
                    ? ` • ${formatBytes(currentPlatform.baseSizeBytes)}`
                    : ''}
                </span>
              </div>
            )}

            {/* Upload Base IPA to R2 */}
            <button
              type="button"
              disabled={uploadingBase}
              onClick={() => baseIpaInputRef.current?.click()}
              className="w-full rounded-[15px] py-3 px-4 text-[13px] font-semibold flex items-center justify-center gap-2 text-white transition-all active:scale-[0.985] disabled:opacity-60"
              style={{ background: '#007AFF' }}
            >
              <UploadCloud className="h-4 w-4" />
              <span>
                {uploadingBase
                  ? `Uploading Base IPA (${baseUploadPct}%)...`
                  : `Upload Decrypted ${currentPlatform.name} .ipa (Max 350 MB)`}
              </span>
            </button>

            <input
              ref={baseIpaInputRef}
              type="file"
              accept=".ipa,application/octet-stream"
              className="hidden"
              onChange={(e) => {
                void handleUploadBaseIpa(e.target.files?.[0]);
                e.target.value = '';
              }}
            />

            {/* Or link direct HTTPS IPA URL */}
            <div className="space-y-2 pt-1">
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2 relative">
                  <Link2
                    className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2"
                    style={{ color: 'var(--lg-text-muted)' }}
                  />
                  <input
                    type="url"
                    value={baseUrlInput}
                    onChange={(e) => setBaseUrlInput(e.target.value)}
                    placeholder="Or paste https://... decrypted .ipa URL"
                    className="w-full rounded-[13px] pl-8 pr-3 py-2 text-[12px] outline-none"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border)',
                      color: 'var(--lg-text-primary)',
                    }}
                  />
                </div>
                <input
                  type="text"
                  value={baseVersionInput}
                  onChange={(e) => setBaseVersionInput(e.target.value)}
                  placeholder="Version"
                  className="rounded-[13px] px-3 py-2 text-[12px] outline-none"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-border)',
                    color: 'var(--lg-text-primary)',
                  }}
                />
              </div>

              <button
                type="button"
                disabled={savingPlatform}
                onClick={() => void handleSaveBaseUrl()}
                className="w-full rounded-[13px] py-2 text-[12px] font-semibold"
                style={{
                  background: 'var(--lg-surface-muted)',
                  color: 'var(--lg-text-primary)',
                }}
              >
                {savingPlatform ? 'Saving...' : 'Save URL / Version'}
              </button>
            </div>
          </LiquidGlassCard>

          {/* Modular Tweaks (.dylib / .deb) Manager */}
          <LiquidGlassCard elevated className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-[14px] font-bold" style={{ color: 'var(--lg-text-primary)' }}>
                Modular Tweaks for {currentPlatform.name} ({currentPlatform.tweaks.length})
              </h4>
            </div>

            {currentPlatform.tweaks.length > 0 && (
              <div className="space-y-2">
                {currentPlatform.tweaks.map((tw) => (
                  <div
                    key={tw.id}
                    className="rounded-[14px] p-2.5 flex items-center justify-between gap-2"
                    style={{
                      background: 'var(--lg-surface-subtle)',
                      border: '1px solid var(--lg-border)',
                      opacity: tw.isActive ? 1 : 0.55,
                    }}
                  >
                    <div className="min-w-0">
                      <p
                        className="text-[12.5px] font-bold truncate"
                        style={{ color: 'var(--lg-text-primary)' }}
                      >
                        {tw.name}{' '}
                        <span
                          className="font-normal text-[11px]"
                          style={{ color: 'var(--lg-text-muted)' }}
                        >
                          v{tw.version}
                        </span>
                      </p>
                      <p className="text-[11px] truncate" style={{ color: 'var(--lg-text-muted)' }}>
                        {tw.tweakFilename} • {formatBytes(tw.tweakSizeBytes)} • {tw.category}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleToggleTweak(tw.id, tw.isActive)}
                        className="h-8 w-8 rounded-full flex items-center justify-center"
                        style={{
                          background: 'var(--lg-surface-muted)',
                          color: tw.isActive ? '#059669' : 'var(--lg-text-muted)',
                        }}
                      >
                        {tw.isActive ? (
                          <Eye className="h-3.5 w-3.5" />
                        ) : (
                          <EyeOff className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteTweak(tw.id)}
                        className="h-8 w-8 rounded-full flex items-center justify-center text-rose-500"
                        style={{ background: 'rgba(244, 63, 94, 0.1)' }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Add New Modular Tweak Form */}
            <form
              onSubmit={(e) => void handleCreateTweak(e)}
              className="space-y-2.5 pt-2 border-t"
              style={{ borderColor: 'var(--lg-border)' }}
            >
              <p className="text-[12px] font-bold" style={{ color: 'var(--lg-text-secondary)' }}>
                Add Tweak Module (.dylib / .deb)
              </p>

              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={tweakName}
                  onChange={(e) => setTweakName(e.target.value)}
                  placeholder="Feature Name (e.g. Ad-Blocker)"
                  className="rounded-[13px] px-3 py-2 text-[12.5px] outline-none"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-border)',
                    color: 'var(--lg-text-primary)',
                  }}
                />
                <select
                  value={tweakCategory}
                  onChange={(e) => setTweakCategory(e.target.value as PatcherTweakCategory)}
                  className="rounded-[13px] px-3 py-2 text-[12.5px] outline-none"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-border)',
                    color: 'var(--lg-text-primary)',
                  }}
                >
                  <option value="adblock">Ad-Blocker</option>
                  <option value="media">Media / Download</option>
                  <option value="privacy">Privacy</option>
                  <option value="ui">Interface</option>
                  <option value="other">Other</option>
                </select>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  value={tweakDescription}
                  onChange={(e) => setTweakDescription(e.target.value)}
                  placeholder="Short description for users"
                  className="col-span-2 rounded-[13px] px-3 py-2 text-[12px] outline-none"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-border)',
                    color: 'var(--lg-text-primary)',
                  }}
                />
                <input
                  type="text"
                  value={tweakVersion}
                  onChange={(e) => setTweakVersion(e.target.value)}
                  placeholder="v1.0"
                  className="rounded-[13px] px-3 py-2 text-[12px] outline-none"
                  style={{
                    background: 'var(--lg-surface-subtle)',
                    border: '1px solid var(--lg-border)',
                    color: 'var(--lg-text-primary)',
                  }}
                />
              </div>

              <button
                type="button"
                onClick={() => tweakFileInputRef.current?.click()}
                className="w-full rounded-[13px] py-2.5 px-3 text-[12px] font-semibold flex items-center justify-center gap-2"
                style={{
                  background: 'var(--lg-surface-subtle)',
                  border: '1px dashed var(--lg-border-strong)',
                  color: 'var(--lg-text-primary)',
                }}
              >
                <FileArchive className="h-4 w-4 text-[#007AFF]" />
                <span className="truncate">
                  {tweakFile
                    ? `${tweakFile.name} (${formatBytes(tweakFile.size)})`
                    : 'Choose .dylib or .deb tweak file (Max 50 MB)'}
                </span>
              </button>

              <input
                ref={tweakFileInputRef}
                type="file"
                accept=".dylib,.deb,application/octet-stream"
                className="hidden"
                onChange={(e) => {
                  setTweakFile(e.target.files?.[0] || null);
                  e.target.value = '';
                }}
              />

              <label
                className="flex items-center gap-2 text-[12px] font-medium cursor-pointer"
                style={{ color: 'var(--lg-text-secondary)' }}
              >
                <input
                  type="checkbox"
                  checked={tweakDefaultOn}
                  onChange={(e) => setTweakDefaultOn(e.target.checked)}
                  className="h-4 w-4 accent-[#007AFF] rounded"
                />
                <span>Enabled by default for users</span>
              </label>

              <button
                type="submit"
                disabled={uploadingTweak || !tweakFile || !tweakName.trim()}
                className="w-full rounded-full py-2.5 text-[13px] font-semibold text-white flex items-center justify-center gap-1.5 disabled:opacity-45"
                style={{ background: '#007AFF' }}
              >
                <Plus className="h-4 w-4" />
                <span>
                  {uploadingTweak
                    ? `Uploading Tweak (${tweakUploadPct}%)...`
                    : 'Upload & Add Tweak Module'}
                </span>
              </button>
            </form>
          </LiquidGlassCard>
        </>
      )}
    </div>
  );
}
