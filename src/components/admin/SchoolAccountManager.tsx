import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  BarChart3,
  Building2,
  CheckCircle2,
  Clock3,
  Code2,
  Crown,
  ExternalLink,
  FileDown,
  FileSpreadsheet,
  History,
  Loader2,
  MessageSquare,
  Search,
  Trash2,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import type { DatabaseState, SchoolAccount, SchoolStatus } from '../../types/evoting';
import { computeStatistics } from '../../utils/electionLogic';
import { loadDatabase } from '../../utils/storage';
import { getSchoolEntitlements } from '../../utils/subscriptionLogic';

interface SchoolAccountManagerProps {
  schools: SchoolAccount[];
  activeSchoolId: string;
  activeSchoolDb?: DatabaseState;
  requestedWorkspace?: { schoolId: string; nonce: number } | null;
  onChangeSchoolStatus: (
    school: SchoolAccount,
    nextStatus: SchoolStatus,
    rejectionReason?: string
  ) => Promise<void> | void;
  onDeleteSchool: (school: SchoolAccount) => Promise<void> | void;
  onSwitchSchool: (schoolId: string) => void;
  onOpenLiveMonitor?: () => void;
  onOpenPdfPreview?: () => void;
  onNavigateTab?: (tab: 'master_complaints' | 'sheets' | 'gas' | 'audit') => void;
}

type FilterStatus = 'ALL' | SchoolStatus;

