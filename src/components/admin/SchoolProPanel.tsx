import { useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Crown,
  Download,
  FileCheck2,
  ImagePlus,
  Loader2,
  Lock,
  QrCode,
  Receipt,
  Send,
  Sparkles,
  Upload,
  XCircle,
} from 'lucide-react';
import type {
  MasterPlatformSettings,
  ProPackage,
  ProPaymentMethod,
  ProUpgradeRequest,
  SchoolAccount,
} from '../../types/evoting';
import { downloadProReceiptPdf } from '../../utils/proReceiptPdf';
import {
  formatCurrencyIdr,
  formatRemainingDuration,
  getSchoolEntitlements,
  shouldPromptProDemo,
} from '../../utils/subscriptionLogic';

interface SchoolProPanelProps {
  school: SchoolAccount | null;
  masterSettings: MasterPlatformSettings;
  packages: ProPackage[];
  paymentMethods: ProPaymentMethod[];
  requests: ProUpgradeRequest[];
  requesterName: string;
  requesterUsername: string;
  onClaimDemo: () => Promise<void>;
  onSubmitProRequest: (payload: {
    packageId: string;
    paymentMethodId: string;
    senderName: string;
    paymentProofUrl: string;
    notes?: string;
  }) => Promise<boolean>;
  onMarkNotificationsRead: () => Promise<void> | void;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

const MAX_PROOF_DATA_LENGTH = 280000;

function compressProofImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file gambar bukti pembayaran.'));
    reader.onload = () => {
      const raw = reader.result;
      if (typeof raw !== 'string') {
        reject(new Error('Format gambar tidak dikenali.'));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('File bukan gambar yang valid.'));
      img.onload = () => {
        const maxDim = 960;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, width);
        canvas.height = Math.max(1, height);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas browser tidak tersedia untuk memproses gambar.'));
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const qualities = [0.82, 0.68, 0.55, 0.42];
        for (const q of qualities) {
          const candidate = canvas.toDataURL('image/jpeg', q);
          if (candidate.length <= MAX_PROOF_DATA_LENGTH) {
            resolve(candidate);
            return;
          }
        }
        reject(new Error('Ukuran gambar terlalu besar setelah dikompresi. Pilih gambar lain.'));
      };
      img.src = raw;
    };
    reader.readAsDataURL(file);
  });
}

