import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock3,
  ExternalLink,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { SchoolAccount } from '../../types/evoting';

interface MasterDashboardPanelProps {
  schools: SchoolAccount[];
  activeSchoolId: string;
  masterEmail: string;
  platformLogoUrl?: string;
  onNavigateTab: (tab: 'master_schools' | 'master_settings' | 'sheets' | 'gas' | 'audit') => void;
  onSwitchSchool: (schoolId: string) => void;
  onOpenSchoolWorkspace?: (schoolId: string) => void;
}

const STATUS_META: Record<
  SchoolAccount['status'],
  { label: string; textClass: string; icon: typeof CheckCircle2 }
> = {
  verified: {
    label: 'Terverifikasi',
    textClass: 'text-emerald-700',
    icon: CheckCircle2,
  },
  pending: {
    label: 'Menunggu Verifikasi',
    textClass: 'text-amber-700',
    icon: Clock3,
  },
  rejected: {
    label: 'Ditolak',
    textClass: 'text-rose-700',
    icon: XCircle,
  },
  suspended: {
    label: 'Dinonaktifkan',
    textClass: 'text-slate-600',
    icon: XCircle,
  },
};

export function MasterDashboardPanel({
  schools,
  activeSchoolId,
  masterEmail,
  platformLogoUrl,
  onNavigateTab,
  onSwitchSchool,
  onOpenSchoolWorkspace,
}: MasterDashboardPanelProps) {
  const [logoError, setLogoError] = useState(false);

  useEffect(() => {
    setLogoError(false);
  }, [platformLogoUrl]);

  const totalSchools = schools.length;
  const verifiedSchools = schools.filter((s) => s.status === 'verified');
  const pendingSchools = schools.filter((s) => s.status === 'pending');
  const inactiveSchools = schools.filter(
    (s) => s.status === 'rejected' || s.status === 'suspended'
  );

  const activeSchool = schools.find((s) => s.id === activeSchoolId);

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-12 h-12 rounded-xl bg-[var(--app-primary)] text-white flex items-center justify-center shrink-0 overflow-hidden p-1">
            {platformLogoUrl && !logoError ? (
              <img
                src={platformLogoUrl}
                alt="Logo Aplikasi"
                data-testid="master-dashboard-logo"
                referrerPolicy="no-referrer"
                onError={() => setLogoError(true)}
                className="w-full h-full object-contain rounded-lg bg-white p-0.5"
              />
            ) : (
              <ShieldCheck className="w-5 h-5" style={{ color: 'var(--app-accent)' }} aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-extrabold text-slate-900">
              Pusat Kendali Master Admin
            </h2>
            <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
              Login Google terverifikasi: <strong className="font-mono text-slate-900">{masterEmail}</strong>.
              Kelola pendaftaran akun sekolah, isolasi data antar sekolah, integrasi Firebase &amp; Sheets, serta log aktivitas.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onNavigateTab('master_schools')}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] text-white text-xs sm:text-sm font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <span>Verifikasi Akun Sekolah</span>
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
        </button>
      </section>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs font-semibold text-slate-500">Total Sekolah Terdaftar</p>
          <p
            data-testid="master-kpi-total"
            className="mt-2 text-3xl font-extrabold font-mono tabular-nums text-slate-900"
          >
            {totalSchools}
          </p>
          <p className="text-xs text-slate-500 mt-1">Semua akun sekolah tercatat</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs font-semibold text-slate-500">Menunggu Verifikasi</p>
          <p
            data-testid="master-kpi-pending"
            className="mt-2 text-3xl font-extrabold font-mono tabular-nums text-amber-600"
          >
            {pendingSchools.length}
          </p>
          <p className="text-xs text-slate-500 mt-1">Perlu persetujuan Master Admin</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs font-semibold text-slate-500">Sekolah Terverifikasi</p>
          <p
            data-testid="master-kpi-verified"
            className="mt-2 text-3xl font-extrabold font-mono tabular-nums text-emerald-600"
          >
            {verifiedSchools.length}
          </p>
          <p className="text-xs text-slate-500 mt-1">Aktif dengan ruang data terisolasi</p>
        </div>

        <div className="bg-[var(--app-primary)] text-white rounded-2xl p-5">
          <p className="text-xs font-semibold text-slate-300">Ditolak / Nonaktif</p>
          <p
            className="mt-2 text-3xl font-extrabold font-mono tabular-nums"
            style={{ color: 'var(--app-accent)' }}
          >
            {inactiveSchools.length}
          </p>
          <p className="text-xs text-slate-300 mt-1 truncate">
            Ruang Aktif:{' '}
            {activeSchool?.schoolName ||
              (schools.length === 0 ? 'Belum ada sekolah aktif' : activeSchoolId)}
          </p>
        </div>
      </div>

      {/* Schools Overview Table */}
      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Building2 className="w-5 h-5 text-[var(--app-secondary)]" aria-hidden="true" />
            <div>
              <h3 className="text-base font-extrabold text-slate-900">
                Daftar Sekolah &amp; Status Isolasi Ruang Data
              </h3>
              <p className="text-xs text-slate-500">
                Setiap sekolah menyimpan DPT, kandidat, suara, dan pengaturan secara terpisah.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('master_schools')}
            className="text-xs font-bold text-[var(--app-secondary)] hover:underline underline-offset-4 cursor-pointer self-start sm:self-center"
          >
            Kelola Semua Sekolah
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600">
                <th className="py-3 px-4">Nama Sekolah</th>
                <th className="py-3 px-4">NPSN</th>
                <th className="py-3 px-4">Kota / Kabupaten</th>
                <th className="py-3 px-4">Admin Utama</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Aksi Cepat</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {schools.map((school) => {
                const meta = STATUS_META[school.status];
                const StatusIcon = meta.icon;
                const isSelectedWorkspace = school.id === activeSchoolId;
                return (
                  <tr key={school.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-4">
                      <p className="font-bold text-slate-900">
                        {school.schoolName}
                        {isSelectedWorkspace && (
                          <span className="ml-2 text-[11px] font-mono font-semibold text-emerald-700">
                            [Aktif]
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-slate-500 font-mono">{school.id}</p>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700">{school.npsn}</td>
                    <td className="py-3.5 px-4 text-xs text-slate-700">{school.city}</td>
                    <td className="py-3.5 px-4 text-xs">
                      <p className="font-semibold text-slate-800">{school.contactPerson}</p>
                      <p className="font-mono text-slate-500">@{school.adminUsername}</p>
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-bold ${meta.textClass}`}
                      >
                        <StatusIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>{meta.label}</span>
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      {school.status === 'verified' ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (onOpenSchoolWorkspace) {
                              onOpenSchoolWorkspace(school.id);
                            } else {
                              onSwitchSchool(school.id);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-800 cursor-pointer whitespace-nowrap"
                        >
                          <ExternalLink className="w-3.5 h-3.5 text-[var(--app-secondary)]" aria-hidden="true" />
                          <span>{isSelectedWorkspace ? 'Ruang Aktif' : 'Pilih Ruang Sekolah'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onNavigateTab('master_schools')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                        >
                          <span>Tinjau Verifikasi</span>
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
