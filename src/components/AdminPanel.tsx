import { useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Bell,
  Building2,
  CheckCircle2,
  Cloud,
  Code2,
  Crown,
  Download,
  FileDown,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Maximize2,
  MessageSquare,
  Minimize2,
  RefreshCw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  UserCheck,
  UserCog,
  Users,
  Vote,
  X,
  XCircle,
} from 'lucide-react';
import { useFirebaseAuth } from '../context/FirebaseContext';
import { SEED_TIMESTAMP } from '../data/seedData';
import type {
  AdminUser,
  Candidate,
  ChatSenderRole,
  DatabaseState,
  ElectionSettings,
  MasterPlatformSettings,
  ProPackage,
  ProPaymentMethod,
  ProUpgradeRequest,
  SchoolAccount,
  SchoolPlanTier,
  SchoolStatus,
  SupportChatMessage,
  Voter,
} from '../types/evoting';
import {
  canAccessAdminTab,
  computeStatistics,
  getAllowedAdminTabs,
  type AdminPanelTab,
  type SummaryStatsOverride,
  type VoterEditPayload,
} from '../utils/electionLogic';
import { downloadElectionResultPdf } from '../utils/pdfReport';
import { downloadProReceiptPdf } from '../utils/proReceiptPdf';
import { loadPersistedAdminTab, savePersistedAdminTab } from '../utils/projectorMode';
import {
  filterPanitiaForSchoolAdmin,
  formatAdminRoleLabel,
  MASTER_ADMIN_EMAIL,
  resolvePlatformLogoUrl,
} from '../utils/schoolRegistry';
import {
  formatRemainingDuration,
  getSchoolEntitlements,
  shouldPromptProDemo,
  type SchoolEntitlements,
} from '../utils/subscriptionLogic';
import { resolveEffectiveSummaryOverride } from '../utils/syncArbitration';
import { useFullscreen } from '../utils/useFullscreen';
import { AnimatedBackground } from './AnimatedBackground';
import { AuditLogPanel } from './admin/AuditLogPanel';
import { CandidateManager } from './admin/CandidateManager';
import { DptManager } from './admin/DptManager';
import { ElectionSettingsPanel } from './admin/ElectionSettingsPanel';
import { GoogleAppsScriptPanel } from './admin/GoogleAppsScriptPanel';
import { GoogleSheetsSyncPanel } from './admin/GoogleSheetsSyncPanel';
import { MasterDashboardPanel } from './admin/MasterDashboardPanel';
import { MasterProPanel } from './admin/MasterProPanel';
import { MasterSettingsPanel } from './admin/MasterSettingsPanel';
import { PdfReportPreviewModal } from './admin/PdfReportPreviewModal';
import { SchoolAccountManager } from './admin/SchoolAccountManager';
import { SchoolProPanel } from './admin/SchoolProPanel';
import { StaffManager } from './admin/StaffManager';
import { SupportChatPanel } from './admin/SupportChatPanel';

type AdminTab = AdminPanelTab;