function formatDateId(iso?: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SchoolProPanel({
  school,
  masterSettings,
  packages,
  paymentMethods,
  requests,
  requesterName,
  requesterUsername,
  onClaimDemo,
  onSubmitProRequest,
  onMarkNotificationsRead,
  onNotify,
}: SchoolProPanelProps) {
  const activePackages = packages
    .filter((p) => p.isActive)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder || a.priceIdr - b.priceIdr);
  const activeMethods = paymentMethods.filter((m) => m.isActive);

  const [selectedPackageId, setSelectedPackageId] = useState<string>(
    () => activePackages[0]?.id || ''
  );
  const [selectedMethodId, setSelectedMethodId] = useState<string>(
    () => activeMethods[0]?.id || ''
  );
  const [senderName, setSenderName] = useState(requesterName || '');
  const [notes, setNotes] = useState('');
  const [paymentProofUrl, setPaymentProofUrl] = useState('');
  const [proofFileName, setProofFileName] = useState('');
  const [isProcessingProof, setIsProcessingProof] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isClaimingDemo, setIsClaimingDemo] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [downloadingReceiptId, setDownloadingReceiptId] = useState<string | null>(null);

  const proofInputRef = useRef<HTMLInputElement | null>(null);

  const entitlements = getSchoolEntitlements(school);
  const schoolRequests = requests
    .filter((r) => !school || r.schoolId === school.id)
    .slice()
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const unreadReviewed = schoolRequests.filter((r) => r.status !== 'pending' && !r.notifiedSchool);
  const canClaimDemoNow = Boolean(
    school &&
      school.status === 'verified' &&
      !entitlements.isPro &&
      !school.proDemoClaimed &&
      (shouldPromptProDemo(school) || !school.proDemoClaimed)
  );

  const effectiveSelectedPackage =
    activePackages.find((p) => p.id === selectedPackageId) || activePackages[0];
  const effectiveSelectedMethod =
    activeMethods.find((m) => m.id === selectedMethodId) || activeMethods[0];

  const handleCopyAccount = async (method: ProPaymentMethod) => {
    try {
      await navigator.clipboard.writeText(method.accountNumber);
      setCopiedId(method.id);
      onNotify('success', 'Nomor Disalin', `${method.providerName}: ${method.accountNumber}`);
      window.setTimeout(() => setCopiedId((prev) => (prev === method.id ? null : prev)), 2000);
    } catch {
      onNotify('info', 'Salin Manual', `Nomor rekening/tujuan: ${method.accountNumber}`);
    }
  };

  const handleProofFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      onNotify('error', 'Format Tidak Didukung', 'Unggah file gambar JPG, PNG, atau WebP.');
      e.target.value = '';
      return;
    }
    setIsProcessingProof(true);
    try {
      const compressed = await compressProofImageToDataUrl(file);
      setPaymentProofUrl(compressed);
      setProofFileName(file.name);
      onNotify('info', 'Bukti Pembayaran Siap', `Gambar "${file.name}" berhasil dimuat.`);
    } catch (err) {
      onNotify(
        'error',
        'Gagal Memproses Bukti',
        err instanceof Error ? err.message : 'Ukuran gambar terlalu besar.'
      );
    } finally {
      setIsProcessingProof(false);
      e.target.value = '';
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!effectiveSelectedPackage) {
      onNotify('error', 'Paket Belum Dipilih', 'Pilih salah satu paket Mode Pro terlebih dahulu.');
      return;
    }
    if (!effectiveSelectedMethod) {
      onNotify('error', 'Metode Belum Dipilih', 'Pilih metode pembayaran terlebih dahulu.');
      return;
    }
    if (!senderName.trim()) {
      onNotify('error', 'Nama Pengirim Kosong', 'Isi nama pengirim rekening / e-wallet.');
      return;
    }
    if (!paymentProofUrl.trim()) {
      onNotify('error', 'Bukti Pembayaran Kosong', 'Unggah tangkapan layar / foto bukti transfer.');
      return;
    }

    setIsSubmitting(true);
    try {
      const ok = await onSubmitProRequest({
        packageId: effectiveSelectedPackage.id,
        paymentMethodId: effectiveSelectedMethod.id,
        senderName: senderName.trim(),
        paymentProofUrl: paymentProofUrl.trim(),
        notes: notes.trim() || undefined,
      });
      if (ok) {
        setPaymentProofUrl('');
        setProofFileName('');
        setNotes('');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownloadReceipt = async (req: ProUpgradeRequest) => {
    setDownloadingReceiptId(req.id);
    try {
      await downloadProReceiptPdf({
        request: req,
        school,
        masterSettings,
      });
      onNotify('success', 'Struk Pembayaran Diunduh', `File PDF struk ${req.receiptCode || ''} berhasil dibuat.`);
    } catch (err) {
      onNotify(
        'error',
        'Gagal Membuat PDF Struk',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat membuat PDF.'
      );
    } finally {
      setDownloadingReceiptId(null);
    }
  };

  return (
    <div className="space-y-6" data-testid="school-pro-panel">
      {/* Plan Status Header Card */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="flex items-start gap-4">
          <div
            className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${
              entitlements.isPro
                ? 'bg-amber-100 text-amber-700'
                : 'bg-slate-100 text-slate-700'
            }`}
          >
            <Crown className="w-6 h-6" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
              <span
                className={
                  entitlements.isPro ? 'text-emerald-700' : 'text-slate-700'
                }
              >
                {entitlements.isDemo
                  ? 'Mode Pro · Demo Gratis 2 Hari'
                  : entitlements.isPro
                    ? 'Mode Pro Aktif'
                    : 'Mode Reguler (Gratis)'}
              </span>
              {entitlements.isPro && entitlements.expiresAtMs !== null && (
                <>
                  <span className="text-slate-300">·</span>
                  <span className="text-amber-700 tabular-nums">
                    Sisa waktu: {formatRemainingDuration(entitlements.remainingMs)}
                  </span>
                </>
              )}
            </div>
            <h2 className="text-lg font-extrabold text-slate-900">
              {school?.schoolName || 'Sekolah Aktif'}
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">
              {entitlements.isPro
                ? `Paket aktif: ${school?.activePackageName || 'Mode Pro'}. Seluruh fitur DPT tanpa batas, DPTb, Kartu Pemilih PDF, Live Monitor, QR Login, serta Tema & Logo Sekolah terbuka.`
                : 'Saat ini akun menggunakan Mode Reguler (maksimal 36 siswa DPT, 2 Pasangan Calon, tanpa DPTb/PDF/Live Monitor/Kartu Pemilih/Scan QR/Kustomisasi Identitas & Tema).'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {canClaimDemoNow && (
            <button
              type="button"
              data-testid="school-pro-claim-demo-btn"
              disabled={isClaimingDemo}
              onClick={async () => {
                setIsClaimingDemo(true);
                try {
                  await onClaimDemo();
                } finally {
                  setIsClaimingDemo(false);
                }
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-60 text-slate-950 text-xs font-extrabold cursor-pointer whitespace-nowrap"
            >
              {isClaimingDemo ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="w-4 h-4" aria-hidden="true" />
              )}
              <span>Aktifkan Demo Gratis 2 Hari</span>
            </button>
          )}
          {unreadReviewed.length > 0 && (
            <button
              type="button"
              onClick={() => void onMarkNotificationsRead()}
              className="px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
            >
              Tandai Pesan Verifikasi Dibaca
            </button>
          )}
        </div>
      </section>

      {/* Feature Comparison Summary */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-extrabold text-slate-900">Batas Mode Reguler (Gratis)</h3>
            <Lock className="w-4 h-4 text-slate-400" aria-hidden="true" />
          </div>
          <ul className="text-xs text-slate-600 space-y-1.5 list-disc list-inside">
            <li>Maksimal 36 siswa pada Manajemen DPT (setara 1 kelas)</li>
            <li>Maksimal 2 Pasangan Calon pada Manajemen Kandidat</li>
            <li>Tanpa akses Manajemen DPTb, Cetak Kartu Pemilih, &amp; Laporan PDF</li>
            <li>Tanpa Live Monitor &amp; login pemilih menggunakan Scan QR</li>
            <li>Nama, Logo, Tema, Font &amp; Animasi menggunakan setelan standar aplikasi</li>
          </ul>
        </div>

        <div className="bg-white border border-amber-300 rounded-2xl p-5 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-extrabold text-slate-900">Fasilitas Mode Pro</h3>
            <Crown className="w-4 h-4 text-amber-600" aria-hidden="true" />
          </div>
          <ul className="text-xs text-slate-700 space-y-1.5 list-disc list-inside">
            <li>DPT Siswa &amp; Kandidat Paslon tanpa batas kuota</li>
            <li>Akses penuh DPTb (Guru/Tendik) &amp; Unduh Laporan PDF</li>
            <li>Live Monitor Real-Time, Lihat &amp; Cetak Kartu Pemilih QR</li>
            <li>Login Pemilih via Scan QR Kamera &amp; Kustomisasi Nama/Logo Sekolah</li>
            <li>Kustomisasi Tema Warna, Font, &amp; Animasi Latar Belakang</li>
          </ul>
        </div>
      </section>

      {/* Step 1 & 2: Packages + Payment Methods + Proof Upload */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 space-y-6">
          {/* 1. Pilihan Paket */}
          <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <div className="pb-3 border-b border-slate-100">
              <h3 className="text-base font-extrabold text-slate-900">1. Pilihan Paket Mode Pro</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Pilih durasi langganan Mode Pro sesuai kebutuhan agenda pemilihan sekolah Anda.
              </p>
            </div>

            {activePackages.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">
                Belum ada paket Mode Pro yang diaktifkan oleh Master Admin.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                {activePackages.map((pkg) => {
                  const selected = effectiveSelectedPackage?.id === pkg.id;
                  return (
                    <button
                      key={pkg.id}
                      type="button"
                      data-testid={`select-package-${pkg.id}`}
                      onClick={() => setSelectedPackageId(pkg.id)}
                      className={`p-4 rounded-xl border text-left transition-all cursor-pointer flex flex-col justify-between gap-3 ${
                        selected
                          ? 'border-[var(--app-primary)] bg-slate-50 ring-2 ring-[var(--app-primary)]/15'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-extrabold text-slate-900">{pkg.name}</span>
                          {selected && (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                          )}
                        </div>
                        <p className="text-lg font-black text-[var(--app-primary)] tabular-nums">
                          {formatCurrencyIdr(pkg.priceIdr)}
                        </p>
                        <p className="text-[11px] font-bold text-slate-600 tabular-nums">
                          Masa aktif {pkg.durationDays} hari
                          {pkg.badgeText ? ` · ${pkg.badgeText}` : ''}
                        </p>
                      </div>
                      <p className="text-[11px] text-slate-500 leading-relaxed">{pkg.description}</p>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* 2. Cara Pembayaran */}
          <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <div className="pb-3 border-b border-slate-100 flex items-center gap-2.5">
              <CreditCard className="w-5 h-5 text-[var(--app-secondary)] shrink-0" aria-hidden="true" />
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  2. Cara Pembayaran (Rekening / QRIS / E-Wallet)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Pilih salah satu metode pembayaran berikut, transfer tepat sesuai nominal paket,
                  lalu unggah bukti pembayaran.
                </p>
              </div>
            </div>

            {activeMethods.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">
                Belum ada rekening / QRIS / E-Wallet yang dikonfigurasi Master Admin.
              </p>
            ) : (
              <div className="space-y-3">
                {activeMethods.map((method) => {
                  const selected = effectiveSelectedMethod?.id === method.id;
                  return (
                    <div
                      key={method.id}
                      onClick={() => setSelectedMethodId(method.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedMethodId(method.id);
                        }
                      }}
                      data-testid={`select-payment-${method.id}`}
                      className={`p-4 rounded-xl border transition-all cursor-pointer space-y-3 ${
                        selected
                          ? 'border-[var(--app-primary)] bg-slate-50 ring-2 ring-[var(--app-primary)]/15'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2 text-xs font-bold text-slate-500">
                            <span>{method.type}</span>
                            <span>·</span>
                            <span className="text-slate-900 text-sm font-extrabold">
                              {method.providerName}
                            </span>
                          </div>
                          <p className="text-sm font-mono font-bold text-slate-900 mt-1 tabular-nums">
                            {method.accountNumber}
                          </p>
                          <p className="text-xs text-slate-600">a.n. {method.accountHolder}</p>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCopyAccount(method);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap self-start sm:self-center"
                        >
                          {copiedId === method.id ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                              <span>Disalin</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Salin Nomor</span>
                            </>
                          )}
                        </button>
                      </div>

                      {method.qrisImageUrl && (
                        <div className="flex items-center gap-3 p-3 rounded-lg bg-white border border-slate-200">
                          <img
                            src={method.qrisImageUrl}
                            alt={`QRIS ${method.providerName}`}
                            className="w-24 h-24 object-contain rounded border border-slate-100 shrink-0"
                          />
                          <div className="text-xs text-slate-600 space-y-1">
                            <p className="font-bold text-slate-800 flex items-center gap-1.5">
                              <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Scan Kode QRIS</span>
                            </p>
                            <p>{method.instructions || 'Scan kode QR menggunakan aplikasi perbankan atau e-wallet Anda.'}</p>
                          </div>
                        </div>
                      )}

                      {!method.qrisImageUrl && method.instructions && (
                        <p className="text-xs text-slate-500 leading-relaxed">{method.instructions}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* 3. Pengiriman Bukti Pembayaran */}
        <div className="xl:col-span-5">
          <form
            onSubmit={handleSubmit}
            className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4 sticky top-20"
            data-testid="pro-payment-submit-form"
          >
            <div className="pb-3 border-b border-slate-100 flex items-center gap-2.5">
              <Upload className="w-5 h-5 text-[var(--app-secondary)] shrink-0" aria-hidden="true" />
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  3. Pengiriman Bukti Pembayaran
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Kirim bukti transfer untuk diverifikasi oleh Master Admin.
                </p>
              </div>
            </div>

            {effectiveSelectedPackage && (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Paket Dipilih</span>
                  <span className="font-bold text-slate-900">{effectiveSelectedPackage.name}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Total Transfer</span>
                  <span className="font-extrabold text-[var(--app-primary)] tabular-nums">
                    {formatCurrencyIdr(effectiveSelectedPackage.priceIdr)}
                  </span>
                </div>
                {effectiveSelectedMethod && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Tujuan</span>
                    <span className="font-semibold text-slate-800 truncate">
                      {effectiveSelectedMethod.providerName}
                    </span>
                  </div>
                )}
              </div>
            )}

            <div>
              <label
                htmlFor="pro-sender-name"
                className="block text-xs font-bold text-slate-700 mb-1.5"
              >
                Nama Pengirim / Pemilik Rekening
              </label>
              <input
                id="pro-sender-name"
                data-testid="pro-sender-name-input"
                type="text"
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
                placeholder={`Contoh: ${requesterName || requesterUsername}`}
                className="w-full h-10 px-3.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="pro-payment-notes"
                className="block text-xs font-bold text-slate-700 mb-1.5"
              >
                Catatan Tambahan (Opsional)
              </label>
              <textarea
                id="pro-payment-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Contoh: Transfer via BRImo pukul 10:15 WIB"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm resize-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Foto / Screenshot Bukti Transfer
              </label>
              <input
                ref={proofInputRef}
                data-testid="pro-proof-file-input"
                type="file"
                accept="image/*"
                onChange={(e) => void handleProofFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                data-testid="pro-upload-proof-btn"
                disabled={isProcessingProof}
                onClick={() => proofInputRef.current?.click()}
                className="w-full py-3 px-4 rounded-xl border border-dashed border-slate-300 hover:border-[var(--app-primary)] bg-slate-50 hover:bg-slate-100/70 text-xs font-bold text-slate-700 flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                {isProcessingProof ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>Memproses Gambar...</span>
                  </>
                ) : (
                  <>
                    <ImagePlus className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {proofFileName ? `Ganti Bukti (${proofFileName})` : 'Pilih Gambar Bukti Pembayaran'}
                    </span>
                  </>
                )}
              </button>

              {paymentProofUrl && (
                <div className="mt-3 p-2.5 rounded-xl border border-slate-200 bg-slate-50">
                  <img
                    src={paymentProofUrl}
                    alt="Pratinjau bukti transfer"
                    className="max-h-44 mx-auto object-contain rounded-lg"
                  />
                </div>
              )}
            </div>

            <button
              type="submit"
              data-testid="pro-submit-request-btn"
              disabled={isSubmitting || !effectiveSelectedPackage || !effectiveSelectedMethod}
              className="w-full h-11 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Mengirim Bukti...</span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>Kirim Bukti Pembayaran</span>
                </>
              )}
            </button>
          </form>
        </div>
      </div>

      {/* Verification Inbox & PDF Receipt */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
        <div className="pb-3 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Receipt className="w-5 h-5 text-[var(--app-secondary)] shrink-0" aria-hidden="true" />
            <div>
              <h3 className="text-base font-extrabold text-slate-900">
                Pesan Verifikasi Admin &amp; Struk Pembayaran PDF
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Riwayat pengajuan Mode Pro serta pesan konfirmasi resmi beserta struk PDF yang dapat
                diunduh setelah diverifikasi Master Admin.
              </p>
            </div>
          </div>
        </div>

        {schoolRequests.length === 0 ? (
          <p className="text-xs text-slate-500 py-4">
            Belum ada riwayat permohonan verifikasi Mode Pro dari sekolah Anda.
          </p>
        ) : (
          <div className="space-y-3">
            {schoolRequests.map((req) => (
              <div
                key={req.id}
                data-testid={`school-pro-request-${req.id}`}
                className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col md:flex-row md:items-center justify-between gap-4"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                    {req.status === 'approved' ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700">
                        <FileCheck2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Verifikasi Disetujui · Mode Pro Aktif
                      </span>
                    ) : req.status === 'rejected' ? (
                      <span className="inline-flex items-center gap-1 text-rose-700">
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        Permohonan Ditolak
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-amber-700">
                        <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                        Menunggu Verifikasi Master Admin
                      </span>
                    )}
                    <span className="text-slate-300">·</span>
                    <span className="text-slate-500 tabular-nums">{formatDateId(req.createdAt)}</span>
                  </div>

                  <p className="text-sm font-extrabold text-slate-900">
                    {req.packageName} — {formatCurrencyIdr(req.amountIdr)}
                  </p>
                  <p className="text-xs text-slate-600">
                    Pengirim: <strong>{req.senderName}</strong> · Via {req.paymentMethodLabel}
                    {req.receiptCode ? ` · Kode Struk: ${req.receiptCode}` : ''}
                  </p>

                  {req.status === 'approved' && (
                    <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 mt-1">
                      Pesan Resmi Master Admin: Pembayaran paket <strong>{req.packageName}</strong>{' '}
                      telah terverifikasi. Mode Pro aktif hingga{' '}
                      <strong className="tabular-nums">{formatDateId(req.proExpiresAt)}</strong>.
                      Silakan unduh struk pembayaran resmi PDF di samping.
                    </p>
                  )}

                  {req.status === 'rejected' && req.rejectionReason && (
                    <p className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 mt-1">
                      Alasan Penolakan: {req.rejectionReason}
                    </p>
                  )}
                </div>

                {req.status === 'approved' && (
                  <button
                    type="button"
                    data-testid={`download-pro-receipt-${req.id}`}
                    disabled={downloadingReceiptId === req.id}
                    onClick={() => void handleDownloadReceipt(req)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {downloadingReceiptId === req.id ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        <span>Membuat PDF...</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-4 h-4" aria-hidden="true" />
                        <span>Unduh Struk Pembayaran (PDF)</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