export function SchoolAccountManager({
  schools,
  activeSchoolId,
  activeSchoolDb,
  requestedWorkspace,
  onChangeSchoolStatus,
  onDeleteSchool,
  onSwitchSchool,
  onOpenLiveMonitor,
  onOpenPdfPreview,
  onNavigateTab,
}: SchoolAccountManagerProps) {
  const [filterStatus, setFilterStatus] = useState<FilterStatus>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [busySchoolId, setBusySchoolId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<SchoolAccount | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<SchoolAccount | null>(null);
  const [workspaceSchoolId, setWorkspaceSchoolId] = useState<string | null>(null);

  useEffect(() => {
    if (requestedWorkspace?.schoolId) {
      setWorkspaceSchoolId(requestedWorkspace.schoolId);
    }
  }, [requestedWorkspace]);

  useEffect(() => {
    if (workspaceSchoolId && !schools.some((s) => s.id === workspaceSchoolId)) {
      setWorkspaceSchoolId(null);
    }
  }, [schools, workspaceSchoolId]);

  useEffect(() => {
    if (!workspaceSchoolId) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWorkspaceSchoolId(null);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [workspaceSchoolId]);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredSchools = schools.filter((s) => {
    if (filterStatus !== 'ALL' && s.status !== filterStatus) return false;
    if (!normalizedSearch) return true;
    return (
      s.schoolName.toLowerCase().includes(normalizedSearch) ||
      s.npsn.toLowerCase().includes(normalizedSearch) ||
      s.city.toLowerCase().includes(normalizedSearch) ||
      s.adminUsername.toLowerCase().includes(normalizedSearch) ||
      s.contactPerson.toLowerCase().includes(normalizedSearch)
    );
  });

  const handleOpenWorkspace = (school: SchoolAccount) => {
    onSwitchSchool(school.id);
    setWorkspaceSchoolId(school.id);
  };

  const handleStatusChange = async (
    school: SchoolAccount,
    nextStatus: SchoolStatus,
    reason?: string
  ) => {
    if (busySchoolId) return;
    setBusySchoolId(school.id);
    try {
      await onChangeSchoolStatus(school, nextStatus, reason);
    } finally {
      setBusySchoolId(null);
    }
  };

  const handleConfirmReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget || busySchoolId) return;
    const target = rejectTarget;
    setRejectTarget(null);
    await handleStatusChange(
      target,
      'rejected',
      rejectReason.trim() || 'Data pendaftaran sekolah tidak memenuhi syarat.'
    );
    setRejectReason('');
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || busySchoolId) return;
    const target = deleteTarget;
    setBusySchoolId(target.id);
    try {
      await onDeleteSchool(target);
      if (workspaceSchoolId === target.id) {
        setWorkspaceSchoolId(null);
      }
      setDeleteTarget(null);
    } finally {
      setBusySchoolId(null);
    }
  };

  const workspaceSchool = workspaceSchoolId
    ? schools.find((s) => s.id === workspaceSchoolId) || null
    : null;
  const workspaceDb = workspaceSchool
    ? activeSchoolDb && activeSchoolDb.schoolId === workspaceSchool.id
      ? activeSchoolDb
      : loadDatabase(workspaceSchool.id)
    : null;
  const workspaceStats = workspaceDb
    ? computeStatistics(workspaceDb.voters, workspaceDb.candidates)
    : null;
  const workspaceEntitlements = workspaceSchool
    ? getSchoolEntitlements(workspaceSchool)
    : null;

  const counts = {
    ALL: schools.length,
    pending: schools.filter((s) => s.status === 'pending').length,
    verified: schools.filter((s) => s.status === 'verified').length,
    rejected: schools.filter((s) => s.status === 'rejected').length,
    suspended: schools.filter((s) => s.status === 'suspended').length,
  };

  const filterTabs: Array<{ id: FilterStatus; label: string; count: number }> = [
    { id: 'ALL', label: 'Semua', count: counts.ALL },
    { id: 'pending', label: 'Menunggu Verifikasi', count: counts.pending },
    { id: 'verified', label: 'Terverifikasi', count: counts.verified },
    { id: 'rejected', label: 'Ditolak', count: counts.rejected },
    { id: 'suspended', label: 'Dinonaktifkan', count: counts.suspended },
  ];

  return (
    <div className="space-y-5">
      <section className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-slate-100 text-[var(--app-primary)] flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-lg font-extrabold text-slate-900">
              Manajemen &amp; Verifikasi Akun Sekolah
            </h2>
            <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
              Sekolah baru mendaftar dengan status menunggu verifikasi. Akun sekolah baru dapat
              login dan tampil di portal pemilih setelah disetujui oleh Master Admin.
            </p>
          </div>
        </div>

        <div className="relative w-full lg:w-72 shrink-0">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Cari nama sekolah, NPSN, atau username admin"
            placeholder="Cari sekolah, NPSN, kota..."
            className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--app-secondary)]"
          />
        </div>
      </section>

      {/* Filter Tabs */}
      <div
        role="tablist"
        aria-label="Filter status pendaftaran sekolah"
        className="bg-white border border-slate-200 rounded-2xl p-2 flex flex-wrap gap-1.5"
      >
        {filterTabs.map((tab) => {
          const isActive = filterStatus === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setFilterStatus(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                isActive
                  ? 'bg-[var(--app-primary)] text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`font-mono text-[11px] tabular-nums ${
                  isActive ? 'text-amber-300' : 'text-slate-400'
                }`}
              >
                ({tab.count})
              </span>
            </button>
          );
        })}
      </div>

      {/* Schools List */}
      {filteredSchools.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center">
          <Building2 className="w-8 h-8 text-slate-300 mx-auto mb-2" aria-hidden="true" />
          <p className="text-sm font-bold text-slate-700">Tidak ada akun sekolah pada kategori ini.</p>
          <p className="text-xs text-slate-500 mt-1">
            Ubah filter atau kata kunci pencarian untuk melihat sekolah lain.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {filteredSchools.map((school) => {
            const isBusy = busySchoolId === school.id;
            const isActiveWorkspace = school.id === activeSchoolId;

            return (
              <article
                key={school.id}
                data-testid={`school-card-${school.id}`}
                className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
              >
                <div className="space-y-2 min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="text-base font-extrabold text-slate-900">{school.schoolName}</h3>
                    {school.status === 'verified' && (
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700">
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Terverifikasi</span>
                      </span>
                    )}
                    {school.status === 'pending' && (
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-700">
                        <Clock3 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Menunggu Verifikasi</span>
                      </span>
                    )}
                    {school.status === 'rejected' && (
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-rose-700">
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Ditolak</span>
                      </span>
                    )}
                    {school.status === 'suspended' && (
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-600">
                        <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Dinonaktifkan</span>
                      </span>
                    )}
                    {isActiveWorkspace && (
                      <span className="text-[11px] font-mono font-bold text-[var(--app-secondary)]">
                        · Ruang Kerja Aktif
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-1 text-xs text-slate-600">
                    <p>
                      NPSN: <strong className="font-mono text-slate-900">{school.npsn}</strong>
                    </p>
                    <p>
                      Kota/Kab: <strong className="text-slate-900">{school.city}</strong>
                    </p>
                    <p>
                      Penanggung Jawab: <strong className="text-slate-900">{school.contactPerson}</strong>
                    </p>
                    <p>
                      Username Admin:{' '}
                      <strong className="font-mono text-slate-900">@{school.adminUsername}</strong>
                    </p>
                  </div>

                  {school.rejectionReason && (
                    <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-1.5">
                      Catatan: {school.rejectionReason}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {school.status === 'pending' && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        data-testid={`approve-school-${school.id}`}
                        onClick={() => void handleStatusChange(school, 'verified')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>Verifikasi &amp; Aktifkan</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        data-testid={`reject-school-${school.id}`}
                        onClick={() => {
                          setRejectReason('');
                          setRejectTarget(school);
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 disabled:opacity-60 text-rose-700 text-xs font-bold cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Tolak</span>
                      </button>
                    </>
                  )}

                  {school.status === 'verified' && (
                    <>
                      <button
                        type="button"
                        data-testid={`workspace-school-${school.id}`}
                        onClick={() => handleOpenWorkspace(school)}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-bold cursor-pointer transition-colors ${
                          isActiveWorkspace
                            ? 'border-[var(--app-secondary)] bg-slate-900 hover:bg-slate-800 text-white'
                            : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-800'
                        }`}
                      >
                        <ExternalLink
                          className={`w-3.5 h-3.5 ${
                            isActiveWorkspace ? 'text-amber-300' : 'text-[var(--app-secondary)]'
                          }`}
                          aria-hidden="true"
                        />
                        <span>{isActiveWorkspace ? 'Ruang Aktif' : 'Buka Ruang Sekolah'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        data-testid={`suspend-school-${school.id}`}
                        onClick={() =>
                          void handleStatusChange(
                            school,
                            'suspended',
                            'Dinonaktifkan sementara oleh Master Admin.'
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-60 text-amber-800 text-xs font-bold cursor-pointer"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>Tangguhkan</span>
                      </button>
                    </>
                  )}

                  {(school.status === 'rejected' || school.status === 'suspended') && (
                    <button
                      type="button"
                      disabled={isBusy}
                      data-testid={`activate-school-${school.id}`}
                      onClick={() => void handleStatusChange(school, 'verified')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>Aktifkan Kembali</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isBusy}
                    data-testid={`delete-school-${school.id}`}
                    aria-label={`Hapus akun sekolah ${school.schoolName}`}
                    onClick={() => setDeleteTarget(school)}
                    className="p-2 rounded-xl border border-slate-200 text-slate-500 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-60 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Workspace Detail & Quick Actions Modal */}
      {workspaceSchool && workspaceDb && workspaceStats && workspaceEntitlements && (
        <div
          data-testid="school-workspace-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="workspace-modal-title"
          onClick={() => setWorkspaceSchoolId(null)}
        >
          <div
            className="bg-white border border-slate-200 rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-[var(--app-primary)] text-white flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-white p-1.5 flex items-center justify-center shrink-0 overflow-hidden">
                  {workspaceDb.settings.logoUrl ? (
                    <img
                      src={workspaceDb.settings.logoUrl}
                      alt={`Logo ${workspaceSchool.schoolName}`}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <Building2 className="w-5 h-5 text-[var(--app-primary)]" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-mono font-bold text-amber-300">
                    RUANG KERJA SEKOLAH AKTIF
                  </p>
                  <h3 id="workspace-modal-title" className="text-base font-extrabold truncate">
                    {workspaceSchool.schoolName}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setWorkspaceSchoolId(null)}
                aria-label="Tutup detail ruang kerja"
                className="p-1.5 rounded-lg text-white/80 hover:bg-white/10 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 flex-1 overflow-y-auto">
              {/* KPI Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <p className="text-[11px] font-semibold text-slate-500">Total DPT</p>
                  <p className="text-xl font-extrabold font-mono tabular-nums text-slate-900 mt-1">
                    {workspaceStats.totalDpt}
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
                  <p className="text-[11px] font-semibold text-emerald-800">Suara Masuk</p>
                  <p className="text-xl font-extrabold font-mono tabular-nums text-emerald-700 mt-1">
                    {workspaceStats.totalVoted}
                  </p>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
                  <p className="text-[11px] font-semibold text-amber-800">Partisipasi</p>
                  <p className="text-xl font-extrabold font-mono tabular-nums text-amber-700 mt-1">
                    {workspaceStats.participationRate}%
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <p className="text-[11px] font-semibold text-slate-500">Paslon</p>
                  <p className="text-xl font-extrabold font-mono tabular-nums text-slate-900 mt-1">
                    {workspaceDb.candidates.length}
                  </p>
                </div>
              </div>

              {/* School Metadata */}
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl p-4">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">NPSN / Kota</dt>
                  <dd className="font-semibold text-slate-900 text-right">
                    <span className="font-mono">{workspaceSchool.npsn}</span> · {workspaceSchool.city}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Tahun Ajaran</dt>
                  <dd className="font-mono font-semibold text-slate-900">
                    {workspaceDb.settings.academicYear}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Status Bilik Suara</dt>
                  <dd
                    className={`font-bold ${
                      workspaceDb.settings.isBoothOpen ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {workspaceDb.settings.isBoothOpen ? 'Dibuka' : 'Ditutup'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500">Paket Layanan</dt>
                  <dd className="inline-flex items-center gap-1 font-bold text-slate-900">
                    {workspaceEntitlements.isPro && (
                      <Crown className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
                    )}
                    <span>
                      {workspaceEntitlements.isDemo
                        ? 'Demo Pro (2 Hari)'
                        : workspaceEntitlements.isPro
                          ? 'Mode Pro'
                          : 'Mode Reguler'}
                    </span>
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 sm:col-span-2 pt-1 border-t border-slate-200/80">
                  <dt className="text-slate-500">Admin Sekolah Utama</dt>
                  <dd className="font-semibold text-slate-900">
                    {workspaceSchool.contactPerson} (
                    <span className="font-mono">@{workspaceSchool.adminUsername}</span>)
                  </dd>
                </div>
              </dl>

              {/* Quick Actions */}
              <div className="space-y-2.5">
                <p className="text-xs font-extrabold text-slate-800 uppercase tracking-wider">
                  Akses Alat untuk {workspaceSchool.schoolName}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {onOpenLiveMonitor && (
                    <button
                      type="button"
                      data-testid="workspace-open-monitor-btn"
                      onClick={() => {
                        setWorkspaceSchoolId(null);
                        onOpenLiveMonitor();
                      }}
                      className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] text-white text-xs font-bold cursor-pointer"
                    >
                      <BarChart3 className="w-4 h-4 text-amber-300" aria-hidden="true" />
                      <span>Buka Live Monitor</span>
                    </button>
                  )}

                  {onOpenPdfPreview && (
                    <button
                      type="button"
                      data-testid="workspace-open-pdf-btn"
                      onClick={() => {
                        setWorkspaceSchoolId(null);
                        onOpenPdfPreview();
                      }}
                      className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold cursor-pointer"
                    >
                      <FileDown className="w-4 h-4 text-rose-600" aria-hidden="true" />
                      <span>Laporan PDF</span>
                    </button>
                  )}

                  {onNavigateTab && (
                    <>
                      <button
                        type="button"
                        data-testid="workspace-open-audit-btn"
                        onClick={() => {
                          setWorkspaceSchoolId(null);
                          onNavigateTab('audit');
                        }}
                        className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold cursor-pointer"
                      >
                        <History className="w-4 h-4 text-[var(--app-secondary)]" aria-hidden="true" />
                        <span>Log Aktivitas</span>
                      </button>

                      <button
                        type="button"
                        data-testid="workspace-open-sheets-btn"
                        onClick={() => {
                          setWorkspaceSchoolId(null);
                          onNavigateTab('sheets');
                        }}
                        className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold cursor-pointer"
                      >
                        <FileSpreadsheet className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                        <span>Firebase &amp; Sheets</span>
                      </button>

                      <button
                        type="button"
                        data-testid="workspace-open-gas-btn"
                        onClick={() => {
                          setWorkspaceSchoolId(null);
                          onNavigateTab('gas');
                        }}
                        className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold cursor-pointer"
                      >
                        <Code2 className="w-4 h-4 text-indigo-700" aria-hidden="true" />
                        <span>Apps Script</span>
                      </button>

                      <button
                        type="button"
                        data-testid="workspace-open-chat-btn"
                        onClick={() => {
                          setWorkspaceSchoolId(null);
                          onNavigateTab('master_complaints');
                        }}
                        className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold cursor-pointer"
                      >
                        <MessageSquare className="w-4 h-4 text-amber-600" aria-hidden="true" />
                        <span>Pengaduan User</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-200 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>ID Ruang: <strong className="font-mono text-slate-700">{workspaceSchool.id}</strong></span>
                </span>
                <button
                  type="button"
                  onClick={() => setWorkspaceSchoolId(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold cursor-pointer"
                >
                  Tutup
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reject School Modal */}
      {rejectTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reject-school-title"
        >
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full overflow-hidden shadow-xl">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-rose-50">
              <h3 id="reject-school-title" className="text-base font-extrabold text-rose-900">
                Tolak Pendaftaran Sekolah
              </h3>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                aria-label="Tutup modal penolakan"
                className="p-1.5 rounded-lg text-rose-700 hover:bg-rose-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmReject} className="p-6 space-y-4">
              <p className="text-sm text-slate-700">
                Pendaftaran <strong>{rejectTarget.schoolName}</strong> (NPSN {rejectTarget.npsn})
                akan ditolak dan tidak dapat digunakan untuk login.
              </p>

              <div>
                <label
                  htmlFor="reject-reason-input"
                  className="block text-xs font-bold text-slate-700 mb-1"
                >
                  Alasan Penolakan (Opsional)
                </label>
                <textarea
                  id="reject-reason-input"
                  rows={3}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="Contoh: NPSN tidak valid atau belum dikonfirmasi kepala sekolah."
                  className="w-full p-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRejectTarget(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
                >
                  Tolak Pendaftaran
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete School Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-school-title"
        >
          <div className="bg-white border border-slate-200 rounded-2xl max-w-sm w-full p-6 shadow-xl">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h3 id="delete-school-title" className="text-base font-extrabold text-slate-900">
                  Hapus Akun Sekolah?
                </h3>
                <p className="text-sm text-slate-600 mt-1.5">
                  Akun <strong>{deleteTarget.schoolName}</strong> beserta seluruh data pemilihan di
                  ruang kerjanya akan dihapus permanen dari sistem.
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                data-testid="confirm-delete-school-btn"
                disabled={busySchoolId === deleteTarget.id}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                <span>Hapus Sekolah</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