interface AdminPanelProps {
  db: DatabaseState;
  currentAdmin: AdminUser;
  schools: SchoolAccount[];
  activeSchoolId: string;
  activeSchool?: SchoolAccount | null;
  entitlements?: SchoolEntitlements;
  masterSettings: MasterPlatformSettings;
  proPackages?: ProPackage[];
  proPaymentMethods?: ProPaymentMethod[];
  proRequests?: ProUpgradeRequest[];
  supportMessages?: SupportChatMessage[];
  externalTabRequest?: { tab: AdminTab; nonce: number } | null;
  summaryOverride?: SummaryStatsOverride | null;
  onSwitchSchool: (schoolId: string) => void;
  onChangeSchoolStatus: (
    school: SchoolAccount,
    nextStatus: SchoolStatus,
    rejectionReason?: string
  ) => Promise<void> | void;
  onDeleteSchool: (school: SchoolAccount) => Promise<void> | void;
  onSaveMasterSettings: (nextSettings: MasterPlatformSettings) => Promise<void> | void;
  onUpdateVoters: (nextVoters: Voter[], action: string, detail: string) => void;
  onImportCsvVoters?: (importedVoters: Voter[], skippedCount: number, warnings: string[]) => Promise<void> | void;
  onEditVoter: (voterId: string, payload: VoterEditPayload) => boolean;
  onUpdateCandidates: (nextCandidates: Candidate[], action: string, detail: string) => void;
  onUpdateAdmins: (nextAdmins: AdminUser[], action: string, detail: string) => void;
  onUpdateSettings: (nextSettings: ElectionSettings, action: string, detail: string) => void;
  onRestoreFromCloud: (nextDb: DatabaseState) => void;
  onResetElection: () => void;
  onClaimProDemo?: () => Promise<void> | void;
  onSubmitProRequest?: (payload: {
    packageId: string;
    paymentMethodId: string;
    senderName: string;
    paymentProofUrl: string;
    notes?: string;
  }) => Promise<boolean>;
  onReviewProRequest?: (params: {
    requestId: string;
    decision: 'approved' | 'rejected';
    rejectionReason?: string;
  }) => Promise<void>;
  onMarkProNotificationsRead?: (schoolId: string) => Promise<void> | void;
  onSaveProConfig?: (params: {
    proPackages?: ProPackage[];
    proPaymentMethods?: ProPaymentMethod[];
  }) => Promise<void>;
  onSetSchoolPlan?: (params: {
    schoolId: string;
    planTier: SchoolPlanTier;
    durationDays?: number;
  }) => Promise<void>;
  onSendChatMessage?: (params: {
    schoolId: string;
    schoolName: string;
    senderRole: ChatSenderRole;
    senderName: string;
    message: string;
  }) => Promise<boolean>;
  onMarkChatRead?: (params: { schoolId: string; readerRole: ChatSenderRole }) => Promise<void> | void;
  onRequestProUpgrade?: (featureName: string, description: string, openProTabFn?: () => void) => void;
  onOpenVoterPortal?: () => void;
  onOpenLiveMonitor: () => void;
  onRefreshApp?: () => void;
  isRefreshingApp?: boolean;
  onLogout: () => void;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export function AdminPanel({
  db,
  currentAdmin,
  schools,
  activeSchoolId,
  activeSchool: activeSchoolProp,
  entitlements: entitlementsProp,
  masterSettings,
  proPackages = [],
  proPaymentMethods = [],
  proRequests = [],
  supportMessages = [],
  externalTabRequest,
  summaryOverride,
  onSwitchSchool,
  onChangeSchoolStatus,
  onDeleteSchool,
  onSaveMasterSettings,
  onUpdateVoters,
  onImportCsvVoters,
  onEditVoter,
  onUpdateCandidates,
  onUpdateAdmins,
  onUpdateSettings,
  onRestoreFromCloud,
  onResetElection,
  onClaimProDemo,
  onSubmitProRequest,
  onReviewProRequest,
  onMarkProNotificationsRead,
  onSaveProConfig,
  onSetSchoolPlan,
  onSendChatMessage,
  onMarkChatRead,
  onRequestProUpgrade,
  onOpenVoterPortal,
  onOpenLiveMonitor,
  onRefreshApp,
  isRefreshingApp = false,
  onLogout,
  onNotify,
}: AdminPanelProps) {
  const defaultTabForRole = getAllowedAdminTabs(currentAdmin.role)[0] || 'overview';
  const [activeTab, setActiveTab] = useState<AdminTab>(() => {
    const persisted = loadPersistedAdminTab();
    return persisted && canAccessAdminTab(currentAdmin.role, persisted)
      ? persisted
      : defaultTabForRole;
  });
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [showPdfPreviewModal, setShowPdfPreviewModal] = useState(false);
  const [showBellPopover, setShowBellPopover] = useState(false);
  const [downloadingReceiptId, setDownloadingReceiptId] = useState<string | null>(null);
  const [requestedWorkspace, setRequestedWorkspace] = useState<{
    schoolId: string;
    nonce: number;
  } | null>(null);
  const bellContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const dbRef = useRef(db);
  dbRef.current = db;
  const { isFullscreen, toggleFullscreen } = useFullscreen();

  useEffect(() => {
    scrollerRef.current?.scrollTo({ top: 0 });
    savePersistedAdminTab(activeTab);
  }, [activeTab]);

  useEffect(() => {
    if (externalTabRequest && canAccessAdminTab(currentAdmin.role, externalTabRequest.tab)) {
      setActiveTab(externalTabRequest.tab);
    }
  }, [externalTabRequest, currentAdmin.role]);

  useEffect(() => {
    if (!showBellPopover) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (bellContainerRef.current && !bellContainerRef.current.contains(e.target as Node)) {
        setShowBellPopover(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowBellPopover(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [showBellPopover]);

  const { syncStatus, quotaExceeded, autoSyncEnabled, cloudSummary } = useFirebaseAuth();

  const isMasterAdmin = currentAdmin.role === 'MASTER_ADMIN';
  const isSuperAdmin = currentAdmin.role === 'SUPERADMIN';
  const canEditDptAdmin = isSuperAdmin || isMasterAdmin;
  const resolvedActiveSchool =
    activeSchoolProp !== undefined
      ? activeSchoolProp
      : schools.find((s) => s.id === activeSchoolId) || null;
  const effectiveEntitlements = entitlementsProp || getSchoolEntitlements(resolvedActiveSchool);
  const schoolPanitiaAdmins = filterPanitiaForSchoolAdmin(db.admins);
  const platformLogoUrl = resolvePlatformLogoUrl(masterSettings);
  const sidebarLogoUrl = isMasterAdmin ? platformLogoUrl : db.settings.logoUrl;
  const [sidebarLogoError, setSidebarLogoError] = useState(false);

  useEffect(() => {
    setSidebarLogoError(false);
  }, [sidebarLogoUrl, isMasterAdmin]);

  const effectiveSummary =
    summaryOverride !== undefined
      ? summaryOverride
      : resolveEffectiveSummaryOverride({
          db,
          cloudSummary,
          autoSyncEnabled,
          quotaExceeded,
          seedTimestamp: SEED_TIMESTAMP,
        });
  const stats = computeStatistics(db.voters, db.candidates, effectiveSummary);

  useEffect(() => {
    if (!canAccessAdminTab(currentAdmin.role, activeTab)) {
      setActiveTab(getAllowedAdminTabs(currentAdmin.role)[0] || 'overview');
    }
  }, [currentAdmin.role, activeTab]);

  // Notification & Chat unread counts
  const pendingProRequests = proRequests.filter((r) => r.status === 'pending');
  const schoolProRequests = proRequests.filter((r) => r.schoolId === activeSchoolId);
  const unreadSchoolProReceipts = schoolProRequests.filter(
    (r) => !r.notifiedSchool && r.status !== 'pending'
  );
  const demoAvailableNotice = isSuperAdmin && shouldPromptProDemo(resolvedActiveSchool);
  const bellBadgeCount = isMasterAdmin
    ? pendingProRequests.length
    : unreadSchoolProReceipts.length + (demoAvailableNotice ? 1 : 0);

  const unreadChatCount = isMasterAdmin
    ? supportMessages.filter((m) => m.senderRole === 'SCHOOL_ADMIN' && !m.readByMaster).length
    : isSuperAdmin
      ? supportMessages.filter(
          (m) => m.schoolId === activeSchoolId && m.senderRole === 'MASTER_ADMIN' && !m.readBySchool
        ).length
      : 0;

  const navItems: { id: AdminTab; label: string; icon: typeof LayoutDashboard }[] = [
    // Master Admin Tabs
    { id: 'master_dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'master_schools', label: 'Akun Sekolah', icon: Building2 },
    { id: 'master_pro', label: 'Mode Pro', icon: Crown },
    { id: 'master_complaints', label: 'Pengaduan User', icon: MessageSquare },
    { id: 'master_settings', label: 'Pengaturan', icon: SlidersHorizontal },
    { id: 'sheets', label: 'Firebase & Sheets', icon: FileSpreadsheet },
    { id: 'gas', label: 'Google Apps Script', icon: Code2 },
    { id: 'audit', label: 'Log Aktivitas', icon: History },
    // School Admin & Panitia Tabs
    { id: 'overview', label: 'Ringkasan', icon: LayoutDashboard },
    { id: 'dpt', label: 'Manajemen DPT', icon: Users },
    { id: 'candidates', label: 'Kandidat Paslon', icon: UserCheck },
    { id: 'staff', label: 'Akun Panitia', icon: UserCog },
    { id: 'settings', label: 'Pengaturan', icon: Settings },
    { id: 'school_pro', label: 'Mode Pro', icon: Crown },
    { id: 'school_chat', label: 'Hubungi Master Admin', icon: MessageSquare },
  ];

  const allowedOrder = getAllowedAdminTabs(currentAdmin.role);
  const visibleNavItems = allowedOrder
    .map((tabId) => navItems.find((item) => item.id === tabId))
    .filter((item): item is { id: AdminTab; label: string; icon: typeof LayoutDashboard } =>
      Boolean(item)
    );

  const triggerUpgrade = (featureName: string, description: string) => {
    if (onRequestProUpgrade) {
      onRequestProUpgrade(
        featureName,
        description,
        isSuperAdmin ? () => setActiveTab('school_pro') : undefined
      );
      return;
    }
    onNotify('info', featureName, description);
  };

  const handleOpenPdfPreview = () => {
    if (!isMasterAdmin && !effectiveEntitlements.canDownloadPdf) {
      triggerUpgrade(
        'Download Laporan PDF',
        'Pratinjau dan unduh laporan hasil pemilihan PDF hanya tersedia pada Mode Pro.'
      );
      return;
    }
    setShowPdfPreviewModal(true);
  };

  const handleLiveMonitorClick = () => {
    if (!isMasterAdmin && !effectiveEntitlements.canUseLiveMonitor) {
      triggerUpgrade(
        'Live Monitor Real-Time',
        'Fitur Live Monitor Quick Count Real-Time hanya tersedia pada Mode Pro.'
      );
      return;
    }
    onOpenLiveMonitor();
  };

  const handleToggleBellPopover = () => {
    const nextOpen = !showBellPopover;
    setShowBellPopover(nextOpen);
    if (nextOpen && isSuperAdmin && unreadSchoolProReceipts.length > 0) {
      void onMarkProNotificationsRead?.(activeSchoolId);
    }
  };

  const handleQuickDownloadReceipt = async (req: ProUpgradeRequest) => {
    if (downloadingReceiptId) return;
    setDownloadingReceiptId(req.id);
    try {
      const filename = await downloadProReceiptPdf({
        request: req,
        school: resolvedActiveSchool,
        masterSettings,
      });
      onNotify('success', 'Struk PDF Diunduh', `File ${filename} berhasil disimpan.`);
    } catch {
      onNotify('error', 'Gagal Mengunduh Struk', 'Terjadi kesalahan saat membuat struk PDF.');
    } finally {
      setDownloadingReceiptId(null);
    }
  };

  const handleConfirmDownloadPdf = async () => {
    if (isExportingPdf) return;
    setIsExportingPdf(true);
    try {
      const filename = await downloadElectionResultPdf(
        dbRef.current,
        `${currentAdmin.fullName} (${currentAdmin.role})`,
        effectiveSummary
      );
      onNotify('success', 'Laporan PDF Diunduh', `File ${filename} berhasil disimpan.`);
    } catch (err) {
      console.error(err);
      onNotify('error', 'Gagal Membuat PDF', 'Terjadi kesalahan saat menyusun laporan hasil pemilihan.');
    } finally {
      setIsExportingPdf(false);
    }
  };

  const activeBgAnimation = isMasterAdmin
    ? masterSettings.theme?.backgroundAnimation
    : db.settings.theme?.backgroundAnimation;

  return (
    <div className="relative h-screen overflow-hidden bg-[var(--app-bg)] flex flex-col lg:flex-row">
      <AnimatedBackground animation={activeBgAnimation} />
      {/* Sidebar Navigation (256px desktop — fixed while page scrolls) */}
      <aside className="relative z-10 lg:w-64 lg:h-full bg-[var(--app-primary)] text-white shrink-0 flex flex-col justify-between overflow-y-auto">
        <div>
          <div className="px-5 py-5 border-b border-white/10 flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-white p-1.5 flex items-center justify-center shrink-0 overflow-hidden shadow-xs">
              {sidebarLogoUrl && !sidebarLogoError ? (
                <img
                  src={sidebarLogoUrl}
                  alt={isMasterAdmin ? 'Logo Aplikasi' : `Logo ${db.settings.schoolName}`}
                  data-testid={isMasterAdmin ? 'master-sidebar-logo' : 'school-sidebar-logo'}
                  referrerPolicy="no-referrer"
                  onError={() => setSidebarLogoError(true)}
                  className="w-full h-full object-contain"
                />
              ) : (
                <ShieldCheck
                  className="w-6 h-6"
                  style={{ color: 'var(--app-primary, #0F1E3D)' }}
                  aria-hidden="true"
                />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-mono font-bold" style={{ color: 'var(--app-accent)' }}>
                {isMasterAdmin ? 'MASTER ADMIN' : 'PANEL SEKOLAH'}
              </p>
              <h1 className="text-sm font-extrabold tracking-tight mt-0.5 leading-snug truncate">
                E-VOTING OSIS
              </h1>
              <p className="text-xs text-slate-300 mt-0.5 truncate">
                {isMasterAdmin ? masterSettings.platformTitle : db.settings.schoolName}
              </p>
            </div>
          </div>

          <nav aria-label="Navigasi Panel Admin" className="p-3 flex lg:flex-col gap-1 overflow-x-auto">
            {visibleNavItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              const navBadge =
                item.id === 'master_pro' && pendingProRequests.length > 0
                  ? pendingProRequests.length
                  : item.id === 'school_pro' && unreadSchoolProReceipts.length > 0
                    ? unreadSchoolProReceipts.length
                    : (item.id === 'master_complaints' || item.id === 'school_chat') &&
                        unreadChatCount > 0
                      ? unreadChatCount
                      : 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  data-testid={`nav-tab-${item.id}`}
                  style={isActive ? { backgroundColor: 'var(--app-accent)' } : undefined}
                  className={`flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? 'text-slate-950 font-bold'
                      : 'text-slate-200 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {navBadge > 0 && (
                    <span className="inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-md bg-rose-600 text-white text-[11px] font-mono font-bold tabular-nums">
                      {navBadge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="hidden lg:block p-4 border-t border-white/10 space-y-3">
          {!isMasterAdmin && (
            <div className="px-2.5 py-2 rounded-xl bg-white/10 border border-white/10">
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-300">
                <Crown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {effectiveEntitlements.isDemo
                    ? 'Demo Pro Aktif'
                    : effectiveEntitlements.isPro
                      ? 'Mode Pro Aktif'
                      : 'Mode Reguler'}
                </span>
              </div>
              <p className="text-[11px] text-slate-300 mt-0.5 truncate">
                {effectiveEntitlements.isPro && effectiveEntitlements.remainingMs > 0
                  ? `Sisa ${formatRemainingDuration(effectiveEntitlements.remainingMs)}`
                  : effectiveEntitlements.isPro
                    ? 'Akses seluruh fitur terbuka'
                    : 'Maks. 36 DPT · 2 Paslon'}
              </p>
            </div>
          )}
          <div className="px-2">
            <p className="text-xs text-slate-400">Masuk sebagai</p>
            <p className="text-sm font-bold text-white truncate mt-0.5">{currentAdmin.fullName}</p>
            <p className="text-[11px] font-mono mt-0.5" style={{ color: 'var(--app-accent)' }}>
              {formatAdminRoleLabel(currentAdmin.role)}
            </p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            <span>Keluar Panel</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="relative z-10 flex-1 min-h-0 flex flex-col min-w-0">
        {/* Top Bar (Stationary Menu Bar) */}
        <header className="bg-white border-b border-slate-200 px-3 sm:px-8 h-16 flex items-center justify-between gap-2 sm:gap-4 shrink-0 z-20">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <ShieldCheck className="w-5 h-5 text-[var(--app-secondary)] shrink-0" aria-hidden="true" />
            <span className="text-sm font-bold text-slate-900 truncate">
              {visibleNavItems.find((i) => i.id === activeTab)?.label}
            </span>
            <span aria-hidden="true" className="text-slate-300 hidden sm:inline">
              ·
            </span>
            <span className="text-xs font-mono text-slate-500 hidden sm:inline">
              {formatAdminRoleLabel(currentAdmin.role)}
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {isMasterAdmin && (
              <button
                type="button"
                onClick={() => setActiveTab('sheets')}
                data-testid="admin-firebase-status-btn"
                className={`hidden md:inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                  quotaExceeded
                    ? 'border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900'
                    : syncStatus === 'error'
                      ? 'border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800'
                      : cloudSummary || syncStatus === 'synced' || syncStatus === 'syncing'
                        ? 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800'
                        : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
                }`}
              >
                {syncStatus === 'syncing' ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700" aria-hidden="true" />
                    <span>Menyinkronkan Firebase...</span>
                  </>
                ) : quotaExceeded ? (
                  <>
                    <Cloud className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />
                    <span>Kuota Firebase Penuh</span>
                  </>
                ) : syncStatus === 'error' ? (
                  <>
                    <Cloud className="w-3.5 h-3.5 text-rose-700" aria-hidden="true" />
                    <span>Sync Firebase Bermasalah</span>
                  </>
                ) : (
                  <>
                    <Cloud className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                    <span>
                      {cloudSummary || syncStatus === 'synced'
                        ? 'Firebase Realtime'
                        : 'Firebase Otomatis'}
                    </span>
                  </>
                )}
              </button>
            )}
            {(isSuperAdmin || isMasterAdmin) && onRefreshApp && (
              <button
                type="button"
                onClick={onRefreshApp}
                disabled={isRefreshingApp}
                aria-label="Muat ulang seluruh halaman aplikasi"
                title="Muat ulang halaman"
                data-testid="superadmin-refresh-btn"
                className="hidden sm:inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-60 text-slate-700 transition-colors shrink-0 cursor-pointer"
              >
                <RefreshCw
                  className={`w-4 h-4 ${isRefreshingApp ? 'animate-spin text-[var(--app-primary)]' : ''}`}
                  aria-hidden="true"
                />
              </button>
            )}

            {/* Header Mail Icon: Chatting Notification */}
            {(isMasterAdmin || isSuperAdmin) && (
              <button
                type="button"
                onClick={() => setActiveTab(isMasterAdmin ? 'master_complaints' : 'school_chat')}
                data-testid="header-chat-mail-btn"
                aria-label={isMasterAdmin ? 'Buka Pengaduan User' : 'Buka Hubungi Master Admin'}
                title={isMasterAdmin ? 'Pengaduan User (Pesan Masuk)' : 'Hubungi Master Admin'}
                className="relative inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 transition-colors shrink-0 cursor-pointer"
              >
                <Mail className="w-4 h-4" aria-hidden="true" />
                {unreadChatCount > 0 && (
                  <span
                    data-testid="header-chat-unread-badge"
                    className="absolute -top-1.5 -right-1.5 min-w-4 h-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-mono font-bold flex items-center justify-center tabular-nums shadow-xs"
                  >
                    {unreadChatCount > 9 ? '9+' : unreadChatCount}
                  </span>
                )}
              </button>
            )}

            {/* Header Bell Icon: Notifikasi Mode Pro */}
            {(isMasterAdmin || isSuperAdmin) && (
              <div ref={bellContainerRef} className="relative">
                <button
                  type="button"
                  onClick={handleToggleBellPopover}
                  data-testid="header-pro-bell-btn"
                  aria-expanded={showBellPopover}
                  aria-label="Notifikasi Mode Pro"
                  title="Notifikasi Mode Pro"
                  className="relative inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 transition-colors shrink-0 cursor-pointer"
                >
                  <Bell className="w-4 h-4" aria-hidden="true" />
                  {bellBadgeCount > 0 && (
                    <span
                      data-testid="header-pro-bell-badge"
                      className="absolute -top-1.5 -right-1.5 min-w-4 h-4 px-1 rounded-full bg-amber-500 text-slate-950 text-[10px] font-mono font-extrabold flex items-center justify-center tabular-nums shadow-xs"
                    >
                      {bellBadgeCount > 9 ? '9+' : bellBadgeCount}
                    </span>
                  )}
                </button>

                {showBellPopover && (
                  <div
                    data-testid="header-pro-bell-popover"
                    role="dialog"
                    aria-label="Daftar Notifikasi Mode Pro"
                    className="absolute right-0 mt-2 w-80 sm:w-96 bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden z-40"
                  >
                    <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Crown className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
                        <span className="text-xs font-extrabold text-slate-900 truncate">
                          {isMasterAdmin ? 'Permohonan Mode Pro' : 'Notifikasi Mode Pro'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowBellPopover(false)}
                        aria-label="Tutup notifikasi"
                        className="p-1 rounded-lg hover:bg-slate-200 text-slate-500 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                      {isMasterAdmin ? (
                        pendingProRequests.length === 0 ? (
                          <div className="px-4 py-6 text-center text-xs text-slate-500">
                            Belum ada permohonan Mode Pro yang menunggu verifikasi.
                          </div>
                        ) : (
                          pendingProRequests.map((req) => (
                            <div key={req.id} className="px-4 py-3 hover:bg-slate-50 space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold text-slate-900 truncate">
                                  {req.schoolName}
                                </span>
                                <span className="text-[11px] font-mono text-amber-700 font-bold shrink-0">
                                  Menunggu
                                </span>
                              </div>
                              <p className="text-xs text-slate-600">
                                Paket: <strong>{req.packageName}</strong> · Pengirim: {req.senderName}
                              </p>
                              <button
                                type="button"
                                onClick={() => {
                                  setShowBellPopover(false);
                                  setActiveTab('master_pro');
                                }}
                                className="inline-flex items-center gap-1 text-[11px] font-bold text-[var(--app-primary)] hover:underline cursor-pointer"
                              >
                                <span>Tinjau &amp; Verifikasi</span>
                              </button>
                            </div>
                          ))
                        )
                      ) : (
                        <>
                          {demoAvailableNotice && (
                            <div className="px-4 py-3 bg-amber-50/70 space-y-1.5">
                              <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                                <Sparkles className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />
                                <span>Demo Gratis Mode Pro (2 Hari) Tersedia</span>
                              </div>
                              <p className="text-xs text-amber-800 leading-relaxed">
                                Klaim uji coba gratis Mode Pro 2 hari penuh di menu Mode Pro.
                              </p>
                            </div>
                          )}

                          {schoolProRequests.length === 0 && !demoAvailableNotice ? (
                            <div className="px-4 py-6 text-center text-xs text-slate-500">
                              Belum ada notifikasi verifikasi Mode Pro.
                            </div>
                          ) : (
                            schoolProRequests.slice(0, 6).map((req) => (
                              <div key={req.id} className="px-4 py-3 space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-900 truncate">
                                    {req.status === 'approved' ? (
                                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                                    ) : req.status === 'rejected' ? (
                                      <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" aria-hidden="true" />
                                    ) : null}
                                    <span>{req.packageName}</span>
                                  </span>
                                  <span
                                    className={`text-[11px] font-bold shrink-0 ${
                                      req.status === 'approved'
                                        ? 'text-emerald-700'
                                        : req.status === 'rejected'
                                          ? 'text-rose-700'
                                          : 'text-amber-700'
                                    }`}
                                  >
                                    {req.status === 'approved'
                                      ? 'Disetujui'
                                      : req.status === 'rejected'
                                        ? 'Ditolak'
                                        : 'Diproses'}
                                  </span>
                                </div>

                                {req.status === 'approved' && (
                                  <div className="flex items-center justify-between gap-2 pt-0.5">
                                    <span className="text-[11px] font-mono text-slate-500 truncate">
                                      No. Struk: {req.receiptCode || req.id}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleQuickDownloadReceipt(req)}
                                      disabled={downloadingReceiptId === req.id}
                                      data-testid={`bell-download-receipt-${req.id}`}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold whitespace-nowrap shrink-0 cursor-pointer"
                                    >
                                      {downloadingReceiptId === req.id ? (
                                        <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                      ) : (
                                        <Download className="w-3 h-3" aria-hidden="true" />
                                      )}
                                      <span>Struk PDF</span>
                                    </button>
                                  </div>
                                )}

                                {req.status === 'rejected' && req.rejectionReason && (
                                  <p className="text-[11px] text-rose-700">
                                    Alasan: {req.rejectionReason}
                                  </p>
                                )}
                              </div>
                            ))
                          )}
                        </>
                      )}
                    </div>

                    <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setShowBellPopover(false);
                          setActiveTab(isMasterAdmin ? 'master_pro' : 'school_pro');
                        }}
                        className="text-xs font-bold text-[var(--app-primary)] hover:underline cursor-pointer"
                      >
                        Buka Menu Mode Pro &rarr;
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={handleOpenPdfPreview}
              data-testid="header-pdf-preview-btn"
              className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
            >
              {!isMasterAdmin && !effectiveEntitlements.canDownloadPdf ? (
                <Lock className="w-3.5 h-3.5 text-amber-600" aria-hidden="true" />
              ) : (
                <FileDown className="w-4 h-4 text-rose-600" aria-hidden="true" />
              )}
              <span>Unduh Hasil PDF</span>
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              data-testid="projector-toggle-btn"
              aria-pressed={isFullscreen}
              aria-label={isFullscreen ? 'Keluar layar penuh' : 'Mode layar penuh proyektor'}
              className={`hidden sm:inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                isFullscreen
                  ? 'border-amber-400 bg-amber-50 hover:bg-amber-100 text-amber-950'
                  : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
              }`}
            >
              {isFullscreen ? (
                <>
                  <Minimize2 className="w-4 h-4 text-amber-700" aria-hidden="true" />
                  <span>Normal</span>
                </>
              ) : (
                <>
                  <Maximize2 className="w-4 h-4 text-[var(--app-secondary)]" aria-hidden="true" />
                  <span>Proyektor</span>
                </>
              )}
            </button>

            {!isMasterAdmin && onOpenVoterPortal && (
              <button
                type="button"
                onClick={onOpenVoterPortal}
                data-testid="admin-back-to-voter-portal-btn"
                aria-label="Kembali ke Portal Pemilih"
                title="Portal Pemilih"
                className="inline-flex items-center justify-center gap-1.5 w-8 h-8 sm:w-auto sm:h-auto sm:px-3.5 sm:py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
              >
                <Vote className="w-4 h-4 text-[var(--app-secondary)]" aria-hidden="true" />
                <span className="hidden md:inline">Portal Pemilih</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleLiveMonitorClick}
              data-testid="header-live-monitor-btn"
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-lg bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] text-white text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
            >
              {!isMasterAdmin && !effectiveEntitlements.canUseLiveMonitor ? (
                <Lock className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
              ) : (
                <BarChart3 className="w-4 h-4" style={{ color: 'var(--app-accent)' }} aria-hidden="true" />
              )}
              <span className="sm:hidden">Monitor</span>
              <span className="hidden sm:inline">Live Monitor</span>
            </button>

            <button
              type="button"
              onClick={onLogout}
              aria-label="Keluar Panel Admin"
              title="Keluar Panel Admin"
              className="lg:hidden inline-flex items-center justify-center gap-1.5 w-8 h-8 sm:w-auto sm:h-auto sm:px-3 sm:py-2 rounded-lg border border-slate-300 text-slate-700 text-xs font-bold cursor-pointer"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Keluar</span>
            </button>
          </div>
        </header>

        {/* Active Tab Content (Scrollable Body Only) */}
        <div ref={scrollerRef} data-page-scroller="true" className="flex-1 min-h-0 overflow-y-auto">
          <main className="p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'overview' && (
            <div className="space-y-6">
              {/* Bilah Download Hasil Pemilihan (PDF) — Accessible to both SuperAdmin & Admin */}
              <section
                aria-label="Download Laporan Hasil Pemilihan PDF"
                className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs"
              >
                <div className="flex items-start gap-3.5 min-w-0">
                  <div className="w-11 h-11 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center shrink-0">
                    <FileDown className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-base font-extrabold text-slate-900">
                      Download Laporan Hasil Pemilihan (PDF)
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      Pratinjau &amp; unduh rekapitulasi resmi perolehan suara pasangan calon,
                      partisipasi Siswa serta Guru &amp; Tendik dalam format PDF siap cetak.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleOpenPdfPreview}
                  data-testid="overview-pdf-preview-btn"
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] text-white text-sm font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {!isMasterAdmin && !effectiveEntitlements.canDownloadPdf ? (
                    <Lock className="w-4 h-4 text-amber-300" aria-hidden="true" />
                  ) : (
                    <FileDown className="w-4 h-4" style={{ color: 'var(--app-accent)' }} aria-hidden="true" />
                  )}
                  <span>
                    {!isMasterAdmin && !effectiveEntitlements.canDownloadPdf
                      ? 'Pratinjau & Download PDF (Mode Pro)'
                      : 'Pratinjau & Download (PDF)'}
                  </span>
                </button>
              </section>

              {/* 4 KPI Summary Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-2xl p-5">
                  <p className="text-xs font-semibold text-slate-500">Total DPT Terdaftar</p>
                  <p className="mt-2 text-3xl font-extrabold font-mono tabular-nums text-slate-900">
                    {stats.totalDpt}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">Pemilih berhak memilih</p>
                </div>

                <div className="bg-white border border-slate-200 rounded-2xl p-5">
                  <p className="text-xs font-semibold text-slate-500">Total Suara Masuk</p>
                  <p className="mt-2 text-3xl font-extrabold font-mono tabular-nums text-emerald-600">
                    {stats.totalVoted}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">Sudah mencoblos</p>
                </div>

                <div className="bg-white border border-slate-200 rounded-2xl p-5">
                  <p className="text-xs font-semibold text-slate-500">Total Belum Memilih</p>
                  <p className="mt-2 text-3xl font-extrabold font-mono tabular-nums text-amber-600">
                    {stats.totalNotVoted}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">Belum menggunakan suara</p>
                </div>

                <div className="bg-[var(--app-primary)] text-white rounded-2xl p-5">
                  <p className="text-xs font-semibold text-slate-300">Persentase Partisipasi</p>
                  <p
                    className="mt-2 text-3xl font-extrabold font-mono tabular-nums"
                    style={{ color: 'var(--app-accent)' }}
                  >
                    {stats.participationRate}%
                  </p>
                  <p className="text-xs text-slate-300 mt-1">
                    Bilik Suara: {db.settings.isBoothOpen ? 'Dibuka' : 'Ditutup'}
                  </p>
                </div>
              </div>

              {/* Participation per Grade + Quick Shortcuts */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-6">
                  <h2 className="text-base font-extrabold text-slate-900 mb-4">
                    Partisipasi Pemilih per Angkatan
                  </h2>
                  <div className="space-y-4">
                    {stats.gradeStats.map((g) => {
                      const unit = g.grade === 'DPTB' ? 'pemilih' : 'siswa';
                      return (
                        <div key={g.grade}>
                          <div className="flex items-center justify-between text-sm mb-1.5">
                            <span className="font-semibold text-slate-800">{g.label}</span>
                            <span className="font-mono text-xs font-bold text-slate-700 tabular-nums">
                              {g.voted}/{g.total} {unit} ({g.percentage}%)
                            </span>
                          </div>
                          <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-300 ${
                                g.grade === 'DPTB' ? 'bg-emerald-600' : 'bg-[var(--app-secondary)]'
                              }`}
                              style={{ width: `${Math.min(100, g.percentage)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-6 flex flex-col justify-between gap-4">
                  <div>
                    <h2 className="text-base font-extrabold text-slate-900">
                      Informasi Pemilihan Aktif
                    </h2>
                    <dl className="mt-4 space-y-3 text-sm">
                      <div className="flex justify-between gap-2 pb-2 border-b border-slate-100">
                        <dt className="text-slate-500">Sekolah</dt>
                        <dd className="font-semibold text-slate-900 text-right">
                          {db.settings.schoolName}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2 pb-2 border-b border-slate-100">
                        <dt className="text-slate-500">Tahun Ajaran</dt>
                        <dd className="font-mono font-semibold text-slate-900">
                          {db.settings.academicYear}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2 pb-2 border-b border-slate-100">
                        <dt className="text-slate-500">Jumlah Paslon</dt>
                        <dd className="font-mono font-semibold text-slate-900">
                          {db.candidates.length} Pasangan
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">Hak Akses Anda</dt>
                        <dd className="font-mono font-bold text-[var(--app-secondary)]">
                          {isSuperAdmin ? 'Admin Sekolah (Penuh)' : 'Panitia (Kelola DPT)'}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <button
                    type="button"
                    onClick={() => setActiveTab('dpt')}
                    className="w-full py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-900 text-xs font-bold transition-colors cursor-pointer"
                  >
                    Kelola Daftar Pemilih Tetap (DPT)
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'master_dashboard' && isMasterAdmin && (
            <MasterDashboardPanel
              schools={schools}
              activeSchoolId={activeSchoolId}
              masterEmail={currentAdmin.email || MASTER_ADMIN_EMAIL}
              platformLogoUrl={platformLogoUrl}
              onNavigateTab={(tab) => setActiveTab(tab)}
              onSwitchSchool={onSwitchSchool}
              onOpenSchoolWorkspace={(schoolId) => {
                onSwitchSchool(schoolId);
                setActiveTab('master_schools');
                setRequestedWorkspace({ schoolId, nonce: Date.now() });
              }}
            />
          )}

          {activeTab === 'master_schools' && isMasterAdmin && (
            <SchoolAccountManager
              schools={schools}
              activeSchoolId={activeSchoolId}
              activeSchoolDb={db}
              requestedWorkspace={requestedWorkspace}
              onChangeSchoolStatus={onChangeSchoolStatus}
              onDeleteSchool={onDeleteSchool}
              onSwitchSchool={onSwitchSchool}
              onOpenLiveMonitor={handleLiveMonitorClick}
              onOpenPdfPreview={handleOpenPdfPreview}
              onNavigateTab={(tab) => setActiveTab(tab)}
            />
          )}

          {activeTab === 'master_pro' && isMasterAdmin && (
            <MasterProPanel
              packages={proPackages}
              paymentMethods={proPaymentMethods}
              requests={proRequests}
              schools={schools}
              onSaveProConfig={async (params) => {
                await onSaveProConfig?.(params);
              }}
              onReviewRequest={async (params) => {
                await onReviewProRequest?.(params);
              }}
              onSetSchoolPlan={async (params) => {
                await onSetSchoolPlan?.(params);
              }}
              onNotify={onNotify}
            />
          )}

          {activeTab === 'master_complaints' && isMasterAdmin && (
            <SupportChatPanel
              mode="MASTER"
              activeSchool={resolvedActiveSchool}
              schools={schools}
              messages={supportMessages}
              senderName={currentAdmin.fullName}
              onSendMessage={async (params) => {
                if (!onSendChatMessage) return false;
                return onSendChatMessage(params);
              }}
              onMarkRead={(params) => {
                void onMarkChatRead?.(params);
              }}
            />
          )}

          {activeTab === 'master_settings' && isMasterAdmin && (
            <MasterSettingsPanel
              settings={masterSettings}
              masterEmail={currentAdmin.email || MASTER_ADMIN_EMAIL}
              schools={schools}
              activeSchoolId={activeSchoolId}
              onSaveMasterSettings={onSaveMasterSettings}
              onSwitchSchool={onSwitchSchool}
              onNotify={onNotify}
            />
          )}

          {activeTab === 'dpt' && canAccessAdminTab(currentAdmin.role, 'dpt') && (
            <DptManager
              voters={db.voters}
              candidates={db.candidates}
              settings={db.settings}
              isSuperAdmin={canEditDptAdmin}
              entitlements={isMasterAdmin ? undefined : effectiveEntitlements}
              onRequestProUpgrade={(featureName, description) =>
                triggerUpgrade(featureName, description)
              }
              onSaveVoters={onUpdateVoters}
              onImportCsvVoters={onImportCsvVoters}
              onEditVoter={onEditVoter}
              onOpenGoogleSheets={
                canAccessAdminTab(currentAdmin.role, 'sheets')
                  ? () => setActiveTab('sheets')
                  : undefined
              }
              onNotify={onNotify}
            />
          )}

          {activeTab === 'sheets' && isMasterAdmin && (
            <GoogleSheetsSyncPanel
              db={db}
              onUpdateVoters={onUpdateVoters}
              onRestoreFromCloud={onRestoreFromCloud}
              onNotify={onNotify}
            />
          )}

          {activeTab === 'gas' && isMasterAdmin && (
            <GoogleAppsScriptPanel
              db={db}
              onRestoreFromGas={onRestoreFromCloud}
              onNotify={onNotify}
            />
          )}

          {activeTab === 'candidates' && isSuperAdmin && (
            <CandidateManager
              candidates={db.candidates}
              entitlements={effectiveEntitlements}
              onRequestProUpgrade={(featureName, description) =>
                triggerUpgrade(featureName, description)
              }
              onSaveCandidates={onUpdateCandidates}
              onNotify={onNotify}
            />
          )}

          {activeTab === 'staff' && isSuperAdmin && (
            <StaffManager
              admins={schoolPanitiaAdmins}
              currentAdminId={currentAdmin.id}
              schoolName={db.settings.schoolName}
              electionTitle={db.settings.electionTitle}
              onSaveAdmins={onUpdateAdmins}
              onNotify={onNotify}
            />
          )}

          {activeTab === 'settings' && isSuperAdmin && (
            <ElectionSettingsPanel
              settings={db.settings}
              entitlements={effectiveEntitlements}
              masterSettings={masterSettings}
              onOpenProMenu={() => setActiveTab('school_pro')}
              onSaveSettings={onUpdateSettings}
              onResetElection={onResetElection}
              onNotify={onNotify}
            />
          )}

          {activeTab === 'school_pro' && isSuperAdmin && (
            <SchoolProPanel
              school={resolvedActiveSchool}
              masterSettings={masterSettings}
              packages={proPackages}
              paymentMethods={proPaymentMethods}
              requests={schoolProRequests}
              requesterName={currentAdmin.fullName}
              requesterUsername={currentAdmin.username}
              onClaimDemo={async () => {
                await onClaimProDemo?.();
              }}
              onSubmitProRequest={async (payload) => {
                if (!onSubmitProRequest) return false;
                return onSubmitProRequest(payload);
              }}
              onMarkNotificationsRead={() => {
                void onMarkProNotificationsRead?.(activeSchoolId);
              }}
              onNotify={onNotify}
            />
          )}

          {activeTab === 'school_chat' && isSuperAdmin && (
            <SupportChatPanel
              mode="SCHOOL"
              activeSchool={resolvedActiveSchool}
              schools={schools}
              messages={supportMessages}
              senderName={currentAdmin.fullName}
              onSendMessage={async (params) => {
                if (!onSendChatMessage) return false;
                return onSendChatMessage(params);
              }}
              onMarkRead={(params) => {
                void onMarkChatRead?.(params);
              }}
            />
          )}

          {activeTab === 'audit' && isMasterAdmin && <AuditLogPanel logs={db.auditLogs} />}
          </main>
        </div>
      </div>

      {showPdfPreviewModal && (
        <PdfReportPreviewModal
          db={db}
          summaryOverride={effectiveSummary}
          exportedBy={`${currentAdmin.fullName} (${currentAdmin.role})`}
          isExportingPdf={isExportingPdf}
          onConfirmDownload={handleConfirmDownloadPdf}
          onClose={() => setShowPdfPreviewModal(false)}
        />
      )}
    </div>
  );
}
