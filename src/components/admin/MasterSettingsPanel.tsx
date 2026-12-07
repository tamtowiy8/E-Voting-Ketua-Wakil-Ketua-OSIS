import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Globe,
  ImagePlus,
  Loader2,
  Palette,
  PenTool,
  RotateCcw,
  Save,
  Shield,
  ShieldCheck,
  Sparkles,
  Type,
} from 'lucide-react';
import type {
  MasterPlatformSettings,
  SchoolAccount,
  ThemeConfig,
  ThemeSurface,
} from '../../types/evoting';
import {
  MASTER_ADMIN_EMAIL,
  MAX_PLATFORM_LOGO_LENGTH,
  resolvePlatformLogoUrl,
} from '../../utils/schoolRegistry';
import {
  APP_FONTS,
  BACKGROUND_ANIMATIONS,
  DEFAULT_THEME,
  resolveTheme,
  THEME_PRESETS,
  THEME_SURFACES,
} from '../../utils/theme';

interface MasterSettingsPanelProps {
  settings: MasterPlatformSettings;
  masterEmail: string;
  schools: SchoolAccount[];
  activeSchoolId: string;
  onSaveMasterSettings: (nextSettings: MasterPlatformSettings) => Promise<void> | void;
  onSwitchSchool: (schoolId: string) => void;
  onNotify?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

function resizePlatformLogoToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.onload = () => {
      const dataUrl = reader.result;
      if (typeof dataUrl !== 'string') {
        reject(new Error('Format gambar tidak dikenali.'));
        return;
      }

      const img = new Image();
      img.onerror = () => reject(new Error('File bukan gambar yang valid.'));
      img.onload = () => {
        const maxSize = 280;
        let { width, height } = img;
        if (width > maxSize || height > maxSize) {
          if (width >= height) {
            height = Math.round((height * maxSize) / width);
            width = maxSize;
          } else {
            width = Math.round((width * maxSize) / height);
            height = maxSize;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, width);
        canvas.height = Math.max(1, height);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl.slice(0, MAX_PLATFORM_LOGO_LENGTH));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const pngCandidate = canvas.toDataURL('image/png');
        if (pngCandidate.length <= MAX_PLATFORM_LOGO_LENGTH) {
          resolve(pngCandidate);
          return;
        }
        // Fallback compressed JPEG when PNG exceeds Firestore 250KB bound
        const jpegCandidate = canvas.toDataURL('image/jpeg', 0.85);
        if (jpegCandidate.length <= MAX_PLATFORM_LOGO_LENGTH) {
          resolve(jpegCandidate);
          return;
        }
        reject(new Error('Ukuran gambar terlalu besar setelah dikompresi. Pilih gambar yang lebih kecil.'));
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function MasterSettingsPanel({
  settings,
  masterEmail,
  schools,
  activeSchoolId,
  onSaveMasterSettings,
  onSwitchSchool,
  onNotify,
}: MasterSettingsPanelProps) {
  const [platformTitle, setPlatformTitle] = useState(settings.platformTitle);
  const [platformLogoUrl, setPlatformLogoUrl] = useState(
    () => resolvePlatformLogoUrl(settings) || ''
  );
  const [logoError, setLogoError] = useState(false);
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [masterSignatureUrl, setMasterSignatureUrl] = useState(
    settings.masterSignatureUrl || ''
  );
  const [signatureError, setSignatureError] = useState(false);
  const [isUploadingSignature, setIsUploadingSignature] = useState(false);
  const [themeDraft, setThemeDraft] = useState<ThemeConfig>(() => resolveTheme(settings.theme));
  const [defaultAcademicYear, setDefaultAcademicYear] = useState(settings.defaultAcademicYear);
  const [allowSelfRegistration, setAllowSelfRegistration] = useState(
    settings.allowSelfRegistration
  );
  const [isSaving, setIsSaving] = useState(false);

  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const signatureInputRef = useRef<HTMLInputElement | null>(null);
  const verifiedSchools = schools.filter((s) => s.status === 'verified');

  useEffect(() => {
    setPlatformTitle(settings.platformTitle);
    setPlatformLogoUrl(resolvePlatformLogoUrl(settings) || '');
    setLogoError(false);
    setMasterSignatureUrl(settings.masterSignatureUrl || '');
    setSignatureError(false);
    setThemeDraft(resolveTheme(settings.theme));
    setDefaultAcademicYear(settings.defaultAcademicYear);
    setAllowSelfRegistration(settings.allowSelfRegistration);
  }, [settings]);

  const handleLogoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      onNotify?.('error', 'Format Tidak Didukung', 'Pilih file gambar PNG, JPG, WebP, atau SVG.');
      e.target.value = '';
      return;
    }

    setIsUploadingLogo(true);
    try {
      const compressed = await resizePlatformLogoToDataUrl(file);
      setPlatformLogoUrl(compressed);
      setLogoError(false);
      onNotify?.(
        'info',
        'Logo Aplikasi Siap Disimpan',
        `Gambar "${file.name}" berhasil dimuat. Klik Simpan Pengaturan Master untuk menerapkan.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memproses gambar logo aplikasi.';
      onNotify?.('error', 'Unggah Logo Gagal', msg);
    } finally {
      setIsUploadingLogo(false);
      e.target.value = '';
    }
  };

  const handleSignatureFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      onNotify?.('error', 'Format Tidak Didukung', 'Pilih file gambar tanda tangan PNG atau JPG.');
      e.target.value = '';
      return;
    }

    setIsUploadingSignature(true);
    try {
      const compressed = await resizePlatformLogoToDataUrl(file);
      setMasterSignatureUrl(compressed);
      setSignatureError(false);
      onNotify?.(
        'info',
        'Tanda Tangan Siap Disimpan',
        `File "${file.name}" berhasil dimuat. Klik Simpan Pengaturan Master untuk menerapkan pada struk PDF.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memproses gambar tanda tangan.';
      onNotify?.('error', 'Unggah Tanda Tangan Gagal', msg);
    } finally {
      setIsUploadingSignature(false);
      e.target.value = '';
    }
  };

  const handleSelectPreset = (presetId: string) => {
    const preset = THEME_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setThemeDraft((prev) => ({
      ...prev,
      presetId: preset.id,
      primaryColor: preset.primaryColor,
      secondaryColor: preset.secondaryColor,
      accentColor: preset.accentColor,
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    const trimmedLogo = platformLogoUrl.trim();
    if (trimmedLogo.length > MAX_PLATFORM_LOGO_LENGTH) {
      onNotify?.(
        'error',
        'URL / Data Logo Terlalu Panjang',
        'Gunakan file gambar beresolusi sedang atau tautan URL yang lebih singkat.'
      );
      return;
    }
    const trimmedSignature = masterSignatureUrl.trim();
    if (trimmedSignature.length > MAX_PLATFORM_LOGO_LENGTH) {
      onNotify?.(
        'error',
        'Data Tanda Tangan Terlalu Panjang',
        'Gunakan file gambar tanda tangan berukuran lebih kecil.'
      );
      return;
    }
    setIsSaving(true);
    try {
      await onSaveMasterSettings({
        platformTitle: platformTitle.trim() || 'E-Voting OSIS Multi-Sekolah',
        platformLogoUrl: trimmedLogo,
        masterSignatureUrl: trimmedSignature,
        theme: resolveTheme(themeDraft),
        defaultAcademicYear: defaultAcademicYear.trim() || '2026/2027',
        allowSelfRegistration,
        updatedBy: masterEmail || MASTER_ADMIN_EMAIL,
        updatedAt: new Date().toISOString(),
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSubmit}
        className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5"
      >
        <div className="pb-4 border-b border-slate-100 flex items-center gap-2.5">
          <Globe className="w-5 h-5 text-[var(--app-secondary)]" aria-hidden="true" />
          <div>
            <h2 className="text-base font-extrabold text-slate-900">
              Pengaturan Platform Master Admin
            </h2>
            <p className="text-xs text-slate-500">
              Mengatur logo aplikasi utama, kebijakan pendaftaran sekolah baru, dan standar tahun
              ajaran lintas sekolah.
            </p>
          </div>
        </div>

        {/* App Logo Section (Scoped strictly to Login & Master Admin pages) */}
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
          <div>
            <label className="block text-xs font-bold text-slate-800">
              Logo Aplikasi Utama (Halaman Login &amp; Master Admin)
            </label>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Logo ini hanya tampil di Halaman Login awal dan Dashboard Master Admin. Setiap sekolah
              tetap menampilkan logo sekolah masing-masing pada halaman pemilihannya.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <div
              data-testid="master-logo-preview"
              className="w-16 h-16 rounded-xl bg-white border border-slate-200 p-1.5 flex items-center justify-center shrink-0 overflow-hidden"
            >
              {platformLogoUrl && !logoError ? (
                <img
                  src={platformLogoUrl}
                  alt="Pratinjau Logo Aplikasi"
                  referrerPolicy="no-referrer"
                  onError={() => setLogoError(true)}
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="w-full h-full rounded-lg bg-[var(--app-primary)] flex items-center justify-center">
                  <ShieldCheck
                    className="w-7 h-7"
                    style={{ color: 'var(--app-accent)' }}
                    aria-hidden="true"
                  />
                </div>
              )}
            </div>

            <div className="flex-1 space-y-2.5 min-w-0">
              <input
                ref={logoInputRef}
                id="master-logo-file"
                data-testid="master-logo-file-input"
                type="file"
                accept="image/*"
                onChange={(e) => void handleLogoFileChange(e)}
                className="hidden"
              />

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="master-upload-logo-btn"
                  disabled={isUploadingLogo}
                  onClick={() => logoInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] disabled:opacity-70 text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  {isUploadingLogo ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      <span>Memproses Logo...</span>
                    </>
                  ) : (
                    <>
                      <ImagePlus className="w-4 h-4" aria-hidden="true" />
                      <span>Unggah Logo Aplikasi</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="master-reset-logo-btn"
                  onClick={() => {
                    setPlatformLogoUrl('');
                    setLogoError(false);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Gunakan Ikon Default</span>
                </button>
              </div>

              <div>
                <label
                  htmlFor="master-platform-logo-url"
                  className="block text-[11px] font-medium text-slate-500 mb-1"
                >
                  Atau masukkan URL / Data URI Logo Aplikasi:
                </label>
                <input
                  id="master-platform-logo-url"
                  data-testid="master-logo-url-input"
                  type="text"
                  value={platformLogoUrl}
                  onChange={(e) => {
                    setPlatformLogoUrl(e.target.value);
                    setLogoError(false);
                  }}
                  placeholder="https://... atau data:image/..."
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="master-platform-title"
              className="block text-xs font-bold text-slate-700 mb-1.5"
            >
              Nama Sistem / Platform
            </label>
            <input
              id="master-platform-title"
              type="text"
              value={platformTitle}
              onChange={(e) => setPlatformTitle(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="master-academic-year"
              className="block text-xs font-bold text-slate-700 mb-1.5"
            >
              Tahun Ajaran Default Sekolah Baru
            </label>
            <input
              id="master-academic-year"
              type="text"
              value={defaultAcademicYear}
              onChange={(e) => setDefaultAcademicYear(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl border border-slate-300 font-mono text-sm"
            />
          </div>
        </div>

        {/* Master Admin Signature Upload Section (Printed on Pro Payment PDF Receipts) */}
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
          <div className="flex items-center gap-2">
            <PenTool className="w-4 h-4 text-[var(--app-secondary)]" aria-hidden="true" />
            <div>
              <label className="block text-xs font-bold text-slate-800">
                Tanda Tangan Master Admin (Struk Pembayaran Mode Pro PDF)
              </label>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Tanda tangan ini otomatis dicetak bersama Logo Aplikasi pada bukti struk pembayaran
                PDF saat sekolah melakukan verifikasi Mode Pro.
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <div
              data-testid="master-signature-preview"
              className="w-32 h-16 rounded-xl bg-white border border-slate-200 p-2 flex items-center justify-center shrink-0 overflow-hidden"
            >
              {masterSignatureUrl && !signatureError ? (
                <img
                  src={masterSignatureUrl}
                  alt="Pratinjau Tanda Tangan Master Admin"
                  referrerPolicy="no-referrer"
                  onError={() => setSignatureError(true)}
                  className="max-w-full max-h-full object-contain"
                />
              ) : (
                <span className="text-[11px] font-medium text-slate-400 text-center">
                  Belum ada TTD
                </span>
              )}
            </div>

            <div className="flex-1 space-y-2.5 min-w-0">
              <input
                ref={signatureInputRef}
                id="master-signature-file"
                data-testid="master-signature-file-input"
                type="file"
                accept="image/*"
                onChange={(e) => void handleSignatureFileChange(e)}
                className="hidden"
              />

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="master-upload-signature-btn"
                  disabled={isUploadingSignature}
                  onClick={() => signatureInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] disabled:opacity-70 text-white text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
                >
                  {isUploadingSignature ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      <span>Memproses TTD...</span>
                    </>
                  ) : (
                    <>
                      <PenTool className="w-4 h-4" aria-hidden="true" />
                      <span>Unggah Tanda Tangan</span>
                    </>
                  )}
                </button>

                {masterSignatureUrl && (
                  <button
                    type="button"
                    data-testid="master-clear-signature-btn"
                    onClick={() => {
                      setMasterSignatureUrl('');
                      setSignatureError(false);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Hapus TTD</span>
                  </button>
                )}
              </div>

              <div>
                <label
                  htmlFor="master-signature-url"
                  className="block text-[11px] font-medium text-slate-500 mb-1"
                >
                  Atau masukkan URL / Data URI Tanda Tangan:
                </label>
                <input
                  id="master-signature-url"
                  data-testid="master-signature-url-input"
                  type="text"
                  value={masterSignatureUrl}
                  onChange={(e) => {
                    setMasterSignatureUrl(e.target.value);
                    setSignatureError(false);
                  }}
                  placeholder="https://... atau data:image/png;base64,..."
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Platform Theme, Font & Background Animation */}
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Palette className="w-4 h-4 text-[var(--app-secondary)]" aria-hidden="true" />
              <div>
                <p className="text-xs font-bold text-slate-900">
                  Tema, Font &amp; Animasi Latar Platform
                </p>
                <p className="text-[11px] text-slate-500">
                  Berlaku pada Halaman Login awal dan Dashboard Master Admin.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setThemeDraft({ ...DEFAULT_THEME })}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
            >
              Reset Default
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            {THEME_PRESETS.map((preset) => {
              const isSelected =
                themeDraft.presetId === preset.id &&
                themeDraft.primaryColor.toLowerCase() === preset.primaryColor.toLowerCase();
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset.id)}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    isSelected
                      ? 'border-slate-900 bg-white ring-2 ring-slate-900/15'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="w-3.5 h-3.5 rounded-full border border-black/10"
                        style={{ backgroundColor: preset.primaryColor }}
                      />
                      <span
                        className="w-3.5 h-3.5 rounded-full border border-black/10"
                        style={{ backgroundColor: preset.secondaryColor }}
                      />
                      <span
                        className="w-3.5 h-3.5 rounded-full border border-black/10"
                        style={{ backgroundColor: preset.accentColor }}
                      />
                    </div>
                    {isSelected && <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />}
                  </div>
                  <p className="text-xs font-bold text-slate-900">{preset.name}</p>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <p className="text-[11px] font-bold text-slate-700 flex items-center gap-1.5">
                <Type className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                <span>Jenis Huruf (Font) Platform</span>
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {APP_FONTS.map((font) => {
                  const active = (themeDraft.fontFamily || 'plus-jakarta') === font.id;
                  return (
                    <button
                      key={font.id}
                      type="button"
                      data-testid={`master-font-${font.id}`}
                      onClick={() => setThemeDraft((prev) => ({ ...prev, fontFamily: font.id }))}
                      className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                        active
                          ? 'border-slate-900 bg-white ring-2 ring-slate-900/15'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <p className="text-xs font-bold text-slate-900" style={{ fontFamily: font.cssFamily }}>
                        {font.label}
                      </p>
                      <p className="text-[10px] text-slate-500 mt-0.5 line-clamp-1">{font.description}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-3">
              <div className="space-y-2">
                <p className="text-[11px] font-bold text-slate-700 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                  <span>Animasi Latar Belakang</span>
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {BACKGROUND_ANIMATIONS.map((anim) => {
                    const active = (themeDraft.backgroundAnimation || 'none') === anim.id;
                    return (
                      <button
                        key={anim.id}
                        type="button"
                        data-testid={`master-anim-${anim.id}`}
                        onClick={() =>
                          setThemeDraft((prev) => ({ ...prev, backgroundAnimation: anim.id }))
                        }
                        className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                          active
                            ? 'border-slate-900 bg-white ring-2 ring-slate-900/15'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                        }`}
                      >
                        <p className="text-xs font-bold text-slate-900">{anim.label}</p>
                        <p className="text-[10px] text-slate-500 mt-0.5 line-clamp-1">
                          {anim.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-[11px] font-bold text-slate-700">Nuansa Latar Halaman</p>
                <div className="grid grid-cols-3 gap-2">
                  {THEME_SURFACES.map((s) => {
                    const active = themeDraft.surfaceMode === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() =>
                          setThemeDraft((prev) => ({
                            ...prev,
                            surfaceMode: s.id as ThemeSurface,
                          }))
                        }
                        className={`p-2 rounded-xl border text-left transition-all cursor-pointer ${
                          active
                            ? 'border-slate-900 ring-2 ring-slate-900/15'
                            : 'border-slate-200 hover:border-slate-300'
                        }`}
                        style={{ backgroundColor: s.bgHex }}
                      >
                        <p className="text-[11px] font-bold text-slate-900">{s.label}</p>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-bold text-slate-900">
              Izinkan Pendaftaran Mandiri Sekolah Baru
            </p>
            <p className="text-xs text-slate-600 mt-0.5">
              Sekolah baru tetap membutuhkan persetujuan Master Admin sebelum akun diaktifkan.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={allowSelfRegistration}
            onClick={() => setAllowSelfRegistration((prev) => !prev)}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
              allowSelfRegistration
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                : 'bg-slate-200 hover:bg-slate-300 text-slate-800'
            }`}
          >
            {allowSelfRegistration ? 'Pendaftaran Dibuka' : 'Pendaftaran Ditutup'}
          </button>
        </div>

        <div className="pt-2 flex justify-end">
          <button
            type="submit"
            data-testid="master-save-settings-btn"
            disabled={isSaving}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] disabled:opacity-75 text-white text-sm font-bold transition-colors cursor-pointer"
          >
            {isSaving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Menyimpan...</span>
              </>
            ) : (
              <>
                <Save className="w-4 h-4" aria-hidden="true" />
                <span>Simpan Pengaturan Master</span>
              </>
            )}
          </button>
        </div>
      </form>

      {/* Active Google Account & Workspace Context */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
          <div className="flex items-center gap-2.5">
            <Shield className="w-5 h-5 text-emerald-600" aria-hidden="true" />
            <h3 className="text-base font-extrabold text-slate-900">Akun Google Master Admin</h3>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Akses Master Admin diproteksi menggunakan Google Sign-In serta dipisahkan dari daftar{' '}
            <strong>Akun Panitia</strong> milik masing-masing sekolah.
          </p>
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
            <span className="text-xs font-mono font-bold text-emerald-950 truncate">
              {masterEmail || MASTER_ADMIN_EMAIL}
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
          <h3 className="text-base font-extrabold text-slate-900">
            Pilih Ruang Sekolah untuk Sinkronisasi &amp; Audit
          </h3>
          <p className="text-xs text-slate-600">
            Tab Firebase &amp; Sheets, Google Apps Script, dan Log Aktivitas menampilkan data ruang
            sekolah yang dipilih di bawah ini:
          </p>
          <select
            aria-label="Pilih ruang sekolah aktif"
            value={activeSchoolId}
            onChange={(e) => onSwitchSchool(e.target.value)}
            className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-sm font-semibold bg-white"
          >
            {verifiedSchools.map((s) => (
              <option key={s.id} value={s.id}>
                {s.schoolName} ({s.npsn})
              </option>
            ))}
          </select>
        </div>
      </section>
    </div>
  );
}
