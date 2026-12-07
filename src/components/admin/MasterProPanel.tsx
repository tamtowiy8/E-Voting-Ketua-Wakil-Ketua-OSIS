import { useRef, useState } from 'react';
import {
  Building2,
  Check,
  CheckCircle2,
  CreditCard,
  Crown,
  Eye,
  ImagePlus,
  Loader2,
  Package,
  Plus,
  Save,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  PaymentMethodType,
  ProPackage,
  ProPaymentMethod,
  ProUpgradeRequest,
  SchoolAccount,
  SchoolPlanTier,
} from '../../types/evoting';
import {
  formatCurrencyIdr,
  formatRemainingDuration,
  getSchoolEntitlements,
} from '../../utils/subscriptionLogic';

interface MasterProPanelProps {
  packages: ProPackage[];
  paymentMethods: ProPaymentMethod[];
  requests: ProUpgradeRequest[];
  schools: SchoolAccount[];
  onSaveProConfig: (params: {
    proPackages?: ProPackage[];
    proPaymentMethods?: ProPaymentMethod[];
  }) => Promise<void>;
  onReviewRequest: (params: {
    requestId: string;
    decision: 'approved' | 'rejected';
    rejectionReason?: string;
  }) => Promise<void>;
  onSetSchoolPlan: (params: {
    schoolId: string;
    planTier: SchoolPlanTier;
    durationDays?: number;
  }) => Promise<void>;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

type MasterProSubTab = 'REQUESTS' | 'SCHOOLS' | 'PACKAGES' | 'PAYMENT_METHODS';

function compressQrisToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca gambar QRIS.'));
    reader.onload = () => {
      const raw = reader.result;
      if (typeof raw !== 'string') {
        reject(new Error('Format gambar tidak dikenali.'));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('File bukan gambar valid.'));
      img.onload = () => {
        const maxSize = 480;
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
          reject(new Error('Canvas tidak tersedia.'));
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const jpg = canvas.toDataURL('image/jpeg', 0.85);
        if (jpg.length > 220000) {
          reject(new Error('Ukuran gambar QRIS terlalu besar.'));
          return;
        }
        resolve(jpg);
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

export function MasterProPanel({
  packages,
  paymentMethods,
  requests,
  schools,
  onSaveProConfig,
  onReviewRequest,
  onSetSchoolPlan,
  onNotify,
}: MasterProPanelProps) {
  const [activeSubTab, setActiveSubTab] = useState<MasterProSubTab>('REQUESTS');
  const [packageDrafts, setPackageDrafts] = useState<ProPackage[]>(() => packages);
  const [methodDrafts, setMethodDrafts] = useState<ProPaymentMethod[]>(() => paymentMethods);
  const [isSavingPackages, setIsSavingPackages] = useState(false);
  const [isSavingMethods, setIsSavingMethods] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<ProUpgradeRequest | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [proofPreviewUrl, setProofPreviewUrl] = useState<string | null>(null);
  const [proofPreviewTitle, setProofPreviewTitle] = useState('');
  const [planBusySchoolId, setPlanBusySchoolId] = useState<string | null>(null);
  const qrisUploadTargetIdRef = useRef<string | null>(null);
  const qrisFileInputRef = useRef<HTMLInputElement | null>(null);

  const pendingRequests = requests.filter((r) => r.status === 'pending');
  const sortedRequests = requests
    .slice()
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const verifiedSchools = schools.filter((s) => s.status === 'verified');
  const proSchools = verifiedSchools.filter((s) => getSchoolEntitlements(s).isPro);
  const regulerSchools = verifiedSchools.filter((s) => !getSchoolEntitlements(s).isPro);

  const handleAddPackage = () => {
    const nextSort = packageDrafts.length + 1;
    setPackageDrafts((prev) => [
      ...prev,
      {
        id: `pkg_${Date.now()}`,
        name: 'Paket Mode Pro Baru',
        priceIdr: 50000,
        durationDays: 30,
        description: 'Akses penuh seluruh fitur E-Voting OSIS sekolah.',
        badgeText: '',
        isActive: true,
        sortOrder: nextSort,
        updatedAt: new Date().toISOString(),
      },
    ]);
  };

  const handleSavePackages = async () => {
    if (isSavingPackages) return;
    setIsSavingPackages(true);
    try {
      await onSaveProConfig({ proPackages: packageDrafts });
    } finally {
      setIsSavingPackages(false);
    }
  };

  const handleAddMethod = () => {
    setMethodDrafts((prev) => [
      ...prev,
      {
        id: `pm_${Date.now()}`,
        type: 'BANK',
        providerName: 'Bank Baru',
        accountNumber: '0000-0000-0000',
        accountHolder: 'Master Admin E-Voting',
        instructions: 'Transfer sesuai nominal paket dan unggah bukti transaksi.',
        isActive: true,
        updatedAt: new Date().toISOString(),
      },
    ]);
  };

  const handleQrisFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = qrisUploadTargetIdRef.current;
    e.target.value = '';
    if (!file || !targetId) return;
    try {
      const qrisUrl = await compressQrisToDataUrl(file);
      setMethodDrafts((prev) =>
        prev.map((m) => (m.id === targetId ? { ...m, qrisImageUrl: qrisUrl } : m))
      );
      onNotify('info', 'Gambar QRIS Dimuat', 'Klik Simpan Metode Pembayaran untuk menerapkan.');
    } catch (err) {
      onNotify(
        'error',
        'Unggah QRIS Gagal',
        err instanceof Error ? err.message : 'Format gambar tidak didukung.'
      );
    }
  };

  const handleSaveMethods = async () => {
    if (isSavingMethods) return;
    setIsSavingMethods(true);
    try {
      await onSaveProConfig({ proPaymentMethods: methodDrafts });
    } finally {
      setIsSavingMethods(false);
    }
  };

  const subTabs: Array<{ id: MasterProSubTab; label: string; count?: number; icon: typeof Crown }> = [
    {
      id: 'REQUESTS',
      label: 'Permohonan Verifikasi',
      count: pendingRequests.length,
      icon: CheckCircle2,
    },
    { id: 'SCHOOLS', label: 'Daftar Sekolah Pro', count: proSchools.length, icon: Building2 },
    { id: 'PACKAGES', label: 'Pengaturan Jenis Paket', icon: Package },
    { id: 'PAYMENT_METHODS', label: 'Metode Rekening/QRIS/E-Wallet', icon: CreditCard },
  ];

  return (
    <div className="space-y-6" data-testid="master-pro-panel">
      <div className="bg-white border border-slate-200 rounded-2xl p-2 grid grid-cols-2 lg:grid-cols-4 gap-2">
        {subTabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`master-pro-subtab-${tab.id.toLowerCase()}`}
              onClick={() => setActiveSubTab(tab.id)}
              className={`inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-[var(--app-primary)] text-white shadow-xs'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{tab.label}</span>
              {typeof tab.count === 'number' && tab.count > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-black tabular-nums ${
                    active ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* SubTab 1: Permohonan Verifikasi Mode Pro */}
      {activeSubTab === 'REQUESTS' && (
        <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <div className="pb-3 border-b border-slate-100">
            <h2 className="text-base font-extrabold text-slate-900">
              Permohonan Verifikasi Mode Pro dari Sekolah
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Periksa pratinjau bukti transfer dan setujui untuk mengaktifkan Mode Pro sekolah serta
              mengirim struk pembayaran PDF otomatis.
            </p>
          </div>

          {sortedRequests.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              Belum ada permohonan verifikasi Mode Pro yang masuk.
            </p>
          ) : (
            <div className="space-y-4">
              {sortedRequests.map((req) => (
                <div
                  key={req.id}
                  data-testid={`master-pro-request-${req.id}`}
                  className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start gap-4 min-w-0">
                    <button
                      type="button"
                      onClick={() => {
                        setProofPreviewUrl(req.paymentProofUrl);
                        setProofPreviewTitle(`${req.schoolName} — ${req.packageName}`);
                      }}
                      className="w-24 h-24 rounded-xl border border-slate-300 bg-white overflow-hidden shrink-0 relative group cursor-pointer"
                      aria-label={`Lihat bukti pembayaran ${req.schoolName}`}
                    >
                      <img
                        src={req.paymentProofUrl}
                        alt={`Bukti ${req.schoolName}`}
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute inset-0 bg-slate-900/50 text-white text-[10px] font-bold flex items-center justify-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                        Perbesar
                      </span>
                    </button>

                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                        <span
                          className={
                            req.status === 'approved'
                              ? 'text-emerald-700'
                              : req.status === 'rejected'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                          }
                        >
                          {req.status === 'approved'
                            ? 'Disetujui'
                            : req.status === 'rejected'
                              ? 'Ditolak'
                              : 'Menunggu Verifikasi'}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-500 tabular-nums">{formatDateId(req.createdAt)}</span>
                      </div>

                      <h3 className="text-sm font-extrabold text-slate-900">
                        {req.schoolName} ({req.npsn})
                      </h3>
                      <p className="text-xs text-slate-700 font-semibold">
                        {req.packageName} ·{' '}
                        <span className="text-[var(--app-primary)] tabular-nums">
                          {formatCurrencyIdr(req.amountIdr)}
                        </span>{' '}
                        ({req.durationDays} hari)
                      </p>
                      <p className="text-xs text-slate-600">
                        Pengirim: <strong>{req.senderName}</strong> · Via {req.paymentMethodLabel}
                      </p>
                      {req.notes && (
                        <p className="text-xs text-slate-500 italic">Catatan: {req.notes}</p>
                      )}
                      {req.receiptCode && (
                        <p className="text-xs font-mono text-emerald-700">
                          Struk Resmi: {req.receiptCode}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      data-testid={`master-preview-proof-${req.id}`}
                      onClick={() => {
                        setProofPreviewUrl(req.paymentProofUrl);
                        setProofPreviewTitle(`${req.schoolName} — ${req.packageName}`);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
                    >
                      <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Pratinjau Bukti</span>
                    </button>

                    {req.status === 'pending' && (
                      <>
                        <button
                          type="button"
                          data-testid={`master-reject-pro-${req.id}`}
                          disabled={reviewingId === req.id}
                          onClick={() => {
                            setRejectTarget(req);
                            setRejectionReason('');
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-bold text-rose-700 cursor-pointer whitespace-nowrap"
                        >
                          <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Tolak</span>
                        </button>

                        <button
                          type="button"
                          data-testid={`master-approve-pro-${req.id}`}
                          disabled={reviewingId === req.id}
                          onClick={async () => {
                            setReviewingId(req.id);
                            try {
                              await onReviewRequest({ requestId: req.id, decision: 'approved' });
                            } finally {
                              setReviewingId(null);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                        >
                          {reviewingId === req.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>Verifikasi &amp; Aktifkan Pro</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* SubTab 2: Daftar Sekolah Mode Pro */}
      {activeSubTab === 'SCHOOLS' && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <div className="pb-3 border-b border-slate-100">
              <h2 className="text-base font-extrabold text-slate-900">
                Daftar Sekolah Pengguna Mode Pro ({proSchools.length})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Daftar sekolah terverifikasi yang sedang aktif menggunakan Mode Pro berbayar maupun
                Demo Gratis 2 Hari.
              </p>
            </div>

            {proSchools.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">
                Belum ada sekolah pada Mode Pro aktif.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {proSchools.map((s) => {
                  const ent = getSchoolEntitlements(s);
                  return (
                    <div
                      key={s.id}
                      className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 text-xs font-bold">
                          <span className="text-emerald-700">
                            {ent.isDemo ? 'PRO DEMO (2 HARI)' : 'MODE PRO'}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="font-mono text-slate-500">NPSN {s.npsn}</span>
                        </div>
                        <p className="text-sm font-extrabold text-slate-900 truncate">
                          {s.schoolName}
                        </p>
                        <p className="text-xs text-slate-600 tabular-nums">
                          {s.activePackageName || 'Mode Pro Aktif'}
                          {ent.expiresAtMs !== null
                            ? ` · Sisa ${formatRemainingDuration(ent.remainingMs)} (s.d. ${formatDateId(
                                s.proExpiresAt
                              )})`
                            : ' · Aktif Permanen'}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={planBusySchoolId === s.id}
                        onClick={async () => {
                          setPlanBusySchoolId(s.id);
                          try {
                            await onSetSchoolPlan({ schoolId: s.id, planTier: 'REGULER' });
                          } finally {
                            setPlanBusySchoolId(null);
                          }
                        }}
                        className="px-3.5 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-bold text-rose-700 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        Turunkan ke Reguler
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <div className="pb-3 border-b border-slate-100">
              <h3 className="text-sm font-extrabold text-slate-900">
                Sekolah Mode Reguler Terverifikasi ({regulerSchools.length})
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Anda juga dapat mengaktifkan Mode Pro secara manual untuk sekolah berikut (30 hari).
              </p>
            </div>
            {regulerSchools.length === 0 ? (
              <p className="text-xs text-slate-500">Semua sekolah terverifikasi sudah aktif Pro.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {regulerSchools.map((s) => (
                  <div
                    key={s.id}
                    className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900 truncate">{s.schoolName}</p>
                      <p className="text-xs text-slate-500">
                        NPSN {s.npsn} · Admin @{s.adminUsername}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={planBusySchoolId === s.id}
                      onClick={async () => {
                        setPlanBusySchoolId(s.id);
                        try {
                          await onSetSchoolPlan({
                            schoolId: s.id,
                            planTier: 'PRO',
                            durationDays: 30,
                          });
                        } finally {
                          setPlanBusySchoolId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] text-white text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Crown className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Aktifkan Mode Pro (30 Hari)</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* SubTab 3: Pengaturan Jenis Paket */}
      {activeSubTab === 'PACKAGES' && (
        <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
          <div className="pb-3 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold text-slate-900">
                Pengaturan Jenis Paket Mode Pro
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Atur nama paket, harga (IDR), durasi hari, serta deskripsi yang tampil pada menu Mode
                Pro Admin Sekolah.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleAddPackage}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Tambah Paket</span>
              </button>
              <button
                type="button"
                data-testid="master-save-packages-btn"
                disabled={isSavingPackages}
                onClick={() => void handleSavePackages()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                {isSavingPackages ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Simpan Paket</span>
              </button>
            </div>
          </div>

          <div className="space-y-4">
            {packageDrafts.map((pkg, idx) => (
              <div
                key={pkg.id}
                className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 grid grid-cols-1 md:grid-cols-12 gap-3 items-start"
              >
                <div className="md:col-span-4">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Nama Paket
                  </label>
                  <input
                    type="text"
                    value={pkg.name}
                    onChange={(e) =>
                      setPackageDrafts((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item))
                      )
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Harga (IDR)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={pkg.priceIdr}
                    onChange={(e) =>
                      setPackageDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, priceIdr: Number(e.target.value || 0) } : item
                        )
                      )
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Durasi (Hari)
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={pkg.durationDays}
                    onChange={(e) =>
                      setPackageDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, durationDays: Number(e.target.value || 30) } : item
                        )
                      )
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Label Singkat
                  </label>
                  <input
                    type="text"
                    value={pkg.badgeText || ''}
                    onChange={(e) =>
                      setPackageDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, badgeText: e.target.value } : item
                        )
                      )
                    }
                    placeholder="Populer"
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                  />
                </div>
                <div className="md:col-span-2 flex items-center justify-end gap-2 pt-5">
                  <button
                    type="button"
                    onClick={() =>
                      setPackageDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, isActive: !item.isActive } : item
                        )
                      )
                    }
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer ${
                      pkg.isActive
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {pkg.isActive ? 'Aktif' : 'Nonaktif'}
                  </button>
                  <button
                    type="button"
                    aria-label={`Hapus ${pkg.name}`}
                    onClick={() =>
                      setPackageDrafts((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="p-1.5 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <div className="md:col-span-12">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Deskripsi Paket
                  </label>
                  <input
                    type="text"
                    value={pkg.description}
                    onChange={(e) =>
                      setPackageDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, description: e.target.value } : item
                        )
                      )
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* SubTab 4: Metode Pembayaran Rekening/QRIS/E-Wallet */}
      {activeSubTab === 'PAYMENT_METHODS' && (
        <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
          <input
            ref={qrisFileInputRef}
            type="file"
            accept="image/*"
            onChange={(e) => void handleQrisFileChange(e)}
            className="hidden"
          />

          <div className="pb-3 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold text-slate-900">
                Metode Pembayaran Rekening / QRIS / E-Wallet
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Kelola daftar rekening bank, QRIS (termasuk gambar QR), dan nomor E-Wallet untuk
                pembayaran Mode Pro.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleAddMethod}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Tambah Metode</span>
              </button>
              <button
                type="button"
                data-testid="master-save-methods-btn"
                disabled={isSavingMethods}
                onClick={() => void handleSaveMethods()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                {isSavingMethods ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Simpan Metode Pembayaran</span>
              </button>
            </div>
          </div>

          <div className="space-y-4">
            {methodDrafts.map((m, idx) => (
              <div
                key={m.id}
                className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 grid grid-cols-1 md:grid-cols-12 gap-3 items-start"
              >
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Jenis</label>
                  <select
                    value={m.type}
                    onChange={(e) =>
                      setMethodDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, type: e.target.value as PaymentMethodType } : item
                        )
                      )
                    }
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-bold"
                  >
                    <option value="BANK">BANK</option>
                    <option value="QRIS">QRIS</option>
                    <option value="EWALLET">E-WALLET</option>
                  </select>
                </div>
                <div className="md:col-span-3">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Nama Bank / Provider
                  </label>
                  <input
                    type="text"
                    value={m.providerName}
                    onChange={(e) =>
                      setMethodDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, providerName: e.target.value } : item
                        )
                      )
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                  />
                </div>
                <div className="md:col-span-3">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    No. Rekening / ID QRIS / HP
                  </label>
                  <input
                    type="text"
                    value={m.accountNumber}
                    onChange={(e) =>
                      setMethodDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, accountNumber: e.target.value } : item
                        )
                      )
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Atas Nama
                  </label>
                  <input
                    type="text"
                    value={m.accountHolder}
                    onChange={(e) =>
                      setMethodDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, accountHolder: e.target.value } : item
                        )
                      )
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                  />
                </div>
                <div className="md:col-span-2 flex items-center justify-end gap-2 pt-5">
                  <button
                    type="button"
                    onClick={() =>
                      setMethodDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, isActive: !item.isActive } : item
                        )
                      )
                    }
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer ${
                      m.isActive ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {m.isActive ? 'Aktif' : 'Nonaktif'}
                  </button>
                  <button
                    type="button"
                    aria-label={`Hapus ${m.providerName}`}
                    onClick={() => setMethodDrafts((prev) => prev.filter((_, i) => i !== idx))}
                    className="p-1.5 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                <div className="md:col-span-8">
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">
                    Instruksi Pembayaran
                  </label>
                  <input
                    type="text"
                    value={m.instructions || ''}
                    onChange={(e) =>
                      setMethodDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, instructions: e.target.value } : item
                        )
                      )
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                  />
                </div>

                <div className="md:col-span-4 flex items-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      qrisUploadTargetIdRef.current = m.id;
                      qrisFileInputRef.current?.click();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
                  >
                    <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{m.qrisImageUrl ? 'Ganti Gambar QRIS' : 'Unggah QRIS'}</span>
                  </button>
                  {m.qrisImageUrl && (
                    <img
                      src={m.qrisImageUrl}
                      alt="QRIS preview"
                      className="w-9 h-9 rounded border border-slate-200 object-contain bg-white"
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Proof Preview Modal */}
      {proofPreviewUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
          role="dialog"
          aria-modal="true"
          data-testid="pro-proof-lightbox"
        >
          <div className="bg-white border border-slate-200 rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
              <p className="text-sm font-extrabold text-slate-900 truncate">
                Bukti Pembayaran — {proofPreviewTitle}
              </p>
              <button
                type="button"
                onClick={() => setProofPreviewUrl(null)}
                aria-label="Tutup pratinjau bukti pembayaran"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 bg-slate-100 flex items-center justify-center">
              <img
                src={proofPreviewUrl}
                alt={proofPreviewTitle}
                className="max-h-[75vh] w-auto object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setReviewingId(rejectTarget.id);
              try {
                await onReviewRequest({
                  requestId: rejectTarget.id,
                  decision: 'rejected',
                  rejectionReason: rejectionReason.trim() || 'Bukti pembayaran belum sesuai.',
                });
                setRejectTarget(null);
              } finally {
                setReviewingId(null);
              }
            }}
            className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl"
          >
            <h3 className="text-base font-extrabold text-slate-900">
              Tolak Permohonan — {rejectTarget.schoolName}
            </h3>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Alasan Penolakan (Dikirim ke Admin Sekolah)
              </label>
              <textarea
                rows={3}
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="Contoh: Nominal transfer tidak sesuai atau bukti kurang jelas."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={reviewingId === rejectTarget.id}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Konfirmasi Tolak
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
