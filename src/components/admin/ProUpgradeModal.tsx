import { Crown, Lock, Sparkles, X } from 'lucide-react';
import type { AdminRole } from '../../types/evoting';

interface ProUpgradeModalProps {
  isOpen: boolean;
  featureName: string;
  description: string;
  userRole: AdminRole;
  canClaimDemo?: boolean;
  onClose: () => void;
  onOpenProMenu: () => void;
  onClaimDemo?: () => void;
}

export function ProUpgradeModal({
  isOpen,
  featureName,
  description,
  userRole,
  canClaimDemo = false,
  onClose,
  onOpenProMenu,
  onClaimDemo,
}: ProUpgradeModalProps) {
  if (!isOpen) return null;

  const isSchoolAdmin = userRole === 'SUPERADMIN';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pro-upgrade-modal-title"
      data-testid="pro-upgrade-modal"
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full overflow-hidden shadow-2xl">
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <Crown className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="pro-upgrade-modal-title"
                className="text-sm sm:text-base font-extrabold text-slate-900 truncate"
              >
                Fitur Mode Pro Terkunci
              </h2>
              <p className="text-xs text-slate-500 truncate">{featureName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog Mode Pro"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-start gap-3">
            <Lock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
            <p className="text-xs sm:text-sm text-slate-700 leading-relaxed">{description}</p>
          </div>

          <div className="text-xs text-slate-600 space-y-1.5">
            <p className="font-bold text-slate-800">Keuntungan Mode Pro:</p>
            <ul className="space-y-1 list-disc list-inside text-slate-600">
              <li>DPT Siswa &amp; Kandidat Paslon tanpa batas</li>
              <li>Akses penuh DPTb, Kartu Pemilih, Scan QR Login &amp; Live Monitor</li>
              <li>Ekspor Laporan PDF serta kustomisasi Nama, Logo, Tema, Font &amp; Animasi</li>
            </ul>
          </div>

          {!isSchoolAdmin && (
            <p className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
              Akun Panitia tidak dapat melakukan aktivasi paket. Silakan hubungi Admin Sekolah Anda
              untuk mengaktifkan Mode Pro.
            </p>
          )}

          <div className="flex flex-col sm:flex-row sm:justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
            >
              Tutup
            </button>

            {isSchoolAdmin && canClaimDemo && onClaimDemo && (
              <button
                type="button"
                data-testid="pro-upgrade-claim-demo-btn"
                onClick={() => {
                  onClose();
                  onClaimDemo();
                }}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-extrabold cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-4 h-4" aria-hidden="true" />
                <span>Coba Demo Gratis 2 Hari</span>
              </button>
            )}

            {isSchoolAdmin && (
              <button
                type="button"
                data-testid="pro-upgrade-open-menu-btn"
                onClick={() => {
                  onClose();
                  onOpenProMenu();
                }}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Crown className="w-4 h-4" aria-hidden="true" />
                <span>Buka Menu Mode Pro</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
