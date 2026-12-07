import { useState } from 'react';
import { Check, Crown, Loader2, Sparkles } from 'lucide-react';

interface ProDemoOfferModalProps {
  isOpen: boolean;
  schoolName: string;
  onAcceptDemo: () => Promise<void> | void;
  onDeclineDemo: () => Promise<void> | void;
}

export function ProDemoOfferModal({
  isOpen,
  schoolName,
  onAcceptDemo,
  onDeclineDemo,
}: ProDemoOfferModalProps) {
  const [submittingAction, setSubmittingAction] = useState<'accept' | 'decline' | null>(null);

  if (!isOpen) return null;

  const handleAccept = async () => {
    if (submittingAction) return;
    setSubmittingAction('accept');
    try {
      await onAcceptDemo();
    } finally {
      setSubmittingAction(null);
    }
  };

  const handleDecline = async () => {
    if (submittingAction) return;
    setSubmittingAction('decline');
    try {
      await onDeclineDemo();
    } finally {
      setSubmittingAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pro-demo-modal-title"
      data-testid="pro-demo-offer-modal"
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl">
        <div className="px-6 py-5 bg-[var(--app-primary)] text-white flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
            <Crown className="w-6 h-6 text-amber-300" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
              Penawaran Akun Sekolah Baru
            </p>
            <h2 id="pro-demo-modal-title" className="text-lg font-extrabold leading-snug">
              Aktifkan Demo Gratis Mode Pro 2 Hari?
            </h2>
          </div>
        </div>

        <div className="p-6 space-y-4">
          <p className="text-sm text-slate-700 leading-relaxed">
            Selamat datang, <strong>{schoolName}</strong>! Untuk pengalaman perdana, Anda
            mendapatkan akses <strong>Demo Gratis Mode Pro selama 2 hari (48 jam)</strong>.
          </p>

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
            <p className="text-xs font-bold text-slate-900">
              Fitur yang langsung terbuka selama masa Demo 2 Hari:
            </p>
            <ul className="space-y-1.5 text-xs text-slate-700">
              {[
                'DPT Siswa tanpa batas & akses penuh Manajemen DPTb (Guru/Tendik)',
                'Cetak Kartu Pemilih & Unduh Laporan Pemilihan PDF',
                'Live Monitor Real-Time, Login Pemilih Scan QR, & Paslon tanpa batas',
                'Kustomisasi Nama Sekolah, Logo Sekolah, Tema, Font & Animasi Latar',
              ].map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <p className="text-xs text-slate-500 leading-relaxed">
            Setelah 2 hari berakhir, akun akan otomatis kembali ke Mode Reguler dan seluruh
            pengaturan Pro (Nama/Logo Sekolah, Scan QR, dan Tema) kembali ke setelan awal aplikasi
            kecuali Anda mengaktifkan paket Mode Pro.
          </p>

          <div className="pt-2 flex flex-col sm:flex-row sm:justify-end gap-2.5">
            <button
              type="button"
              data-testid="pro-demo-decline-btn"
              disabled={submittingAction !== null}
              onClick={() => void handleDecline()}
              className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-60 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
            >
              {submittingAction === 'decline' ? 'Menyimpan...' : 'Gunakan Mode Reguler'}
            </button>

            <button
              type="button"
              data-testid="pro-demo-accept-btn"
              disabled={submittingAction !== null}
              onClick={() => void handleAccept()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-70 text-slate-950 text-xs sm:text-sm font-extrabold transition-colors cursor-pointer whitespace-nowrap"
            >
              {submittingAction === 'accept' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Mengaktifkan Demo...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" aria-hidden="true" />
                  <span>Aktifkan Demo Gratis 2 Hari</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
