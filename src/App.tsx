import { useCallback, useEffect, useRef, useState } from 'react';
import { AdminLoginPage, type AdminLoginInitialMode } from './components/AdminLoginPage';
import { AdminPanel } from './components/AdminPanel';
import { FirestoreErrorBoundary } from './components/FirestoreErrorBoundary';
import { LiveMonitor } from './components/LiveMonitor';
import { LoadingOverlay } from './components/LoadingOverlay';
import { LoginPortal } from './components/LoginPortal';
import { ScrollToTopButton } from './components/ScrollToTopButton';
import { SplashIntro } from './components/SplashIntro';
import { ToastContainer } from './components/ToastContainer';
import { VoterPortal } from './components/VoterPortal';
import { ProDemoOfferModal } from './components/admin/ProDemoOfferModal';
import { ProUpgradeModal } from './components/admin/ProUpgradeModal';
import { FirebaseProvider, useFirebaseAuth } from './context/FirebaseContext';
import { SEED_TIMESTAMP } from './data/seedData';
import {
  CLIENT_DEVICE_SESSION_ID,
  ensureCloudRelayPlatformInitialized,
  ensureCloudRelayWorkspaceInitialized,
  mutateCloudRelayPlatform,
  mutateCloudRelayWorkspace,
  publishHybridSyncSignal,
  SHARED_WORKSPACE_OWNER_ID,
  subscribeCloudRelayPlatform,
  subscribeCloudRelayWorkspace,
  subscribeHybridSyncSignal,
  type CloudRelayPlatformData,
  type CloudRelayWorkspaceData,
} from './services/firebaseClient';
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
  ToastMessage,
  VoteReceipt,
  Voter,
} from './types/evoting';
import {
  addAuditLog,
  applyVoterEditInState,
  castVoteInState,
  generateId,
  isAdditionalVoter,
  resetElectionData,
  type AdminPanelTab,
  type VoterEditPayload,
} from './utils/electionLogic';
import {
  formatFirestoreErrorMessage,
  isFirestoreQuotaError,
} from './utils/firebaseSyncLogic';
import {
  gasPullState,
  gasPushState,
  loadGasConfig,
  saveGasConfig,
  type GasConfig,
} from './utils/gasClient';
import { isValidGasWebAppUrl } from './utils/gasGenerator';
import {
  mergeHybridDeltaIntoDb,
  mergeProPackagesDelta,
  mergeProPaymentMethodsDelta,
  mergeProRequestsDelta,
  mergeSchoolsDelta,
  mergeSupportMessagesDelta,
  shouldPullFromSignal,
} from './utils/hybridSyncLogic';
import {
  CANONICAL_DEFAULT_SCHOOL_ID,
  canSchoolLogin,
  createInitialSchoolDatabase,
  DEFAULT_SCHOOL_LOGO,
  filterPanitiaForSchoolAdmin,
  isMasterAdminUser,
  MASTER_ADMIN_EMAIL,
  mergeSchoolRegistries,
  resolvePlatformLogoUrl,
  transitionSchoolStatus,
  verifySchoolPanelPassword,
} from './utils/schoolRegistry';
import { DEFAULT_GAS_WEB_APP_URL } from './utils/startupSyncConfig';
import {
  apiAdminQrLogin,
  apiCastVote,
  apiClaimProDemo,
  apiDeleteSchool,
  apiDismissProDemo,
  apiEditVoter,
  apiExpireProToReguler,
  apiFetchHybridSync,
  apiFetchLatestState,
  apiLogAdminLogin,
  apiLookupVoter,
  apiMarkChatRead,
  apiMarkProNotificationsRead,
  apiRegisterSchool,
  apiResetElection,
  apiRestoreDatabase,
  apiReviewProRequest,
  apiSchoolLogin,
  apiSendChatMessage,
  apiSetSchoolPlan,
  apiSubmitProRequest,
  apiToggleSecretMode,
  apiUpdateAdmins,
  apiUpdateCandidates,
  apiUpdateMasterSettings,
  apiUpdateSchoolStatus,
  apiUpdateSettings,
  apiUpdateVoters,
  ACTIVE_SCHOOL_ID_KEY,
  apiUpsertProConfig,
  clearAdminSession,
  getSchoolStorageKey,
  hasExpressBackend,
  initServerSync,
  isLocalSyncMutationInFlight,
  loadActiveSchoolId,
  loadAdminSession,
  loadDatabase,
  loadMasterPlatformSettings,
  loadProPackagesCache,
  loadProPaymentMethodsCache,
  loadProRequestsCache,
  loadSchoolsRegistry,
  loadSupportMessagesCache,
  normalizeDatabase,
  probeServerBackend,
  saveActiveSchoolId,
  saveAdminSession,
  saveDatabase,
  saveMasterPlatformSettings,
  saveProPackagesCache,
  saveProPaymentMethodsCache,
  saveProRequestsCache,
  saveSchoolsRegistry,
  saveSupportMessagesCache,
  SCHOOL_REGISTRY_EVENT,
  subscribeDatabaseChanges,
  type HybridSyncResponse,
} from './utils/storage';
import {
  createOfflineReceipt,
  enqueuePendingOfflineVote,
  filterOfflineVotesBySchool,
  hasVoterPendingOfflineVote,
  isOfflineOrNetworkFailure,
  isOfflineVoteCompleted,
  loadPendingOfflineVotes,
  reconcilePendingVotesIntoDb,
  savePendingOfflineVotes,
  subscribeOfflineVoteQueue,
  type PendingOfflineVote,
} from './utils/offlineVoteQueue';
import {
  clearPersistedAdminTab,
  loadProjectorMode,
  savePersistedPublicMonitor,
  shouldSkipSplashForProjector,
} from './utils/projectorMode';
import {
  activatePaidProInSchool,
  activateProDemoInSchool,
  checkAndApplyProExpiration,
  dismissProDemoInSchool,
  enforceRegulerElectionSettings,
  getSchoolEntitlements,
  resolveEffectiveSchoolBranding,
  shouldPromptProDemo,
  validateCandidateUpdateEntitlement,
  validateVoterUpdateEntitlement,
} from './utils/subscriptionLogic';
import {
  applyVoteDeltaToCloudSummary,
  buildOptimisticCloudSummary,
  mergeSummaryIntoDb,
  resolveEffectiveSummaryOverride,
  resolveGasSyncAction,
} from './utils/syncArbitration';
import { applyThemeToDocument, DEFAULT_THEME, resolveTheme } from './utils/theme';
import {
  buildWelcomeVoiceText,
  prefetchMaleVoice,
  speakMaleVoice,
} from './utils/voiceNarrator';

type ActiveView = 'LOGIN' | 'ADMIN_LOGIN' | 'VOTER' | 'ADMIN' | 'MONITOR';
type BackendSyncMode = 'checking' | 'cloud_sql' | 'firestore_relay';

interface TransitionOverlayState {
  label: string;
  eyebrow: string;
  subtitle: string;
  schoolName: string;
  logoUrl?: string;
  isPlatformContext: boolean;
  durationMs: number;
}

export default function App() {
  return (
    <FirestoreErrorBoundary>
      <FirebaseProvider>
        <AppContent />
      </FirebaseProvider>
    </FirestoreErrorBoundary>
  );
}

function AppContent() {
  const [initialAdminSession] = useState(() => loadAdminSession());
  const [activeSchoolId, setActiveSchoolId] = useState<string>(
    () => initialAdminSession?.schoolId || loadActiveSchoolId()
  );
  const [schools, setSchools] = useState<SchoolAccount[]>(() => loadSchoolsRegistry());
  const [masterSettings, setMasterSettings] = useState<MasterPlatformSettings>(() =>
    loadMasterPlatformSettings()
  );
  const [adminLoginInitialMode, setAdminLoginInitialMode] =
    useState<AdminLoginInitialMode>('LOGIN');
  const [db, setDb] = useState<DatabaseState>(() =>
    loadDatabase(initialAdminSession?.schoolId || loadActiveSchoolId())
  );
  const [showIntro, setShowIntro] = useState(
    () =>
      typeof window !== 'undefined' &&
      !shouldSkipSplashForProjector(
        window.location.search,
        Boolean(initialAdminSession) && loadProjectorMode()
      )
  );
  const [view, setView] = useState<ActiveView>(() =>
    initialAdminSession ? initialAdminSession.view : 'ADMIN_LOGIN'
  );
  const [previousViewBeforeMonitor, setPreviousViewBeforeMonitor] = useState<ActiveView>(() =>
    initialAdminSession?.previousViewBeforeMonitor || 'ADMIN_LOGIN'
  );
  const [activeVoterId, setActiveVoterId] = useState<string | null>(null);
  const [activeVoterSnapshot, setActiveVoterSnapshot] = useState<Voter | null>(null);
  const [activeAdminId, setActiveAdminId] = useState<string | null>(() =>
    initialAdminSession ? initialAdminSession.adminId : null
  );
  const [adminSnapshot, setAdminSnapshot] = useState<AdminUser | null>(() =>
    initialAdminSession ? initialAdminSession.adminSnapshot : null
  );
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [transitionOverlay, setTransitionOverlay] = useState<TransitionOverlayState | null>(null);
  const transitionTimerRef = useRef<number | null>(null);
  const [isRefreshingApp, setIsRefreshingApp] = useState(false);
  const refreshTimerRef = useRef<number | null>(null);
  const [localMutationCounter, setLocalMutationCounter] = useState(0);
  const [immediateGasPushCounter, setImmediateGasPushCounter] = useState(0);
  const [pendingOfflineVotes, setPendingOfflineVotes] = useState<PendingOfflineVote[]>(() =>
    loadPendingOfflineVotes()
  );
  const [proPackages, setProPackages] = useState<ProPackage[]>(() => loadProPackagesCache());
  const [proPaymentMethods, setProPaymentMethods] = useState<ProPaymentMethod[]>(() =>
    loadProPaymentMethodsCache()
  );
  const [proRequests, setProRequests] = useState<ProUpgradeRequest[]>(() => loadProRequestsCache());
  const [supportMessages, setSupportMessages] = useState<SupportChatMessage[]>(() =>
    loadSupportMessagesCache()
  );
  const [proUpgradePrompt, setProUpgradePrompt] = useState<{
    isOpen: boolean;
    featureName: string;
    description: string;
    customOpenPro?: () => void;
  } | null>(null);
  const [externalAdminTabRequest, setExternalAdminTabRequest] = useState<{
    tab: AdminPanelTab;
    nonce: number;
  } | null>(null);

  const {
    user,
    authReady,
    autoSyncEnabled,
    setSyncStatus,
    setLastCloudSyncAt,
    setSyncError,
    quotaExceeded,
    setQuotaExceeded,
    cloudSummary,
    setCloudSummary,
    signOutGoogle,
  } = useFirebaseAuth();

  const activeSchoolIdRef = useRef(activeSchoolId);
  activeSchoolIdRef.current = activeSchoolId;
  const dbRef = useRef(db);
  dbRef.current = db;
  const userRef = useRef(user);
  userRef.current = user;
  const cloudSummaryRef = useRef(cloudSummary);
  cloudSummaryRef.current = cloudSummary;
  const quotaExceededRef = useRef(quotaExceeded);
  quotaExceededRef.current = quotaExceeded;
  const pendingOfflineVotesRef = useRef(pendingOfflineVotes);
  pendingOfflineVotesRef.current = pendingOfflineVotes;
  const flushingQueueRef = useRef<boolean>(false);
  const [backendMode, setBackendMode] = useState<BackendSyncMode>(() =>
    hasExpressBackend() ? 'cloud_sql' : 'checking'
  );
  const backendModeRef = useRef<BackendSyncMode>(backendMode);
  backendModeRef.current = backendMode;
  const ensuringRelayWorkspaceRef = useRef<string | null>(null);
  const pendingRemotePullRef = useRef<boolean>(false);
  const lastHybridSyncTimeRef = useRef<string | null>(null);
  const lastPulledSignalMsRef = useRef<number>(0);
  const syncInFlightRef = useRef<boolean>(false);
  const quotaNotifiedRef = useRef<boolean>(false);
  const activeAdminRoleRef = useRef<string | null>(
    initialAdminSession ? initialAdminSession.adminSnapshot.role : null
  );
  activeAdminRoleRef.current = activeAdminId
    ? (db.admins.find((a) => a.id === activeAdminId) || adminSnapshot)?.role || null
    : null;

  const notify = useCallback(
    (type: 'success' | 'error' | 'info', title: string, description?: string) => {
      const id = generateId('toast');
      setToasts((prev) => [...prev.slice(-1), { id, type, title, description }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3200);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  useEffect(() => {
    if (!quotaExceeded) {
      quotaNotifiedRef.current = false;
    }
  }, [quotaExceeded]);

  const handleCloudSyncFailure = useCallback(
    (err: unknown) => {
      const readable = formatFirestoreErrorMessage(err);
      setSyncStatus('error');
      setSyncError(readable);
      if (isFirestoreQuotaError(err)) {
        setQuotaExceeded(true);
        if (!quotaNotifiedRef.current) {
          quotaNotifiedRef.current = true;
          notifyRef.current(
            'error',
            'Kuota Harian Firestore Penuh',
            'Auto-Sync Firebase dijeda sementara hingga kuota reset besok. Data tetap tersimpan aman di server & lokal.'
          );
        }
      }
    },
    [setQuotaExceeded, setSyncError, setSyncStatus]
  );

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    savePersistedPublicMonitor(view === 'MONITOR');
  }, [view]);

  // Subscribe to LocalStorage changes, offline queue updates, school registry, AND cross-device server SSE/polling
  useEffect(() => {
    const schoolId = activeSchoolId;
    const unsubQueue = subscribeOfflineVoteQueue((nextQueue) => {
      setPendingOfflineVotes(nextQueue);
    });
    const unsubStorage = subscribeDatabaseChanges((nextDb) => {
      setDb(
        reconcilePendingVotesIntoDb(
          nextDb,
          filterOfflineVotesBySchool(loadPendingOfflineVotes(), schoolId)
        )
      );
    }, schoolId);
    const unsubServer = initServerSync((remoteDb) => {
      setDb(
        reconcilePendingVotesIntoDb(
          remoteDb,
          filterOfflineVotesBySchool(loadPendingOfflineVotes(), schoolId)
        )
      );
    }, schoolId);

    const handleRegistryEvent = (e: Event) => {
      const custom = e as CustomEvent<SchoolAccount[]>;
      setSchools(custom.detail || loadSchoolsRegistry());
    };
    window.addEventListener(SCHOOL_REGISTRY_EVENT, handleRegistryEvent);

    return () => {
      unsubQueue();
      unsubStorage();
      unsubServer();
      window.removeEventListener(SCHOOL_REGISTRY_EVENT, handleRegistryEvent);
    };
  }, [activeSchoolId]);

  const activeRole = activeAdminId
    ? (db.admins.find((a) => a.id === activeAdminId) || adminSnapshot)?.role
    : undefined;

  const applyHybridSyncPayload = useCallback(
    (payload: HybridSyncResponse | null | undefined, requestedSchoolId: string) => {
      if (!payload || !payload.ok) return;
      if (payload.schoolId && payload.schoolId !== requestedSchoolId) return;

      if (payload.masterSettings) {
        const currentLocal = loadMasterPlatformSettings();
        const localTs = Date.parse(currentLocal.updatedAt || '') || 0;
        const remoteTs = Date.parse(payload.masterSettings.updatedAt || '') || 0;
        if (remoteTs >= localTs || localTs === 0) {
          setMasterSettings(saveMasterPlatformSettings(payload.masterSettings));
        }
      }

      let nextSyncedSchools: SchoolAccount[] | null = null;
      if (payload.fullSync && Array.isArray(payload.schools)) {
        const localBefore = loadSchoolsRegistry();
        const serverIds = new Set(payload.schools.map((s) => s.id));
        const preservedLocal = localBefore.filter((s) => serverIds.has(s.id));
        const syncedSchools = saveSchoolsRegistry(
          mergeSchoolRegistries(preservedLocal, payload.schools)
        );
        setSchools(syncedSchools);
        nextSyncedSchools = syncedSchools;
      } else if (
        (payload.schools && payload.schools.length > 0) ||
        (payload.deletedSchoolIds && payload.deletedSchoolIds.length > 0)
      ) {
        const mergedSchools = saveSchoolsRegistry(
          mergeSchoolsDelta(
            loadSchoolsRegistry(),
            payload.schools || [],
            payload.deletedSchoolIds || []
          )
        );
        setSchools(mergedSchools);
        nextSyncedSchools = mergedSchools;
      }

      if (
        nextSyncedSchools &&
        nextSyncedSchools.length > 0 &&
        !nextSyncedSchools.some((s) => s.id === activeSchoolIdRef.current) &&
        (!activeAdminRoleRef.current || activeAdminRoleRef.current === 'MASTER_ADMIN')
      ) {
        const fallback =
          nextSyncedSchools.find((s) => s.status === 'verified') || nextSyncedSchools[0];
        if (fallback && fallback.id !== activeSchoolIdRef.current) {
          const cleanFallback = saveActiveSchoolId(fallback.id);
          lastHybridSyncTimeRef.current = null;
          setActiveVoterId(null);
          setActiveVoterSnapshot(null);
          setCloudSummary(null);
          setDb(loadDatabase(cleanFallback));
          setActiveSchoolId(cleanFallback);
          return;
        }
      }

      if (
        (payload.proPackages && payload.proPackages.length > 0) ||
        (payload.deletedProPackageIds && payload.deletedProPackageIds.length > 0)
      ) {
        const mergedPkgs = saveProPackagesCache(
          mergeProPackagesDelta(
            loadProPackagesCache(),
            payload.proPackages || [],
            payload.deletedProPackageIds || []
          )
        );
        setProPackages(mergedPkgs);
      }

      if (
        (payload.proPaymentMethods && payload.proPaymentMethods.length > 0) ||
        (payload.deletedProPaymentMethodIds && payload.deletedProPaymentMethodIds.length > 0)
      ) {
        const mergedMethods = saveProPaymentMethodsCache(
          mergeProPaymentMethodsDelta(
            loadProPaymentMethodsCache(),
            payload.proPaymentMethods || [],
            payload.deletedProPaymentMethodIds || []
          )
        );
        setProPaymentMethods(mergedMethods);
      }

      if (payload.proRequests && payload.proRequests.length > 0) {
        const mergedReqs = saveProRequestsCache(
          mergeProRequestsDelta(loadProRequestsCache(), payload.proRequests)
        );
        setProRequests(mergedReqs);
      }

      if (payload.supportMessages && payload.supportMessages.length > 0) {
        const mergedMsgs = saveSupportMessagesCache(
          mergeSupportMessagesDelta(loadSupportMessagesCache(), payload.supportMessages)
        );
        setSupportMessages(mergedMsgs);
      }

      const schoolQueue = filterOfflineVotesBySchool(
        loadPendingOfflineVotes(),
        requestedSchoolId
      );

      if (payload.fullSync && payload.db) {
        const normalized = reconcilePendingVotesIntoDb(
          normalizeDatabase(payload.db, requestedSchoolId),
          schoolQueue
        );
        const saved = saveDatabase(normalized, true, requestedSchoolId);
        if (requestedSchoolId === activeSchoolIdRef.current) {
          setDb(saved);
          setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
        }
      } else if (payload.delta) {
        const currentLocal = dbRef.current.schoolId === requestedSchoolId
          ? dbRef.current
          : loadDatabase(requestedSchoolId);
        const merged = mergeHybridDeltaIntoDb(currentLocal, payload.delta);
        const reconciled = reconcilePendingVotesIntoDb(merged, schoolQueue);
        if (JSON.stringify(reconciled) !== JSON.stringify(currentLocal)) {
          const saved = saveDatabase(reconciled, true, requestedSchoolId);
          if (requestedSchoolId === activeSchoolIdRef.current) {
            setDb(saved);
            setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
          }
        }
      }

      if (payload.syncTimestamp) {
        lastHybridSyncTimeRef.current = payload.syncTimestamp;
      }
      setLastCloudSyncAt(Date.now());
      setSyncStatus('synced');
      setSyncError(null);
    },
    [setCloudSummary, setLastCloudSyncAt, setSyncError, setSyncStatus]
  );

  const getPlatformFallbackSnapshot = useCallback(
    (): Omit<CloudRelayPlatformData, 'updatedBy' | 'updatedAtMs'> => ({
      masterSettings: loadMasterPlatformSettings(),
      schools: loadSchoolsRegistry(),
      proPackages: loadProPackagesCache(),
      proPaymentMethods: loadProPaymentMethodsCache(),
      proRequests: loadProRequestsCache(),
      supportMessages: loadSupportMessagesCache(),
    }),
    []
  );

  const applyRelayPlatformData = useCallback(
    (remote: CloudRelayPlatformData) => {
      if (remote.masterSettings) {
        const currentLocal = loadMasterPlatformSettings();
        const localTs = Date.parse(currentLocal.updatedAt || '') || 0;
        const remoteTs = Date.parse(remote.masterSettings.updatedAt || '') || 0;
        if (
          remoteTs >= localTs ||
          localTs === 0 ||
          (remote.updatedBy && remote.updatedBy !== CLIENT_DEVICE_SESSION_ID)
        ) {
          setMasterSettings(saveMasterPlatformSettings(remote.masterSettings));
        }
      }

      if (Array.isArray(remote.schools)) {
        const syncedSchools = saveSchoolsRegistry(remote.schools);
        setSchools(syncedSchools);

        if (
          syncedSchools.length > 0 &&
          !syncedSchools.some((s) => s.id === activeSchoolIdRef.current) &&
          (!activeAdminRoleRef.current || activeAdminRoleRef.current === 'MASTER_ADMIN')
        ) {
          const fallback =
            syncedSchools.find((s) => s.status === 'verified') || syncedSchools[0];
          if (fallback && fallback.id !== activeSchoolIdRef.current) {
            const cleanFallback = saveActiveSchoolId(fallback.id);
            lastHybridSyncTimeRef.current = null;
            setActiveVoterId(null);
            setActiveVoterSnapshot(null);
            setCloudSummary(null);
            setDb(loadDatabase(cleanFallback));
            setActiveSchoolId(cleanFallback);
          }
        }
      }

      if (Array.isArray(remote.proPackages) && remote.proPackages.length > 0) {
        setProPackages(saveProPackagesCache(remote.proPackages));
      }
      if (Array.isArray(remote.proPaymentMethods) && remote.proPaymentMethods.length > 0) {
        setProPaymentMethods(saveProPaymentMethodsCache(remote.proPaymentMethods));
      }
      if (Array.isArray(remote.proRequests)) {
        setProRequests(saveProRequestsCache(remote.proRequests));
      }
      if (Array.isArray(remote.supportMessages)) {
        setSupportMessages(saveSupportMessagesCache(remote.supportMessages));
      }

      setLastCloudSyncAt(Date.now());
      setSyncStatus('synced');
      setSyncError(null);
    },
    [setCloudSummary, setLastCloudSyncAt, setSyncError, setSyncStatus]
  );

  const applyRelayWorkspaceData = useCallback(
    (remoteWs: CloudRelayWorkspaceData, requestedSchoolId: string) => {
      const schoolQueue = filterOfflineVotesBySchool(
        loadPendingOfflineVotes(),
        requestedSchoolId
      );
      const remoteDb: DatabaseState = {
        schoolId: requestedSchoolId,
        settings: remoteWs.settings,
        admins: remoteWs.admins,
        candidates: remoteWs.candidates,
        voters: remoteWs.voters,
        auditLogs: remoteWs.auditLogs,
        lastUpdated: remoteWs.updatedAtMs || Date.now(),
      };
      const normalized = reconcilePendingVotesIntoDb(
        normalizeDatabase(remoteDb, requestedSchoolId),
        schoolQueue
      );
      const saved = saveDatabase(normalized, true, requestedSchoolId);
      if (requestedSchoolId === activeSchoolIdRef.current) {
        setDb(saved);
        setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
      }
      setLastCloudSyncAt(Date.now());
      setSyncStatus('synced');
      setSyncError(null);
    },
    [setCloudSummary, setLastCloudSyncAt, setSyncError, setSyncStatus]
  );

  const commitRelayPlatformUpdate = useCallback(
    async (
      updater: (
        current: Omit<CloudRelayPlatformData, 'updatedBy' | 'updatedAtMs'>
      ) => Omit<CloudRelayPlatformData, 'updatedBy' | 'updatedAtMs'> | null
    ): Promise<CloudRelayPlatformData | null> => {
      if (hasExpressBackend() || quotaExceededRef.current) return null;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
      try {
        setSyncStatus('syncing');
        const res = await mutateCloudRelayPlatform(getPlatformFallbackSnapshot(), updater);
        if (res) {
          applyRelayPlatformData(res);
        } else {
          setSyncStatus('synced');
        }
        return res;
      } catch (err) {
        handleCloudSyncFailure(err);
        return null;
      }
    },
    [applyRelayPlatformData, getPlatformFallbackSnapshot, handleCloudSyncFailure, setSyncStatus]
  );

  const commitRelayWorkspaceUpdate = useCallback(
    async (
      schoolId: string,
      fallbackDb: DatabaseState,
      updater: (current: DatabaseState) => DatabaseState | null
    ): Promise<CloudRelayWorkspaceData | null> => {
      if (hasExpressBackend() || quotaExceededRef.current) return null;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
      try {
        setSyncStatus('syncing');
        const res = await mutateCloudRelayWorkspace(schoolId, fallbackDb, updater);
        if (res) {
          applyRelayWorkspaceData(res, schoolId);
        } else {
          setSyncStatus('synced');
        }
        return res;
      } catch (err) {
        handleCloudSyncFailure(err);
        return null;
      }
    },
    [applyRelayWorkspaceData, handleCloudSyncFailure, setSyncStatus]
  );

  const emitHybridSignalAfterMutation = useCallback(
    async (_syncTimestamp?: string) => {
      if (!autoSyncEnabled || quotaExceededRef.current) return;
      try {
        await publishHybridSyncSignal(CLIENT_DEVICE_SESSION_ID);
        setLastCloudSyncAt(Date.now());
        setSyncStatus('synced');
        setSyncError(null);
      } catch (err) {
        handleCloudSyncFailure(err);
      }
    },
    [autoSyncEnabled, handleCloudSyncFailure, setLastCloudSyncAt, setSyncError, setSyncStatus]
  );

  const pullIncrementalHybridSync = useCallback(
    async (schoolId: string = activeSchoolIdRef.current) => {
      if (backendModeRef.current === 'firestore_relay') return;
      if (syncInFlightRef.current || isLocalSyncMutationInFlight()) {
        pendingRemotePullRef.current = true;
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      syncInFlightRef.current = true;
      try {
        const payload = await apiFetchHybridSync(schoolId, lastHybridSyncTimeRef.current);
        if (schoolId === activeSchoolIdRef.current) {
          applyHybridSyncPayload(payload, schoolId);
        }
      } finally {
        syncInFlightRef.current = false;
        if (pendingRemotePullRef.current) {
          pendingRemotePullRef.current = false;
          const targetId = activeSchoolIdRef.current;
          if (isLocalSyncMutationInFlight()) {
            window.setTimeout(() => {
              void pullIncrementalHybridSync(targetId);
            }, 80);
          } else {
            void pullIncrementalHybridSync(targetId);
          }
        }
      }
    },
    [applyHybridSyncPayload]
  );

  // 1. Initial backend detection & Full Sync on startup / school switch
  useEffect(() => {
    const schoolId = activeSchoolId;
    let active = true;
    lastHybridSyncTimeRef.current = null;

    void (async () => {
      const hasServer = await probeServerBackend();
      if (!active || schoolId !== activeSchoolIdRef.current) return;
      if (!hasServer) {
        setBackendMode('firestore_relay');
        return;
      }
      setBackendMode('cloud_sql');
      setSyncStatus('syncing');
      const payload = await apiFetchHybridSync(schoolId);
      if (!active || schoolId !== activeSchoolIdRef.current) return;
      if (payload?.ok) {
        applyHybridSyncPayload(payload, schoolId);
      } else {
        setSyncStatus('idle');
      }
    })();

    return () => {
      active = false;
    };
  }, [activeSchoolId, activeRole, applyHybridSyncPayload, setSyncStatus]);

  // 2A. Real-Time Hybrid Signal Listener (Cloud SQL mode ONLY): listen to Firestore `sync_signals/global`
  useEffect(() => {
    if (backendMode !== 'cloud_sql' || !authReady || !autoSyncEnabled || quotaExceeded) return;

    const unsub = subscribeHybridSyncSignal(
      (signal) => {
        if (
          shouldPullFromSignal({
            incomingUpdatedBy: signal.updatedBy,
            localSessionId: CLIENT_DEVICE_SESSION_ID,
            incomingLastUpdatedMs: signal.lastUpdatedMs,
            lastPulledSignalMs: lastPulledSignalMsRef.current,
            hasPendingWrites: signal.hasPendingWrites,
          })
        ) {
          lastPulledSignalMsRef.current = signal.lastUpdatedMs;
          void pullIncrementalHybridSync(activeSchoolIdRef.current);
        }
      },
      (err) => {
        handleCloudSyncFailure(err);
      }
    );

    return () => {
      unsub();
    };
  }, [
    backendMode,
    authReady,
    autoSyncEnabled,
    quotaExceeded,
    pullIncrementalHybridSync,
    handleCloudSyncFailure,
  ]);

  // 2B. Automatic Real-Time Multi-Device Cloud Relay (Netlify mode when Cloud SQL env vars are unconfigured)
  useEffect(() => {
    if (backendMode !== 'firestore_relay' || !authReady || !autoSyncEnabled || quotaExceeded) {
      return;
    }

    setSyncStatus('syncing');
    const unsub = subscribeCloudRelayPlatform(
      (remote) => {
        if (!remote) {
          void ensureCloudRelayPlatformInitialized(getPlatformFallbackSnapshot())
            .then((initialized) => applyRelayPlatformData(initialized))
            .catch((err) => handleCloudSyncFailure(err));
          return;
        }
        applyRelayPlatformData(remote);
      },
      (err) => {
        handleCloudSyncFailure(err);
      }
    );

    return () => {
      unsub();
    };
  }, [
    backendMode,
    authReady,
    autoSyncEnabled,
    quotaExceeded,
    applyRelayPlatformData,
    getPlatformFallbackSnapshot,
    handleCloudSyncFailure,
    setSyncStatus,
  ]);

  useEffect(() => {
    if (backendMode !== 'firestore_relay' || !authReady || !autoSyncEnabled || quotaExceeded) {
      return;
    }

    const schoolId = activeSchoolId;
    const unsub = subscribeCloudRelayWorkspace(
      schoolId,
      (remoteWs) => {
        if (schoolId !== activeSchoolIdRef.current) return;
        if (!remoteWs) {
          if (ensuringRelayWorkspaceRef.current === schoolId) return;
          ensuringRelayWorkspaceRef.current = schoolId;
          void ensureCloudRelayWorkspaceInitialized(schoolId, loadDatabase(schoolId))
            .then((initialized) => {
              if (schoolId === activeSchoolIdRef.current) {
                applyRelayWorkspaceData(initialized, schoolId);
              }
            })
            .catch((err) => handleCloudSyncFailure(err))
            .finally(() => {
              if (ensuringRelayWorkspaceRef.current === schoolId) {
                ensuringRelayWorkspaceRef.current = null;
              }
            });
          return;
        }
        applyRelayWorkspaceData(remoteWs, schoolId);
      },
      (err) => {
        handleCloudSyncFailure(err);
      }
    );

    return () => {
      unsub();
    };
  }, [
    backendMode,
    activeSchoolId,
    authReady,
    autoSyncEnabled,
    quotaExceeded,
    applyRelayWorkspaceData,
    handleCloudSyncFailure,
  ]);

  const flushOfflineVotes = useCallback(async () => {
    if (flushingQueueRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const currentQueue = loadPendingOfflineVotes();
    if (currentQueue.length === 0) return;

    flushingQueueRef.current = true;
    try {
      const hasServer = hasExpressBackend() || (await probeServerBackend());
      const remainingQueue: PendingOfflineVote[] = [];
      let completedCount = 0;
      let latestSyncTimestamp: string | undefined;

      for (const item of currentQueue) {
        const itemSchoolId = item.schoolId || CANONICAL_DEFAULT_SCHOOL_ID;
        let syncedServer = item.syncedServer;
        let syncedFirestore = item.syncedFirestore;
        let lastError = item.lastError;

        if (!syncedServer && hasServer) {
          const serverRes = await apiCastVote(item.voterId, item.candidateId, itemSchoolId);
          if (serverRes !== null) {
            if (serverRes.ok) {
              syncedServer = true;
              syncedFirestore = true;
              lastError = undefined;
              latestSyncTimestamp = serverRes.syncTimestamp || latestSyncTimestamp;
            } else if (
              serverRes.error &&
              /sudah menggunakan hak suara|tidak ditemukan/i.test(serverRes.error)
            ) {
              syncedServer = true;
              syncedFirestore = true;
              lastError = undefined;
            } else {
              lastError = serverRes.error || 'Gagal menyinkronkan suara ke Cloud SQL.';
            }
          } else {
            lastError = 'Backend sinkronisasi sedang tidak dapat dijangkau.';
          }
        } else if (!syncedServer && !hasServer) {
          if (!quotaExceededRef.current) {
            try {
              const relayVoteRes = await mutateCloudRelayWorkspace(
                itemSchoolId,
                loadDatabase(itemSchoolId),
                (currentDb) => {
                  const voterIdx = currentDb.voters.findIndex((v) => v.id === item.voterId);
                  let targetDb = currentDb;
                  if (voterIdx === -1) {
                    targetDb = {
                      ...currentDb,
                      voters: [...currentDb.voters, { ...item.voterSnapshot, hasVoted: false }],
                    };
                  }
                  const targetVoter = targetDb.voters.find((v) => v.id === item.voterId);
                  if (!targetVoter || targetVoter.hasVoted) {
                    return null;
                  }
                  const castRes = castVoteInState(
                    targetDb,
                    item.voterId,
                    item.candidateId,
                    item.votedAt
                  );
                  return castRes.nextState;
                }
              );
              syncedServer = true;
              syncedFirestore = true;
              lastError = undefined;
              if (relayVoteRes && itemSchoolId === activeSchoolIdRef.current) {
                applyRelayWorkspaceData(relayVoteRes, itemSchoolId);
              }
            } catch (err) {
              lastError =
                err instanceof Error ? err.message : 'Gagal menyinkronkan suara ke Cloud Relay.';
            }
          }
        } else {
          syncedFirestore = true;
        }

        const updatedItem: PendingOfflineVote = {
          ...item,
          schoolId: itemSchoolId,
          syncedServer,
          syncedFirestore,
          attempts: item.attempts + 1,
          lastAttemptAt: Date.now(),
          lastError,
        };

        if (isOfflineVoteCompleted(updatedItem, false, true)) {
          completedCount += 1;
        } else {
          remainingQueue.push(updatedItem);
        }
      }

      savePendingOfflineVotes(remainingQueue);
      setPendingOfflineVotes(remainingQueue);

      if (completedCount > 0) {
        const curSchoolId = activeSchoolIdRef.current;
        if (hasServer) {
          const latestServerDb = await apiFetchLatestState(curSchoolId);
          if (latestServerDb) {
            const reconciled = reconcilePendingVotesIntoDb(
              latestServerDb,
              filterOfflineVotesBySchool(remainingQueue, curSchoolId)
            );
            setDb(reconciled);
            setCloudSummary(buildOptimisticCloudSummary(reconciled, SHARED_WORKSPACE_OWNER_ID));
          }
          await emitHybridSignalAfterMutation(latestSyncTimestamp);
        }
        notifyRef.current(
          'success',
          'Sinkronisasi Offline Berhasil',
          hasServer
            ? `${completedCount} suara yang tersimpan offline telah otomatis disimpan ke Cloud SQL.`
            : `${completedCount} suara yang tersimpan offline telah otomatis disinkronkan real-time ke seluruh perangkat.`
        );
      }
    } finally {
      flushingQueueRef.current = false;
    }
  }, [applyRelayWorkspaceData, emitHybridSignalAfterMutation, setCloudSummary]);

  // Automatic flush triggers when internet connection returns or app becomes active
  useEffect(() => {
    const handleOnline = () => {
      void flushOfflineVotes();
      void pullIncrementalHybridSync(activeSchoolIdRef.current);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void flushOfflineVotes();
        void pullIncrementalHybridSync(activeSchoolIdRef.current);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('focus', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('focus', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [flushOfflineVotes, pullIncrementalHybridSync]);

  // Periodic retry while pending offline votes exist
  useEffect(() => {
    if (pendingOfflineVotes.length === 0) return;
    void flushOfflineVotes();
    const timer = window.setInterval(() => {
      void flushOfflineVotes();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [pendingOfflineVotes.length, authReady, user, quotaExceeded, flushOfflineVotes]);

  const commitDb = useCallback((nextState: DatabaseState): DatabaseState => {
    const saved = saveDatabase(nextState, false, activeSchoolIdRef.current);
    setDb(saved);
    setLocalMutationCounter((c) => c + 1);
    return saved;
  }, []);

  const activeVoter = activeVoterId
    ? db.voters.find((v) => v.id === activeVoterId) || activeVoterSnapshot
    : null;

  // Keep admin logged in reliably using db lookup with snapshot fallback (never auto-logout on sync)
  const matchedAdmin = activeAdminId
    ? db.admins.find((a) => a.id === activeAdminId) || null
    : null;
  const activeAdmin = activeAdminId ? matchedAdmin || adminSnapshot : null;

  const activeSchool = schools.find((s) => s.id === activeSchoolId) || null;

  useEffect(() => {
    if (!activeAdmin || isMasterAdminUser(activeAdmin)) return;
    if (
      !activeSchool ||
      activeSchool.status === 'suspended' ||
      activeSchool.status === 'rejected'
    ) {
      const reason = activeSchool
        ? canSchoolLogin(activeSchool).reason ||
          'Akun sekolah ini telah dinonaktifkan oleh Master Admin.'
        : 'Akun sekolah ini telah dihapus dari sistem oleh Master Admin.';
      clearAdminSession();
      clearPersistedAdminTab();
      savePersistedPublicMonitor(false);
      setActiveAdminId(null);
      setAdminSnapshot(null);
      setActiveVoterId(null);
      setActiveVoterSnapshot(null);
      setAdminLoginInitialMode('LOGIN');
      setView('ADMIN_LOGIN');
      notifyRef.current('error', 'Akses Akun Sekolah Dihentikan', reason);
    }
  }, [activeAdmin, activeSchool]);
  const schoolEntitlements = getSchoolEntitlements(activeSchool);
  const effectiveBranding = resolveEffectiveSchoolBranding(
    activeSchool,
    db.settings,
    masterSettings
  );
  const effectiveDb: DatabaseState = {
    ...db,
    settings: {
      ...db.settings,
      schoolName: effectiveBranding.schoolName,
      logoUrl: effectiveBranding.logoUrl,
      voterLoginMode: schoolEntitlements.canUseQrLogin ? db.settings.voterLoginMode : 'NISN',
      theme: schoolEntitlements.canCustomizeTheme
        ? resolveTheme(db.settings.theme)
        : { ...DEFAULT_THEME },
    },
  };

  useEffect(() => {
    const isMasterSession = Boolean(activeAdmin && isMasterAdminUser(activeAdmin));
    const isUnauthenticatedAdminScreen =
      !activeAdmin && view !== 'MONITOR' && !(view === 'VOTER' && Boolean(activeVoter));
    const usePlatformTheme = view === 'ADMIN_LOGIN' || isMasterSession || isUnauthenticatedAdminScreen;
    applyThemeToDocument(
      usePlatformTheme ? resolveTheme(masterSettings.theme) : effectiveDb.settings.theme
    );
  }, [view, activeAdmin, activeVoter, masterSettings.theme, effectiveDb.settings.theme]);

  const expiringProKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const runExpiryCheck = () => {
      if (!activeSchool) return;
      if (activeSchool.planTier !== 'PRO' && activeSchool.planTier !== 'PRO_DEMO') return;
      const result = checkAndApplyProExpiration(activeSchool, dbRef.current.settings, masterSettings);
      if (!result.expired || !result.nextSchool) return;

      const dedupeKey = `${activeSchool.id}:${activeSchool.proExpiresAt || ''}`;
      if (expiringProKeyRef.current === dedupeKey) return;
      expiringProKeyRef.current = dedupeKey;

      const updatedSchools = saveSchoolsRegistry(
        loadSchoolsRegistry().map((s) => (s.id === activeSchool.id ? result.nextSchool! : s))
      );
      setSchools(updatedSchools);

      const savedDb = saveDatabase(
        { ...dbRef.current, settings: result.nextSettings },
        true,
        activeSchool.id
      );
      setDb(savedDb);

      void apiExpireProToReguler(activeSchool.id).then((res) => {
        if (res?.ok) {
          void emitHybridSignalAfterMutation(res.syncTimestamp);
        } else if (res === null && !hasExpressBackend()) {
          void commitRelayPlatformUpdate((cur) => ({
            ...cur,
            schools: cur.schools.map((s) =>
              s.id === activeSchool.id ? result.nextSchool! : s
            ),
          }));
          void commitRelayWorkspaceUpdate(activeSchool.id, savedDb, (cur) => ({
            ...cur,
            settings: checkAndApplyProExpiration(result.nextSchool!, cur.settings, masterSettings)
              .nextSettings,
          }));
        }
      });

      if (activeAdmin && !isMasterAdminUser(activeAdmin)) {
        notifyRef.current(
          'info',
          'Masa Mode Pro Berakhir',
          'Paket Mode Pro / Demo 2 Hari telah berakhir dan akun otomatis kembali ke Mode Reguler.'
        );
      }
    };

    runExpiryCheck();
    const interval = window.setInterval(runExpiryCheck, 60000);
    return () => window.clearInterval(interval);
  }, [
    activeSchool,
    activeAdmin,
    masterSettings,
    emitHybridSignalAfterMutation,
    commitRelayPlatformUpdate,
    commitRelayWorkspaceUpdate,
  ]);

  useEffect(() => {
    if (
      view === 'MONITOR' &&
      !(activeAdmin && isMasterAdminUser(activeAdmin)) &&
      !schoolEntitlements.canUseLiveMonitor
    ) {
      setView(activeAdmin ? 'LOGIN' : 'ADMIN_LOGIN');
    }
  }, [view, activeAdmin, schoolEntitlements.canUseLiveMonitor]);

  // Keep persisted admin session synchronized when view or admin details change
  useEffect(() => {
    if (matchedAdmin && matchedAdmin !== adminSnapshot) {
      setAdminSnapshot(matchedAdmin);
    }
  }, [matchedAdmin, adminSnapshot]);

  useEffect(() => {
    if (!activeAdminId || !activeAdmin) return;
    if (view === 'LOGIN' || view === 'ADMIN' || view === 'MONITOR') {
      saveAdminSession({
        adminId: activeAdminId,
        schoolId: activeSchoolId,
        adminSnapshot: activeAdmin,
        view,
        previousViewBeforeMonitor,
      });
    }
  }, [activeAdminId, activeSchoolId, activeAdmin, view, previousViewBeforeMonitor]);

  const handleSwitchActiveSchool = useCallback(
    (nextSchoolId: string) => {
      const cleanId = saveActiveSchoolId(nextSchoolId);
      if (cleanId === activeSchoolIdRef.current) return;
      lastHybridSyncTimeRef.current = null;
      setActiveVoterId(null);
      setActiveVoterSnapshot(null);
      setCloudSummary(null);
      const nextDb = loadDatabase(cleanId);
      setDb(nextDb);
      setActiveSchoolId(cleanId);
    },
    [setCloudSummary]
  );

  // Cloud SQL Voter Lookup via /.netlify/functions/sync?action=lookup-voter
  const handleCloudLookupVoter = useCallback(async (nisInput: string) => {
    return apiLookupVoter(nisInput, activeSchoolIdRef.current);
  }, []);

  const startTransitionOverlay = useCallback(
    (overlay: TransitionOverlayState, onComplete: () => void) => {
      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = null;
      }
      setTransitionOverlay(overlay);
      transitionTimerRef.current = window.setTimeout(() => {
        transitionTimerRef.current = null;
        onComplete();
        setTransitionOverlay(null);
      }, overlay.durationMs);
    },
    []
  );

  const handleVoterLogin = (voter: Voter) => {
    const currentDb = dbRef.current;
    const currentSchool = schools.find((s) => s.id === activeSchoolIdRef.current) || null;
    const branding = resolveEffectiveSchoolBranding(currentSchool, currentDb.settings, masterSettings);
    startTransitionOverlay(
      {
        label: 'Membuka Bilik Suara...',
        eyebrow: 'AKSES PEMILIH TERVERIFIKASI',
        subtitle: `Menyiapkan surat suara untuk ${voter.name}...`,
        schoolName: branding.schoolName,
        logoUrl: branding.logoUrl,
        isPlatformContext: false,
        durationMs: 600,
      },
      () => {
        setActiveVoterId(voter.id);
        setActiveVoterSnapshot(voter);
        setView('VOTER');
      }
    );
  };

  const handleAdminLogin = (admin: AdminUser, targetSchoolId?: string) => {
    const resolvedSchoolId = targetSchoolId || activeSchoolIdRef.current;
    const isMaster = admin.role === 'MASTER_ADMIN';
    const targetDb = loadDatabase(resolvedSchoolId);
    const targetSchool = schools.find((s) => s.id === resolvedSchoolId) || null;
    const branding = resolveEffectiveSchoolBranding(targetSchool, targetDb.settings, masterSettings);
    const platformLogo = resolvePlatformLogoUrl(masterSettings);
    const targetTitle = isMaster
      ? masterSettings.platformTitle || 'E-Voting OSIS Multi-Sekolah'
      : branding.schoolName;

    if (!isMaster) {
      void prefetchMaleVoice(buildWelcomeVoiceText(branding.schoolName));
    }

    startTransitionOverlay(
      {
        label: isMaster ? 'Membuka Panel Master Admin...' : 'Masuk ke Halaman Pemilihan...',
        eyebrow: 'MEMVERIFIKASI SESI MASUK',
        subtitle: isMaster
          ? 'Menyiapkan pusat kendali platform...'
          : `Memuat portal ${branding.schoolName}...`,
        schoolName: targetTitle,
        logoUrl: isMaster ? platformLogo : branding.logoUrl,
        isPlatformContext: isMaster,
        durationMs: 1050,
      },
      () => {
        if (targetSchoolId && targetSchoolId !== activeSchoolIdRef.current) {
          handleSwitchActiveSchool(targetSchoolId);
        }

        if (!isMaster) {
          const latestTargetDb = loadDatabase(resolvedSchoolId);
          const nextLogs = addAuditLog(
            latestTargetDb.auditLogs,
            admin.fullName,
            admin.role,
            'ADMIN_LOGIN',
            `Login ke halaman sekolah sebagai ${admin.role}.`
          );
          const saved = saveDatabase(
            { ...latestTargetDb, auditLogs: nextLogs },
            false,
            resolvedSchoolId
          );
          setDb(saved);
          setLocalMutationCounter((c) => c + 1);
          void apiLogAdminLogin(
            admin.fullName,
            admin.role,
            `Login ke halaman sekolah sebagai ${admin.role}.`,
            resolvedSchoolId
          ).then((res) => {
            if (res?.ok) {
              void emitHybridSignalAfterMutation(res.syncTimestamp);
            } else if (res === null && !hasExpressBackend()) {
              void commitRelayWorkspaceUpdate(resolvedSchoolId, saved, (cur) => ({
                ...cur,
                auditLogs: addAuditLog(
                  cur.auditLogs,
                  admin.fullName,
                  admin.role,
                  'ADMIN_LOGIN',
                  `Login ke halaman sekolah sebagai ${admin.role}.`
                ),
              }));
            }
          });
        }

        const nextView: ActiveView = isMaster ? 'ADMIN' : 'LOGIN';
        setActiveAdminId(admin.id);
        setAdminSnapshot(admin);
        setAdminLoginInitialMode('LOGIN');
        setView(nextView);
        saveAdminSession({
          adminId: admin.id,
          schoolId: resolvedSchoolId,
          adminSnapshot: admin,
          view: nextView,
          previousViewBeforeMonitor: nextView,
        });

        if (!isMaster) {
          void speakMaleVoice(buildWelcomeVoiceText(branding.schoolName), {
            interrupt: true,
            allowDeferredOnGesture: true,
          });
        }
      }
    );
  };

  const handleRegisterSchool = async (school: SchoolAccount, initialAdmin: AdminUser) => {
    const serverRes = await apiRegisterSchool(school, initialAdmin);
    if (serverRes && !serverRes.ok) {
      throw new Error(serverRes.error || 'Pendaftaran akun sekolah ditolak oleh server.');
    }

    const initDb = createInitialSchoolDatabase(school, initialAdmin);

    if (serverRes === null && !hasExpressBackend()) {
      const cleanUser = school.adminUsername.trim().toLowerCase();
      const cleanNpsn = school.npsn.trim();
      const relayRes = await mutateCloudRelayPlatform(getPlatformFallbackSnapshot(), (cur) => {
        const dupUser = cur.schools.find(
          (s) => s.adminUsername.trim().toLowerCase() === cleanUser
        );
        if (dupUser) {
          throw new Error(`Username @${cleanUser} sudah digunakan oleh sekolah lain.`);
        }
        const dupNpsn = cur.schools.find((s) => s.npsn.trim() === cleanNpsn);
        if (dupNpsn) {
          throw new Error(`NPSN ${cleanNpsn} sudah terdaftar pada sistem.`);
        }
        return {
          ...cur,
          schools: mergeSchoolRegistries(cur.schools, [school]),
        };
      });
      await ensureCloudRelayWorkspaceInitialized(school.id, initDb);
      if (relayRes) {
        applyRelayPlatformData(relayRes);
      }
      saveDatabase(initDb, true, school.id);
      return;
    }

    const updatedSchools = saveSchoolsRegistry([...loadSchoolsRegistry(), school]);
    setSchools(updatedSchools);
    saveDatabase(initDb, true, school.id);

    if (serverRes?.ok) {
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    }
  };

  const handleVerifyAndOpenAdminPanel = async (
    inputPassword: string
  ): Promise<{ ok: boolean; error?: string }> => {
    const schoolId = activeSchoolIdRef.current;
    const currentSchool = schools.find((s) => s.id === schoolId) || null;
    const localCheck = verifySchoolPanelPassword(
      inputPassword,
      activeAdmin,
      dbRef.current.admins,
      currentSchool
    );

    if (localCheck.ok) {
      const matched = localCheck.matchedAdmin;
      setActiveAdminId(matched.id);
      setAdminSnapshot(matched);
      setView('ADMIN');
      saveAdminSession({
        adminId: matched.id,
        schoolId,
        adminSnapshot: matched,
        view: 'ADMIN',
        previousViewBeforeMonitor: 'ADMIN',
      });
      return { ok: true };
    }

    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (isOnline && activeAdmin?.username && !isMasterAdminUser(activeAdmin)) {
      try {
        const serverRes = await apiSchoolLogin(activeAdmin.username, inputPassword, schoolId);
        if (serverRes?.ok && serverRes.admin) {
          setActiveAdminId(serverRes.admin.id);
          setAdminSnapshot(serverRes.admin);
          setView('ADMIN');
          saveAdminSession({
            adminId: serverRes.admin.id,
            schoolId,
            adminSnapshot: serverRes.admin,
            view: 'ADMIN',
            previousViewBeforeMonitor: 'ADMIN',
          });
          return { ok: true };
        }
      } catch {
        // Ignore transient network failure
      }
    }

    return { ok: false, error: localCheck.error };
  };

  const handleChangeSchoolStatus = async (
    school: SchoolAccount,
    nextStatus: SchoolStatus,
    rejectionReason?: string
  ) => {
    const masterEmail = activeAdmin?.email || MASTER_ADMIN_EMAIL;
    const updatedSchool = transitionSchoolStatus(school, nextStatus, masterEmail, rejectionReason);
    const nextSchools = saveSchoolsRegistry(
      loadSchoolsRegistry().map((s) => (s.id === school.id ? updatedSchool : s))
    );
    setSchools(nextSchools);

    if (nextStatus === 'verified') {
      const existingSchoolDb = loadDatabase(school.id);
      saveDatabase(existingSchoolDb, true, school.id);
    }

    const serverRes = await apiUpdateSchoolStatus(school.id, nextStatus, masterEmail, rejectionReason);
    if (serverRes?.ok) {
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      await commitRelayPlatformUpdate((cur) => ({
        ...cur,
        schools: cur.schools.map((s) =>
          s.id === school.id
            ? transitionSchoolStatus(s, nextStatus, masterEmail, rejectionReason)
            : s
        ),
      }));
      if (nextStatus === 'verified') {
        await ensureCloudRelayWorkspaceInitialized(school.id, loadDatabase(school.id));
      }
    }

    const statusLabelMap: Record<SchoolStatus, string> = {
      verified: 'Terverifikasi & Aktif',
      rejected: 'Ditolak',
      suspended: 'Dinonaktifkan',
      pending: 'Menunggu Verifikasi',
    };
    notify(
      nextStatus === 'verified' ? 'success' : 'info',
      `Status Sekolah Diperbarui`,
      `${school.schoolName} sekarang berstatus ${statusLabelMap[nextStatus]}.`
    );
  };

  const handleDeleteSchool = async (school: SchoolAccount) => {
    const masterEmail = activeAdmin?.email || MASTER_ADMIN_EMAIL;
    const nextSchools = saveSchoolsRegistry(
      loadSchoolsRegistry().filter((s) => s.id !== school.id)
    );
    setSchools(nextSchools);

    const nextRequests = saveProRequestsCache(
      loadProRequestsCache().filter((r) => r.schoolId !== school.id)
    );
    setProRequests(nextRequests);
    const nextMsgs = saveSupportMessagesCache(
      loadSupportMessagesCache().filter((m) => m.schoolId !== school.id)
    );
    setSupportMessages(nextMsgs);

    try {
      window.localStorage.removeItem(getSchoolStorageKey(school.id));
    } catch {
      // Ignore storage error
    }

    if (activeSchoolIdRef.current === school.id) {
      const fallbackSchool =
        nextSchools.find((s) => s.status === 'verified') || nextSchools[0] || null;
      if (fallbackSchool) {
        handleSwitchActiveSchool(fallbackSchool.id);
      } else {
        try {
          window.localStorage.removeItem(ACTIVE_SCHOOL_ID_KEY);
        } catch {
          // Ignore storage error
        }
        lastHybridSyncTimeRef.current = null;
        setActiveVoterId(null);
        setActiveVoterSnapshot(null);
        setCloudSummary(null);
        setDb({
          schoolId: school.id,
          settings: {
            schoolName: masterSettings.platformTitle || 'Belum Ada Sekolah Aktif',
            academicYear: masterSettings.defaultAcademicYear || '2026/2027',
            electionTitle: 'Pemilihan Ketua & Wakil Ketua OSIS',
            logoUrl: DEFAULT_SCHOOL_LOGO,
            isBoothOpen: false,
            startTime: '2026-01-01T07:00',
            endTime: '2027-12-31T17:00',
            hideLiveResults: false,
            voterLoginMode: 'NISN',
            theme: { ...DEFAULT_THEME },
          },
          candidates: [],
          voters: [],
          admins: [],
          auditLogs: [],
          lastUpdated: Date.now(),
        });
      }
    }

    const serverRes = await apiDeleteSchool(school.id, masterEmail);
    if (serverRes?.ok) {
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      await commitRelayPlatformUpdate((cur) => ({
        ...cur,
        schools: cur.schools.filter((s) => s.id !== school.id),
        proRequests: cur.proRequests.filter((r) => r.schoolId !== school.id),
        supportMessages: cur.supportMessages.filter((m) => m.schoolId !== school.id),
      }));
    }
    notify('info', 'Akun Sekolah Dihapus', `${school.schoolName} dihapus dari sistem.`);
  };

  const handleSaveMasterSettings = async (nextMasterSettings: MasterPlatformSettings) => {
    const stampedSettings: MasterPlatformSettings = {
      ...nextMasterSettings,
      updatedBy: activeAdmin?.email || nextMasterSettings.updatedBy || MASTER_ADMIN_EMAIL,
      updatedAt: new Date().toISOString(),
    };
    const saved = saveMasterPlatformSettings(stampedSettings);
    setMasterSettings(saved);
    const masterEmail = activeAdmin?.email || MASTER_ADMIN_EMAIL;
    const serverRes = await apiUpdateMasterSettings(saved, masterEmail);
    if (serverRes?.ok) {
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      await commitRelayPlatformUpdate((cur) => ({
        ...cur,
        masterSettings: saved,
      }));
    }
    notify('success', 'Pengaturan Master Disimpan', 'Kebijakan multi-sekolah diperbarui.');
  };

  const persistOfflineVote = useCallback(
    (
      voterObj: Voter,
      candidateId: string,
      existingReceipt: VoteReceipt | null,
      flags: { syncedServer: boolean; syncedFirestore: boolean },
      errMsg?: string
    ): VoteReceipt => {
      const schoolId = activeSchoolIdRef.current;
      const latestDb = loadDatabase(schoolId);
      const nowIso = existingReceipt?.timestamp || new Date().toISOString();
      const baseVoterSnapshot: Voter = { ...voterObj, hasVoted: false };

      let nextState = latestDb;
      let receipt = existingReceipt;

      const existingLocalVoter = latestDb.voters.find((v) => v.id === voterObj.id);
      if (!existingLocalVoter) {
        const dbWithVoter: DatabaseState = {
          ...latestDb,
          voters: [...latestDb.voters, baseVoterSnapshot],
        };
        const castRes = castVoteInState(dbWithVoter, voterObj.id, candidateId, nowIso);
        nextState = castRes.nextState;
        if (!receipt) {
          receipt = castRes.receipt;
        }
      } else if (!existingLocalVoter.hasVoted) {
        const castRes = castVoteInState(latestDb, voterObj.id, candidateId, nowIso);
        nextState = castRes.nextState;
        if (!receipt) {
          receipt = castRes.receipt;
        }
      }

      if (!receipt) {
        receipt = createOfflineReceipt(voterObj, nowIso);
      }

      const offlineReceipt: VoteReceipt = { ...receipt, offlinePending: true };
      const queueEntry: PendingOfflineVote = {
        id: generateId('offline_vote'),
        schoolId,
        voterId: voterObj.id,
        voterSnapshot: baseVoterSnapshot,
        candidateId,
        votedAt: nowIso,
        receipt: offlineReceipt,
        syncedServer: flags.syncedServer,
        syncedFirestore: flags.syncedFirestore,
        attempts: 0,
        createdAt: Date.now(),
        lastError: errMsg,
      };

      const nextQueue = enqueuePendingOfflineVote(loadPendingOfflineVotes(), queueEntry);
      savePendingOfflineVotes(nextQueue);
      setPendingOfflineVotes(nextQueue);

      const saved = saveDatabase(nextState, false, schoolId);
      setDb(saved);
      setActiveVoterSnapshot({
        ...voterObj,
        hasVoted: true,
        votedAt: nowIso,
        votedCandidateId: candidateId,
      });

      return offlineReceipt;
    },
    []
  );

  const handleCastVote = async (candidateId: string): Promise<VoteReceipt | null> => {
    if (!activeVoterId) return null;
    const schoolId = activeSchoolIdRef.current;
    const currentVoter = activeVoter;
    const latestLocalDb = loadDatabase(schoolId);
    const localVoterRecord = latestLocalDb.voters.find((v) => v.id === activeVoterId);
    const targetVoter = localVoterRecord || currentVoter;
    const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const schoolOfflineVotes = filterOfflineVotesBySchool(pendingOfflineVotesRef.current, schoolId);

    if (
      hasVoterPendingOfflineVote(
        schoolOfflineVotes,
        targetVoter?.nis || '',
        activeVoterId
      )
    ) {
      notify(
        'error',
        'Suara Sudah Tercatat',
        'Anda sudah menggunakan hak suara (tersimpan offline, menunggu sinkronisasi).'
      );
      return null;
    }

    if (!targetVoter) {
      notify('error', 'Pengiriman Suara Gagal', 'Data pemilih tidak ditemukan.');
      return null;
    }

    if (localVoterRecord?.hasVoted) {
      notify(
        'error',
        'Pengiriman Suara Gagal',
        'Anda sudah menggunakan hak suara dan tidak dapat memilih ulang.'
      );
      return null;
    }

    try {
      // 1. Kirim suara ke Cloud SQL PostgreSQL via Netlify Function
      if (!isBrowserOffline) {
        const serverRes = await apiCastVote(activeVoterId, candidateId, schoolId);
        if (serverRes) {
          const currentQueueForSchool = filterOfflineVotesBySchool(
            loadPendingOfflineVotes(),
            schoolId
          );
          if (!serverRes.ok || !serverRes.receipt) {
            if (serverRes.db) {
              const reconciled = reconcilePendingVotesIntoDb(serverRes.db, currentQueueForSchool);
              setDb(reconciled);
              setCloudSummary(buildOptimisticCloudSummary(reconciled, SHARED_WORKSPACE_OWNER_ID));
            }
            notify('error', 'Pengiriman Suara Gagal', serverRes.error || 'Gagal mengirim suara.');
            return null;
          }

          const reconciledDb = reconcilePendingVotesIntoDb(
            serverRes.db || loadDatabase(schoolId),
            currentQueueForSchool
          );
          const saved = saveDatabase(reconciledDb, true, schoolId);
          setDb(saved);
          setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
          setActiveVoterSnapshot({
            ...targetVoter,
            hasVoted: true,
            votedAt: serverRes.receipt.timestamp,
            votedCandidateId: candidateId,
          });
          setLocalMutationCounter((c) => c + 1);
          setImmediateGasPushCounter((c) => c + 1);

          // 2. Setelah Cloud SQL berhasil merespons sukses, kirim sinyal `sync_signals/global` ke Firestore
          void emitHybridSignalAfterMutation(serverRes.syncTimestamp);

          notify('success', 'Suara Tercatat', 'Terima kasih, suara sah Anda telah disimpan.');
          return serverRes.receipt;
        }
      }

      if (!isBrowserOffline && !hasExpressBackend()) {
        if (!quotaExceededRef.current) {
          try {
            const votedAtIso = new Date().toISOString();
            let capturedReceipt: VoteReceipt | null = null;
            let transactionRejectError: string | null = null;

            const relayWs = await mutateCloudRelayWorkspace(
              schoolId,
              latestLocalDb,
              (currentDb) => {
                const voterInDb = currentDb.voters.find((v) => v.id === activeVoterId);
                if (!voterInDb) {
                  transactionRejectError = 'Data pemilih tidak ditemukan pada server.';
                  return null;
                }
                if (voterInDb.hasVoted) {
                  transactionRejectError =
                    'Anda sudah menggunakan hak suara dan tidak dapat memilih ulang.';
                  return null;
                }
                const castRes = castVoteInState(currentDb, activeVoterId, candidateId, votedAtIso);
                capturedReceipt = castRes.receipt;
                return castRes.nextState;
              }
            );

            if (transactionRejectError) {
              notify('error', 'Pengiriman Suara Gagal', transactionRejectError);
              return null;
            }

            if (relayWs && capturedReceipt) {
              applyRelayWorkspaceData(relayWs, schoolId);
              setActiveVoterSnapshot({
                ...targetVoter,
                hasVoted: true,
                votedAt: (capturedReceipt as VoteReceipt).timestamp,
                votedCandidateId: candidateId,
              });
              setLocalMutationCounter((c) => c + 1);
              setImmediateGasPushCounter((c) => c + 1);
              notify(
                'success',
                'Suara Tercatat',
                'Terima kasih, suara sah Anda telah disimpan & disinkronkan real-time.'
              );
              return capturedReceipt;
            }
          } catch (relayErr) {
            handleCloudSyncFailure(relayErr);
          }
        } else {
          const castRes = castVoteInState(
            latestLocalDb,
            activeVoterId,
            candidateId,
            new Date().toISOString()
          );
          const saved = commitDb({ ...castRes.nextState, schoolId });
          setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
          setActiveVoterSnapshot({
            ...targetVoter,
            hasVoted: true,
            votedAt: castRes.receipt.timestamp,
            votedCandidateId: candidateId,
          });
          setLocalMutationCounter((c) => c + 1);
          setImmediateGasPushCounter((c) => c + 1);
          notify(
            'success',
            'Suara Tercatat',
            'Terima kasih, suara sah Anda telah disimpan pada perangkat ini.'
          );
          return castRes.receipt;
        }
      }

      // Fallback offline: simpan aman di antrean lokal hingga kembali online
      const offlineReceipt = persistOfflineVote(
        targetVoter,
        candidateId,
        null,
        { syncedServer: false, syncedFirestore: false },
        isBrowserOffline ? 'Perangkat sedang offline.' : 'Endpoint sinkronisasi tidak terjangkau.'
      );
      setCloudSummary(buildOptimisticCloudSummary(loadDatabase(schoolId), SHARED_WORKSPACE_OWNER_ID));
      notify(
        'info',
        'Suara Tersimpan Offline',
        'Koneksi terputus. Pilihan Anda aman di perangkat dan akan otomatis dikirim saat kembali online.'
      );
      return offlineReceipt;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal mengirim suara.';
      notify('error', 'Pengiriman Suara Gagal', msg);
      return null;
    }
  };

  const handleVoterLogout = useCallback(() => {
    const currentDb = dbRef.current;
    const currentSchool = schools.find((s) => s.id === activeSchoolIdRef.current) || null;
    const branding = resolveEffectiveSchoolBranding(currentSchool, currentDb.settings, masterSettings);
    startTransitionOverlay(
      {
        label: 'Keluar dari Bilik Suara...',
        eyebrow: 'MENGAKHIRI SESI PEMILIH',
        subtitle: `Menutup bilik suara ${branding.schoolName}...`,
        schoolName: branding.schoolName,
        logoUrl: branding.logoUrl,
        isPlatformContext: false,
        durationMs: 650,
      },
      () => {
        setActiveVoterId(null);
        setActiveVoterSnapshot(null);
        setView('LOGIN');
      }
    );
  }, [masterSettings, schools, startTransitionOverlay]);

  const handleAdminLogout = () => {
    const wasMaster = activeAdmin?.role === 'MASTER_ADMIN';
    const currentDb = dbRef.current;
    const currentSchool = schools.find((s) => s.id === activeSchoolIdRef.current) || null;
    const branding = resolveEffectiveSchoolBranding(currentSchool, currentDb.settings, masterSettings);
    const platformLogo = resolvePlatformLogoUrl(masterSettings);
    startTransitionOverlay(
      {
        label: 'Keluar ke Halaman Login...',
        eyebrow: 'MENGAKHIRI SESI AKUN',
        subtitle: wasMaster
          ? 'Menutup sesi Master Admin...'
          : `Menutup sesi ${branding.schoolName}...`,
        schoolName: wasMaster
          ? masterSettings.platformTitle || 'E-Voting OSIS Multi-Sekolah'
          : branding.schoolName,
        logoUrl: wasMaster ? platformLogo : branding.logoUrl,
        isPlatformContext: wasMaster,
        durationMs: 950,
      },
      () => {
        clearAdminSession();
        clearPersistedAdminTab();
        savePersistedPublicMonitor(false);
        setActiveAdminId(null);
        setAdminSnapshot(null);
        setActiveVoterId(null);
        setActiveVoterSnapshot(null);
        setAdminLoginInitialMode('LOGIN');
        setView('ADMIN_LOGIN');
        if (wasMaster) {
          void signOutGoogle().catch(() => {});
        }
        notify('info', 'Keluar Akun', 'Sesi akun telah diakhiri.');
      }
    );
  };

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
      }
    };
  }, []);

  const handleAppRefresh = useCallback(() => {
    if (isRefreshingApp) return;
    setIsRefreshingApp(true);
    refreshTimerRef.current = window.setTimeout(() => {
      window.location.reload();
    }, 3000);
  }, [isRefreshingApp]);

  const handleOpenLiveMonitor = () => {
    const isMaster = Boolean(activeAdmin && isMasterAdminUser(activeAdmin));
    if (!isMaster && !schoolEntitlements.canUseLiveMonitor) {
      setProUpgradePrompt({
        isOpen: true,
        featureName: 'Live Monitor Real-Time',
        description: 'Fitur Live Monitor Quick Count Real-Time hanya tersedia pada Mode Pro.',
      });
      return;
    }
    setPreviousViewBeforeMonitor(view === 'MONITOR' ? (activeAdmin ? 'LOGIN' : 'ADMIN_LOGIN') : view);
    setView('MONITOR');
  };

  const handleBackFromMonitor = () => {
    if (previousViewBeforeMonitor === 'ADMIN' && activeAdmin) {
      setView('ADMIN');
    } else if (activeAdmin) {
      setView('LOGIN');
    } else {
      setView('ADMIN_LOGIN');
    }
  };

  const handleToggleSecretMode = () => {
    const schoolId = activeSchoolIdRef.current;
    const latestDb = loadDatabase(schoolId);
    const nextHide = !latestDb.settings.hideLiveResults;
    const actorName = activeAdmin ? activeAdmin.fullName : 'Operator Live Monitor';
    const actorRole = activeAdmin ? activeAdmin.role : 'SYSTEM';
    const nextLogs = addAuditLog(
      latestDb.auditLogs,
      actorName,
      actorRole,
      'TOGGLE_SECRET_MODE',
      nextHide
        ? 'Menyembunyikan angka hasil pada Live Monitor.'
        : 'Menampilkan angka hasil pada Live Monitor.'
    );
    const saved = commitDb({
      ...latestDb,
      settings: { ...latestDb.settings, hideLiveResults: nextHide },
      auditLogs: nextLogs,
    });
    setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
    setImmediateGasPushCounter((c) => c + 1);
    void apiToggleSecretMode(nextHide, actorName, actorRole, schoolId).then((res) => {
      if (res?.ok) {
        void emitHybridSignalAfterMutation(res.syncTimestamp);
      } else if (res === null && !hasExpressBackend()) {
        void commitRelayWorkspaceUpdate(schoolId, saved, (cur) => ({
          ...cur,
          settings: { ...cur.settings, hideLiveResults: nextHide },
          auditLogs: addAuditLog(
            cur.auditLogs,
            actorName,
            actorRole,
            'TOGGLE_SECRET_MODE',
            nextHide
              ? 'Menyembunyikan angka hasil pada Live Monitor.'
              : 'Menampilkan angka hasil pada Live Monitor.'
          ),
        }));
      }
    });
    notify(
      'info',
      nextHide ? 'Mode Rahasia Aktif' : 'Hasil Ditampilkan',
      nextHide
        ? 'Hasil perolehan suara disembunyikan sementara.'
        : 'Hasil perolehan suara kini terlihat di Live Monitor.'
    );
  };

  // CSV Import handler: save to Cloud SQL or Cloud Relay
  const handleImportCsvVoters = async (
    importedVoters: Voter[],
    skippedCount: number
  ): Promise<void> => {
    if (!activeAdmin) return;
    const schoolId = activeSchoolIdRef.current;
    if (!isMasterAdminUser(activeAdmin)) {
      const check = validateVoterUpdateEntitlement(importedVoters, activeSchool, isAdditionalVoter);
      if (!check.ok) {
        notify('error', 'Batas Mode Reguler', check.error);
        return;
      }
    }
    const resetCandidates = db.candidates.map((c) => ({ ...c, votes: 0 }));
    const nextLogs = addAuditLog(
      db.auditLogs,
      activeAdmin.fullName,
      activeAdmin.role,
      'IMPORT_DPT_CSV',
      `Mengimpor ${importedVoters.length} pemilih baru dari CSV (${skippedCount} duplikat dilewati) & mereset perolehan suara ke 0.`
    );
    const remainingOtherSchools = loadPendingOfflineVotes().filter(
      (v) => (v.schoolId || CANONICAL_DEFAULT_SCHOOL_ID) !== schoolId
    );
    savePendingOfflineVotes(remainingOtherSchools);
    setPendingOfflineVotes(remainingOtherSchools);
    const saved = commitDb({
      ...db,
      schoolId,
      voters: importedVoters,
      candidates: resetCandidates,
      auditLogs: nextLogs,
    });
    setImmediateGasPushCounter((c) => c + 1);
    setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
    setSyncStatus('syncing');

    const res = await apiRestoreDatabase(saved, false, schoolId);
    if (res?.ok) {
      await emitHybridSignalAfterMutation(res.syncTimestamp);
    } else if (res === null && !hasExpressBackend()) {
      await commitRelayWorkspaceUpdate(schoolId, saved, () => saved);
    } else {
      setSyncStatus('error');
    }
  };

  const handleUpdateVoters = (nextVoters: Voter[], action: string, detail: string) => {
    if (!activeAdmin) return;
    const schoolId = activeSchoolIdRef.current;
    if (!isMasterAdminUser(activeAdmin)) {
      const check = validateVoterUpdateEntitlement(nextVoters, activeSchool, isAdditionalVoter);
      if (!check.ok) {
        notify('error', 'Batas Mode Reguler', check.error);
        return;
      }
    }
    const nextLogs = addAuditLog(db.auditLogs, activeAdmin.fullName, activeAdmin.role, action, detail);
    const saved = commitDb({ ...db, schoolId, voters: nextVoters, auditLogs: nextLogs });
    setImmediateGasPushCounter((c) => c + 1);
    setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
    setSyncStatus('syncing');

    void apiUpdateVoters(
      nextVoters,
      activeAdmin.fullName,
      activeAdmin.role,
      action,
      detail,
      schoolId
    ).then((res) => {
      if (res?.ok) {
        void emitHybridSignalAfterMutation(res.syncTimestamp);
      } else if (res === null && !hasExpressBackend()) {
        void commitRelayWorkspaceUpdate(schoolId, saved, (cur) => ({
          ...cur,
          voters: nextVoters,
          auditLogs: addAuditLog(
            cur.auditLogs,
            activeAdmin.fullName,
            activeAdmin.role,
            action,
            detail
          ),
        }));
      } else {
        setSyncStatus('error');
      }
    });
  };

  const handleEditVoter = (voterId: string, payload: VoterEditPayload): boolean => {
    if (!activeAdmin) return false;
    const schoolId = activeSchoolIdRef.current;
    try {
      const { nextState } = applyVoterEditInState(db, voterId, payload, activeAdmin);
      const saved = commitDb({ ...nextState, schoolId });
      setImmediateGasPushCounter((c) => c + 1);
      setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
      setSyncStatus('syncing');

      void (async () => {
        const serverRes = await apiEditVoter(
          voterId,
          payload,
          activeAdmin.fullName,
          activeAdmin.role,
          schoolId
        );
        if (serverRes === null && !hasExpressBackend()) {
          await commitRelayWorkspaceUpdate(schoolId, saved, (cur) => {
            try {
              return applyVoterEditInState(cur, voterId, payload, activeAdmin).nextState;
            } catch {
              return saved;
            }
          });
          return;
        }
        const serverDb = serverRes && serverRes.ok ? serverRes.db : undefined;
        const serverEditedVoter = serverDb?.voters.find((v) => v.id === voterId);
        const localEditedVoter = nextState.voters.find((v) => v.id === voterId);
        const serverInSync = Boolean(
          serverDb &&
            serverEditedVoter &&
            localEditedVoter &&
            serverEditedVoter.nis === localEditedVoter.nis &&
            serverEditedVoter.name === localEditedVoter.name &&
            serverEditedVoter.kelas === localEditedVoter.kelas &&
            serverEditedVoter.grade === localEditedVoter.grade &&
            serverEditedVoter.hasVoted === localEditedVoter.hasVoted &&
            (serverEditedVoter.votedCandidateId || undefined) ===
              (localEditedVoter.votedCandidateId || undefined) &&
            serverDb.voters.length === nextState.voters.length &&
            serverDb.candidates.map((c) => `${c.id}:${c.votes}`).join('|') ===
              nextState.candidates.map((c) => `${c.id}:${c.votes}`).join('|')
        );

        if (serverInSync && serverDb) {
          if (schoolId === activeSchoolIdRef.current) {
            saveDatabase(serverDb, true, schoolId);
            setDb(serverDb);
            setCloudSummary(buildOptimisticCloudSummary(serverDb, SHARED_WORKSPACE_OWNER_ID));
          }
          await emitHybridSignalAfterMutation(serverRes?.syncTimestamp);
        } else {
          const restoreRes = await apiRestoreDatabase({ ...nextState, schoolId }, false, schoolId);
          if (restoreRes?.ok) {
            await emitHybridSignalAfterMutation(restoreRes.syncTimestamp);
          } else {
            setSyncStatus(restoreRes === null && !hasExpressBackend() ? 'idle' : 'error');
          }
        }
      })();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memperbarui data pemilih.';
      notify('error', 'Gagal Menyimpan Pemilih', msg);
      return false;
    }
  };

  const handleUpdateCandidates = (
    nextCandidates: Candidate[],
    action: string,
    detail: string
  ) => {
    if (!activeAdmin) return;
    const schoolId = activeSchoolIdRef.current;
    if (!isMasterAdminUser(activeAdmin)) {
      const check = validateCandidateUpdateEntitlement(nextCandidates, activeSchool);
      if (!check.ok) {
        notify('error', 'Batas Mode Reguler', check.error);
        return;
      }
    }
    const nextLogs = addAuditLog(db.auditLogs, activeAdmin.fullName, activeAdmin.role, action, detail);
    const saved = commitDb({ ...db, schoolId, candidates: nextCandidates, auditLogs: nextLogs });
    setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
    setImmediateGasPushCounter((c) => c + 1);
    setSyncStatus('syncing');
    void apiUpdateCandidates(
      nextCandidates,
      activeAdmin.fullName,
      activeAdmin.role,
      action,
      detail,
      schoolId
    ).then((res) => {
      if (res?.ok) {
        void emitHybridSignalAfterMutation(res.syncTimestamp);
      } else if (res === null && !hasExpressBackend()) {
        void commitRelayWorkspaceUpdate(schoolId, saved, (cur) => ({
          ...cur,
          candidates: nextCandidates,
          auditLogs: addAuditLog(
            cur.auditLogs,
            activeAdmin.fullName,
            activeAdmin.role,
            action,
            detail
          ),
        }));
      } else {
        setSyncStatus('error');
      }
    });
  };

  const handleUpdateAdmins = (nextAdmins: AdminUser[], action: string, detail: string) => {
    if (!activeAdmin) return;
    const schoolId = activeSchoolIdRef.current;
    const cleanAdmins = filterPanitiaForSchoolAdmin(nextAdmins);
    const nextLogs = addAuditLog(db.auditLogs, activeAdmin.fullName, activeAdmin.role, action, detail);
    const saved = commitDb({ ...db, schoolId, admins: cleanAdmins, auditLogs: nextLogs });
    setImmediateGasPushCounter((c) => c + 1);
    setSyncStatus('syncing');
    void apiUpdateAdmins(
      cleanAdmins,
      activeAdmin.fullName,
      activeAdmin.role,
      action,
      detail,
      schoolId
    ).then((res) => {
      if (res?.ok) {
        void emitHybridSignalAfterMutation(res.syncTimestamp);
      } else if (res === null && !hasExpressBackend()) {
        void commitRelayWorkspaceUpdate(schoolId, saved, (cur) => ({
          ...cur,
          admins: cleanAdmins,
          auditLogs: addAuditLog(
            cur.auditLogs,
            activeAdmin.fullName,
            activeAdmin.role,
            action,
            detail
          ),
        }));
      } else {
        setSyncStatus('error');
      }
    });
  };

  const handleUpdateSettings = (
    nextSettings: ElectionSettings,
    action: string,
    detail: string
  ) => {
    if (!activeAdmin) return;
    const schoolId = activeSchoolIdRef.current;
    const enforcedSettings = isMasterAdminUser(activeAdmin)
      ? nextSettings
      : enforceRegulerElectionSettings(nextSettings, schoolEntitlements, masterSettings);
    const nextLogs = addAuditLog(db.auditLogs, activeAdmin.fullName, activeAdmin.role, action, detail);
    const saved = commitDb({ ...db, schoolId, settings: enforcedSettings, auditLogs: nextLogs });
    setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
    setImmediateGasPushCounter((c) => c + 1);
    setSyncStatus('syncing');
    void apiUpdateSettings(
      enforcedSettings,
      activeAdmin.fullName,
      activeAdmin.role,
      action,
      detail,
      schoolId
    ).then((res) => {
      if (res?.ok) {
        void emitHybridSignalAfterMutation(res.syncTimestamp);
      } else if (res === null && !hasExpressBackend()) {
        void commitRelayWorkspaceUpdate(schoolId, saved, (cur) => ({
          ...cur,
          settings: enforcedSettings,
          auditLogs: addAuditLog(
            cur.auditLogs,
            activeAdmin.fullName,
            activeAdmin.role,
            action,
            detail
          ),
        }));
      } else {
        setSyncStatus('error');
      }
    });
  };

  const handleResetElection = () => {
    if (!activeAdmin) return;
    const schoolId = activeSchoolIdRef.current;
    const remainingOtherSchools = loadPendingOfflineVotes().filter(
      (v) => (v.schoolId || CANONICAL_DEFAULT_SCHOOL_ID) !== schoolId
    );
    savePendingOfflineVotes(remainingOtherSchools);
    setPendingOfflineVotes(remainingOtherSchools);
    const nextState = resetElectionData({ ...db, schoolId }, activeAdmin);
    const saved = commitDb(nextState);
    setImmediateGasPushCounter((c) => c + 1);
    setCloudSummary(buildOptimisticCloudSummary(saved, SHARED_WORKSPACE_OWNER_ID));
    setSyncStatus('syncing');

    void apiResetElection(activeAdmin, schoolId).then((res) => {
      if (res?.ok) {
        void emitHybridSignalAfterMutation(res.syncTimestamp);
      } else if (res === null && !hasExpressBackend()) {
        void commitRelayWorkspaceUpdate(schoolId, saved, (cur) =>
          resetElectionData({ ...cur, schoolId }, activeAdmin)
        );
      } else {
        setSyncStatus('error');
      }
    });

    notify(
      'success',
      'Reset Data Sekolah Berhasil',
      `Perolehan suara dan status memilih DPT untuk ${db.settings.schoolName} telah dikosongkan.`
    );
  };

  const applyCloudRestore = useCallback(
    (nextDb: DatabaseState, logByAdmin: AdminUser | null = null) => {
      const schoolId = nextDb.schoolId || activeSchoolIdRef.current;
      const targetLogs = logByAdmin
        ? addAuditLog(
            nextDb.auditLogs,
            logByAdmin.fullName,
            logByAdmin.role,
            'RESTORE_FROM_CLOUDSQL',
            `Memuat ${nextDb.voters.length} DPT dan ${nextDb.candidates.length} Paslon tersinkron dari penyimpanan cloud.`
          )
        : nextDb.auditLogs;
      const normalized = saveDatabase(
        { ...nextDb, schoolId, auditLogs: targetLogs },
        !logByAdmin,
        schoolId
      );
      if (schoolId === activeSchoolIdRef.current) {
        setDb(normalized);
        setCloudSummary(buildOptimisticCloudSummary(normalized, SHARED_WORKSPACE_OWNER_ID));
      }
      setImmediateGasPushCounter((c) => c + 1);
      void apiRestoreDatabase(normalized, false, schoolId).then((res) => {
        if (res?.ok) {
          void emitHybridSignalAfterMutation(res.syncTimestamp);
        } else if (res === null && !hasExpressBackend()) {
          void commitRelayWorkspaceUpdate(schoolId, normalized, () => normalized);
        }
      });
    },
    [commitRelayWorkspaceUpdate, emitHybridSignalAfterMutation, setCloudSummary]
  );

  const handleRestoreFromCloud = (nextDb: DatabaseState) => {
    if (!activeAdmin) return;
    applyCloudRestore(nextDb, activeAdmin);
  };

  const handleGasRemoteDb = useCallback(
    (remoteDb: DatabaseState) => {
      const schoolId = activeSchoolIdRef.current;
      if (remoteDb.schoolId && remoteDb.schoolId !== schoolId) return;
      setDb(remoteDb);
      setCloudSummary(buildOptimisticCloudSummary(remoteDb, SHARED_WORKSPACE_OWNER_ID));
      void apiRestoreDatabase(remoteDb, true, schoolId).then((res) => {
        if (res?.ok) {
          void emitHybridSignalAfterMutation(res.syncTimestamp);
        } else if (res === null && !hasExpressBackend()) {
          void commitRelayWorkspaceUpdate(schoolId, remoteDb, () => remoteDb);
        }
      });
    },
    [commitRelayWorkspaceUpdate, emitHybridSignalAfterMutation, setCloudSummary]
  );

  // Mode Pro & Support Chat Handlers
  const handleClaimProDemo = async () => {
    const targetSchool = schools.find((s) => s.id === activeSchoolIdRef.current);
    if (!targetSchool) return;
    const optimisticSchool = activateProDemoInSchool(targetSchool);
    const updatedLocalSchools = saveSchoolsRegistry(
      loadSchoolsRegistry().map((s) => (s.id === targetSchool.id ? optimisticSchool : s))
    );
    setSchools(updatedLocalSchools);

    const serverRes = await apiClaimProDemo(targetSchool.id);
    if (serverRes?.ok && serverRes.school) {
      setSchools(
        saveSchoolsRegistry(
          loadSchoolsRegistry().map((s) => (s.id === targetSchool.id ? serverRes.school! : s))
        )
      );
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      await commitRelayPlatformUpdate((cur) => ({
        ...cur,
        schools: cur.schools.map((s) =>
          s.id === targetSchool.id ? activateProDemoInSchool(s) : s
        ),
      }));
    }
    notify(
      'success',
      'Demo Gratis Mode Pro Aktif!',
      'Anda dapat menikmati seluruh fitur Mode Pro selama 2 hari ke depan.'
    );
  };

  const handleDeclineProDemo = async () => {
    const targetSchool = schools.find((s) => s.id === activeSchoolIdRef.current);
    if (!targetSchool) return;
    const optimisticSchool = dismissProDemoInSchool(targetSchool);
    const updatedLocalSchools = saveSchoolsRegistry(
      loadSchoolsRegistry().map((s) => (s.id === targetSchool.id ? optimisticSchool : s))
    );
    setSchools(updatedLocalSchools);

    const serverRes = await apiDismissProDemo(targetSchool.id);
    if (serverRes?.ok && serverRes.school) {
      setSchools(
        saveSchoolsRegistry(
          loadSchoolsRegistry().map((s) => (s.id === targetSchool.id ? serverRes.school! : s))
        )
      );
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      await commitRelayPlatformUpdate((cur) => ({
        ...cur,
        schools: cur.schools.map((s) =>
          s.id === targetSchool.id ? dismissProDemoInSchool(s) : s
        ),
      }));
    }
    notify(
      'info',
      'Mode Reguler Aktif',
      'Anda tetap dapat mengaktifkan Demo 2 Hari atau Upgrade kapan saja melalui menu Mode Pro.'
    );
  };

  const handleSubmitProRequest = async (payload: {
    packageId: string;
    paymentMethodId: string;
    senderName: string;
    paymentProofUrl: string;
    notes?: string;
  }): Promise<boolean> => {
    const schoolId = activeSchoolIdRef.current;
    const targetSchool = schools.find((s) => s.id === schoolId) || null;
    const pkg = proPackages.find((p) => p.id === payload.packageId);
    const pm = proPaymentMethods.find((m) => m.id === payload.paymentMethodId);
    if (!pkg || !pm) {
      notify('error', 'Data Tidak Lengkap', 'Pilih paket dan metode pembayaran yang valid.');
      return false;
    }

    const nowIso = new Date().toISOString();
    const requestDraft: ProUpgradeRequest = {
      id: generateId('pro_req'),
      schoolId,
      schoolName: targetSchool?.schoolName || effectiveBranding.schoolName,
      npsn: targetSchool?.npsn || '',
      requesterUsername: activeAdmin?.username || targetSchool?.adminUsername || '',
      requesterName: activeAdmin?.fullName || payload.senderName.trim(),
      packageId: pkg.id,
      packageName: pkg.name,
      amountIdr: pkg.priceIdr,
      durationDays: pkg.durationDays,
      paymentMethodId: pm.id,
      paymentMethodLabel: `${pm.providerName} (${pm.accountNumber})`,
      senderName: payload.senderName.trim(),
      paymentProofUrl: payload.paymentProofUrl,
      notes: payload.notes?.trim() || undefined,
      status: 'pending',
      notifiedSchool: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const serverRes = await apiSubmitProRequest(schoolId, requestDraft);
    const finalReq = serverRes?.ok && serverRes.request ? serverRes.request : requestDraft;
    const mergedReqs = saveProRequestsCache(
      mergeProRequestsDelta(loadProRequestsCache(), [finalReq])
    );
    setProRequests(mergedReqs);

    if (serverRes?.ok) {
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      await commitRelayPlatformUpdate((cur) => ({
        ...cur,
        proRequests: mergeProRequestsDelta(cur.proRequests, [finalReq]),
      }));
    }
    notify(
      'success',
      'Bukti Pembayaran Terkirim',
      'Permohonan aktivasi Mode Pro menunggu verifikasi Master Admin.'
    );
    return true;
  };

  const handleReviewProRequest = async (params: {
    requestId: string;
    decision: 'approved' | 'rejected';
    rejectionReason?: string;
  }) => {
    const masterEmail = activeAdmin?.email || MASTER_ADMIN_EMAIL;
    const existingReq = proRequests.find((r) => r.id === params.requestId);
    if (!existingReq) return;

    const serverRes = await apiReviewProRequest({
      ...params,
      masterEmail,
    });

    const nowIso = new Date().toISOString();
    const receiptCode =
      existingReq.receiptCode ||
      `PRO-${existingReq.id.replace(/[^a-zA-Z0-9]/g, '').slice(-8).toUpperCase()}`;

    const updatedReq: ProUpgradeRequest =
      serverRes?.ok && serverRes.request
        ? serverRes.request
        : {
            ...existingReq,
            status: params.decision,
            rejectionReason: params.decision === 'rejected' ? params.rejectionReason : undefined,
            verifiedBy: activeAdmin?.fullName || masterEmail,
            verifiedAt: nowIso,
            receiptCode: params.decision === 'approved' ? receiptCode : existingReq.receiptCode,
            notifiedSchool: false,
            updatedAt: nowIso,
          };

    const mergedReqs = saveProRequestsCache(
      mergeProRequestsDelta(loadProRequestsCache(), [updatedReq])
    );
    setProRequests(mergedReqs);

    if (params.decision === 'approved') {
      const targetSchool = schools.find((s) => s.id === existingReq.schoolId);
      const updatedSchool =
        serverRes?.ok && serverRes.school
          ? serverRes.school
          : targetSchool
            ? activatePaidProInSchool(targetSchool, {
                packageId: existingReq.packageId,
                packageName: existingReq.packageName,
                durationDays: existingReq.durationDays,
                receiptCode,
              })
            : null;
      if (updatedSchool) {
        setSchools(
          saveSchoolsRegistry(
            loadSchoolsRegistry().map((s) => (s.id === updatedSchool.id ? updatedSchool : s))
          )
        );
      }
    }

    if (serverRes?.ok) {
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      await commitRelayPlatformUpdate((cur) => ({
        ...cur,
        proRequests: mergeProRequestsDelta(cur.proRequests, [updatedReq]),
        schools:
          params.decision === 'approved'
            ? cur.schools.map((s) =>
                s.id === existingReq.schoolId
                  ? activatePaidProInSchool(s, {
                      packageId: existingReq.packageId,
                      packageName: existingReq.packageName,
                      durationDays: existingReq.durationDays,
                      receiptCode,
                    })
                  : s
              )
            : cur.schools,
      }));
    }

    notify(
      params.decision === 'approved' ? 'success' : 'info',
      params.decision === 'approved' ? 'Mode Pro Disetujui' : 'Permohonan Mode Pro Ditolak',
      params.decision === 'approved'
        ? `${existingReq.schoolName} telah diaktifkan ke Mode Pro & struk PDF tersedia.`
        : `Permohonan dari ${existingReq.schoolName} telah ditolak.`
    );
  };

  const handleMarkProNotificationsRead = async (schoolId: string) => {
    const nowIso = new Date().toISOString();
    const nextReqs = loadProRequestsCache().map((r) =>
      r.schoolId === schoolId && !r.notifiedSchool && r.status !== 'pending'
        ? { ...r, notifiedSchool: true, updatedAt: nowIso }
        : r
    );
    setProRequests(saveProRequestsCache(nextReqs));
    const serverRes = await apiMarkProNotificationsRead(schoolId);
    if (serverRes?.ok) {
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      void commitRelayPlatformUpdate((cur) => ({
        ...cur,
        proRequests: cur.proRequests.map((r) =>
          r.schoolId === schoolId && !r.notifiedSchool && r.status !== 'pending'
            ? { ...r, notifiedSchool: true, updatedAt: nowIso }
            : r
        ),
      }));
    }
  };

  const handleSaveProConfig = async (params: {
    proPackages?: ProPackage[];
    proPaymentMethods?: ProPaymentMethod[];
  }) => {
    const masterEmail = activeAdmin?.email || MASTER_ADMIN_EMAIL;
    if (params.proPackages) {
      setProPackages(saveProPackagesCache(params.proPackages));
    }
    if (params.proPaymentMethods) {
      setProPaymentMethods(saveProPaymentMethodsCache(params.proPaymentMethods));
    }

    const serverRes = await apiUpsertProConfig({
      masterEmail,
      proPackages: params.proPackages,
      proPaymentMethods: params.proPaymentMethods,
    });
    if (serverRes?.ok) {
      if (serverRes.proPackages) {
        setProPackages(saveProPackagesCache(serverRes.proPackages));
      }
      if (serverRes.proPaymentMethods) {
        setProPaymentMethods(saveProPaymentMethodsCache(serverRes.proPaymentMethods));
      }
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      await commitRelayPlatformUpdate((cur) => ({
        ...cur,
        proPackages: params.proPackages || cur.proPackages,
        proPaymentMethods: params.proPaymentMethods || cur.proPaymentMethods,
      }));
    }
    notify('success', 'Konfigurasi Mode Pro Disimpan', 'Paket & metode pembayaran diperbarui.');
  };

  const handleSetSchoolPlan = async (params: {
    schoolId: string;
    planTier: SchoolPlanTier;
    durationDays?: number;
  }) => {
    const masterEmail = activeAdmin?.email || MASTER_ADMIN_EMAIL;
    const targetSchool = schools.find((s) => s.id === params.schoolId);
    if (!targetSchool) return;

    const nowIso = new Date().toISOString();
    const durationDays = Math.max(1, params.durationDays || 30);
    const applyPlanChange = (schoolItem: SchoolAccount): SchoolAccount => {
      if (params.planTier === 'PRO') {
        return activatePaidProInSchool(schoolItem, {
          packageId: 'manual_master',
          packageName: `Aktivasi Manual Master (${durationDays} Hari)`,
          durationDays,
          receiptCode: `MNL-${Date.now().toString(36).toUpperCase()}`,
        });
      }
      if (params.planTier === 'PRO_DEMO') {
        return activateProDemoInSchool(schoolItem);
      }
      return {
        ...schoolItem,
        planTier: 'REGULER',
        proExpiresAt: undefined,
        activePackageId: undefined,
        activePackageName: undefined,
        proUpdatedAt: nowIso,
        updatedAt: nowIso,
      };
    };

    const optimisticSchool = applyPlanChange(targetSchool);

    setSchools(
      saveSchoolsRegistry(
        loadSchoolsRegistry().map((s) => (s.id === targetSchool.id ? optimisticSchool : s))
      )
    );

    const serverRes = await apiSetSchoolPlan({
      schoolId: params.schoolId,
      planTier: params.planTier,
      masterEmail,
      durationDays,
    });
    if (serverRes?.ok && serverRes.school) {
      setSchools(
        saveSchoolsRegistry(
          loadSchoolsRegistry().map((s) => (s.id === targetSchool.id ? serverRes.school! : s))
        )
      );
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      await commitRelayPlatformUpdate((cur) => ({
        ...cur,
        schools: cur.schools.map((s) => (s.id === params.schoolId ? applyPlanChange(s) : s)),
      }));
    }

    notify(
      'success',
      'Paket Sekolah Diperbarui',
      `${targetSchool.schoolName} kini menggunakan mode ${params.planTier}.`
    );
  };

  const handleSendChatMessage = async (params: {
    schoolId: string;
    schoolName: string;
    senderRole: ChatSenderRole;
    senderName: string;
    message: string;
  }): Promise<boolean> => {
    const nowIso = new Date().toISOString();
    const optimisticMsg: SupportChatMessage = {
      id: generateId('chat'),
      schoolId: params.schoolId,
      schoolName: params.schoolName,
      senderRole: params.senderRole,
      senderName: params.senderName,
      message: params.message.trim(),
      readBySchool: params.senderRole === 'SCHOOL_ADMIN',
      readByMaster: params.senderRole === 'MASTER_ADMIN',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const serverRes = await apiSendChatMessage(params);
    const savedMsg = serverRes?.ok && serverRes.message ? serverRes.message : optimisticMsg;
    setSupportMessages(
      saveSupportMessagesCache(mergeSupportMessagesDelta(loadSupportMessagesCache(), [savedMsg]))
    );
    if (serverRes?.ok) {
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      await commitRelayPlatformUpdate((cur) => ({
        ...cur,
        supportMessages: mergeSupportMessagesDelta(cur.supportMessages, [savedMsg]),
      }));
    }
    return true;
  };

  const handleMarkChatRead = async (params: {
    schoolId: string;
    readerRole: ChatSenderRole;
  }) => {
    const nowIso = new Date().toISOString();
    const markRead = (m: SupportChatMessage): SupportChatMessage => {
      if (m.schoolId !== params.schoolId) return m;
      if (params.readerRole === 'MASTER_ADMIN' && m.senderRole === 'SCHOOL_ADMIN' && !m.readByMaster) {
        return { ...m, readByMaster: true, updatedAt: nowIso };
      }
      if (params.readerRole === 'SCHOOL_ADMIN' && m.senderRole === 'MASTER_ADMIN' && !m.readBySchool) {
        return { ...m, readBySchool: true, updatedAt: nowIso };
      }
      return m;
    };
    const nextMsgs = loadSupportMessagesCache().map(markRead);
    setSupportMessages(saveSupportMessagesCache(nextMsgs));
    const serverRes = await apiMarkChatRead(params);
    if (serverRes?.ok) {
      void emitHybridSignalAfterMutation(serverRes.syncTimestamp);
    } else if (serverRes === null && !hasExpressBackend()) {
      void commitRelayPlatformUpdate((cur) => ({
        ...cur,
        supportMessages: cur.supportMessages.map(markRead),
      }));
    }
  };

  const isSchoolSession = Boolean(activeAdmin && !isMasterAdminUser(activeAdmin));
  const splashSchoolTitle = isSchoolSession
    ? effectiveBranding.schoolName
    : masterSettings.platformTitle || 'E-VOTING PENGURUS OSIS';

  useEffect(() => {
    if (!showIntro) return;
    void prefetchMaleVoice(buildWelcomeVoiceText(splashSchoolTitle));
  }, [showIntro, splashSchoolTitle]);

  const handleSplashComplete = useCallback(() => {
    setShowIntro(false);
    const activeNonMaster = activeAdmin && !isMasterAdminUser(activeAdmin);
    const currentSchool = schools.find((s) => s.id === activeSchoolIdRef.current) || null;
    const titleForVoice = activeNonMaster
      ? resolveEffectiveSchoolBranding(currentSchool, dbRef.current.settings, masterSettings).schoolName
      : masterSettings.platformTitle || 'E-Voting Pengurus OSIS';
    const welcomeText = buildWelcomeVoiceText(titleForVoice);
    void speakMaleVoice(welcomeText, {
      interrupt: true,
      allowDeferredOnGesture: true,
    });
  }, [activeAdmin, masterSettings, schools]);

  const schoolPendingOfflineVotes = filterOfflineVotesBySchool(pendingOfflineVotes, activeSchoolId);

  const effectiveSummaryOverride = resolveEffectiveSummaryOverride({
    db: effectiveDb,
    cloudSummary,
    autoSyncEnabled,
    quotaExceeded,
    pendingOfflineVotes: schoolPendingOfflineVotes,
    seedTimestamp: SEED_TIMESTAMP,
  });

  const resolvedPlatformLogo = resolvePlatformLogoUrl(masterSettings);
  const currentContextTitle = isSchoolSession
    ? effectiveBranding.schoolName
    : masterSettings.platformTitle || 'E-VOTING PENGURUS OSIS';
  const currentContextLogo = isSchoolSession ? effectiveBranding.logoUrl : resolvedPlatformLogo;

  return (
    <>
      <GasAutoSyncController
        activeSchoolId={activeSchoolId}
        db={db}
        immediatePushCounter={immediateGasPushCounter}
        onRemoteDb={handleGasRemoteDb}
      />
      {showIntro && (
        <SplashIntro
          schoolName={splashSchoolTitle}
          logoUrl={currentContextLogo}
          isPlatformContext={!isSchoolSession}
          onComplete={handleSplashComplete}
        />
      )}

      {view === 'MONITOR' && (
        <LiveMonitor
          db={effectiveDb}
          summaryOverride={effectiveSummaryOverride}
          onToggleSecretMode={handleToggleSecretMode}
          onBack={handleBackFromMonitor}
        />
      )}

      {view === 'VOTER' && activeVoter && (
        <VoterPortal
          voter={activeVoter}
          candidates={effectiveDb.candidates}
          settings={effectiveDb.settings}
          backgroundAnimation={effectiveDb.settings.theme?.backgroundAnimation}
          onCastVote={handleCastVote}
          onLogout={handleVoterLogout}
        />
      )}

      {view === 'ADMIN' && activeAdmin && (
        <AdminPanel
          db={isMasterAdminUser(activeAdmin) ? db : effectiveDb}
          currentAdmin={activeAdmin}
          schools={schools}
          activeSchoolId={activeSchoolId}
          activeSchool={activeSchool}
          entitlements={schoolEntitlements}
          masterSettings={masterSettings}
          proPackages={proPackages}
          proPaymentMethods={proPaymentMethods}
          proRequests={proRequests}
          supportMessages={supportMessages}
          externalTabRequest={externalAdminTabRequest}
          summaryOverride={effectiveSummaryOverride}
          onSwitchSchool={handleSwitchActiveSchool}
          onChangeSchoolStatus={handleChangeSchoolStatus}
          onDeleteSchool={handleDeleteSchool}
          onSaveMasterSettings={handleSaveMasterSettings}
          onUpdateVoters={handleUpdateVoters}
          onImportCsvVoters={handleImportCsvVoters}
          onEditVoter={handleEditVoter}
          onUpdateCandidates={handleUpdateCandidates}
          onUpdateAdmins={handleUpdateAdmins}
          onUpdateSettings={handleUpdateSettings}
          onRestoreFromCloud={handleRestoreFromCloud}
          onResetElection={handleResetElection}
          onClaimProDemo={handleClaimProDemo}
          onSubmitProRequest={handleSubmitProRequest}
          onReviewProRequest={handleReviewProRequest}
          onMarkProNotificationsRead={handleMarkProNotificationsRead}
          onSaveProConfig={handleSaveProConfig}
          onSetSchoolPlan={handleSetSchoolPlan}
          onSendChatMessage={handleSendChatMessage}
          onMarkChatRead={handleMarkChatRead}
          onRequestProUpgrade={(featureName, description, customOpenPro) =>
            setProUpgradePrompt({ isOpen: true, featureName, description, customOpenPro })
          }
          onOpenVoterPortal={() => setView('LOGIN')}
          onOpenLiveMonitor={handleOpenLiveMonitor}
          onRefreshApp={handleAppRefresh}
          isRefreshingApp={isRefreshingApp}
          onLogout={handleAdminLogout}
          onNotify={notify}
        />
      )}

      {(view === 'ADMIN_LOGIN' ||
        (!activeAdmin &&
          (view === 'LOGIN' || view === 'ADMIN' || (view === 'VOTER' && !activeVoter)))) && (
        <AdminLoginPage
          schools={schools}
          masterSettings={masterSettings}
          initialMode={adminLoginInitialMode}
          onRegisterSchool={handleRegisterSchool}
          onAdminLogin={handleAdminLogin}
          onDbUpdatedForSchool={(targetSchoolId, nextDb) => {
            saveDatabase(nextDb, false, targetSchoolId);
            if (targetSchoolId === activeSchoolIdRef.current) {
              setDb(nextDb);
              setLocalMutationCounter((c) => c + 1);
            }
            if (hasExpressBackend()) {
              void emitHybridSignalAfterMutation();
            } else {
              void commitRelayWorkspaceUpdate(targetSchoolId, nextDb, () => nextDb);
            }
          }}
          onNotify={notify}
        />
      )}

      {activeAdmin &&
        (view === 'LOGIN' || (view === 'VOTER' && !activeVoter)) && (
          <LoginPortal
            db={effectiveDb}
            activeSchoolId={activeSchoolId}
            canUseQrLogin={schoolEntitlements.canUseQrLogin}
            canUseLiveMonitor={schoolEntitlements.canUseLiveMonitor}
            backgroundAnimation={effectiveDb.settings.theme?.backgroundAnimation}
            cloudSummary={cloudSummary}
            summaryOverride={effectiveSummaryOverride}
            pendingOfflineVotes={schoolPendingOfflineVotes}
            onCloudLookupVoter={autoSyncEnabled && !quotaExceeded ? handleCloudLookupVoter : undefined}
            onVoterLogin={handleVoterLogin}
            onOpenAdminPanel={handleVerifyAndOpenAdminPanel}
            onOpenLiveMonitor={handleOpenLiveMonitor}
            onLogout={handleAdminLogout}
            onNotify={notify}
          />
        )}

      {!showIntro &&
        !transitionOverlay &&
        activeAdmin &&
        !isMasterAdminUser(activeAdmin) &&
        activeAdmin.role === 'SUPERADMIN' &&
        (view === 'LOGIN' || view === 'ADMIN') &&
        shouldPromptProDemo(activeSchool) && (
          <ProDemoOfferModal
            isOpen={true}
            schoolName={activeSchool?.schoolName || effectiveBranding.schoolName}
            onAcceptDemo={handleClaimProDemo}
            onDeclineDemo={handleDeclineProDemo}
          />
        )}

      {proUpgradePrompt?.isOpen && activeAdmin && (
        <ProUpgradeModal
          isOpen={true}
          featureName={proUpgradePrompt.featureName}
          description={proUpgradePrompt.description}
          userRole={activeAdmin.role}
          canClaimDemo={
            activeAdmin.role === 'SUPERADMIN' && shouldPromptProDemo(activeSchool)
          }
          onClose={() => setProUpgradePrompt(null)}
          onOpenProMenu={() => {
            const customFn = proUpgradePrompt.customOpenPro;
            setProUpgradePrompt(null);
            if (customFn) {
              customFn();
            } else {
              setView('ADMIN');
              setExternalAdminTabRequest({ tab: 'school_pro', nonce: Date.now() });
            }
          }}
          onClaimDemo={() => {
            setProUpgradePrompt(null);
            void handleClaimProDemo();
          }}
        />
      )}

      <ScrollToTopButton resetKey={`${view}:${activeSchoolId}:${activeVoterId || ''}:${activeAdminId || ''}`} />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      <LoadingOverlay
        visible={isRefreshingApp || Boolean(transitionOverlay)}
        variant="fullscreen"
        label={
          isRefreshingApp
            ? 'Memuat Ulang Halaman Aplikasi...'
            : transitionOverlay?.label || 'Memproses...'
        }
        eyebrow={
          isRefreshingApp
            ? 'MEMUAT ULANG SISTEM'
            : transitionOverlay?.eyebrow || 'MEMPROSES AKSES'
        }
        subtitle={
          isRefreshingApp
            ? `Menyegarkan seluruh halaman ${currentContextTitle}...`
            : transitionOverlay?.subtitle
        }
        schoolName={
          isRefreshingApp
            ? currentContextTitle
            : transitionOverlay?.schoolName || currentContextTitle
        }
        logoUrl={isRefreshingApp ? currentContextLogo : transitionOverlay?.logoUrl}
        isPlatformContext={
          isRefreshingApp ? !isSchoolSession : transitionOverlay?.isPlatformContext ?? false
        }
        durationMs={isRefreshingApp ? 3000 : transitionOverlay?.durationMs || 800}
      />
    </>
  );
}

function GasAutoSyncController({
  activeSchoolId,
  db,
  immediatePushCounter,
  onRemoteDb,
}: {
  activeSchoolId: string;
  db: DatabaseState;
  immediatePushCounter: number;
  onRemoteDb: (remoteDb: DatabaseState) => void;
}) {
  const [gasConfig, setGasConfig] = useState<GasConfig>(() => loadGasConfig());
  const activeSchoolIdRef = useRef(activeSchoolId);
  activeSchoolIdRef.current = activeSchoolId;
  const dbRef = useRef(db);
  dbRef.current = db;
  const gasConfigRef = useRef(gasConfig);
  gasConfigRef.current = gasConfig;
  const onRemoteDbRef = useRef(onRemoteDb);
  onRemoteDbRef.current = onRemoteDb;
  const lastPushedRef = useRef<number>(0);
  const gasSyncInFlightRef = useRef<boolean>(false);
  const pushPendingRef = useRef<boolean>(false);
  const lastImmediateCounterRef = useRef<number>(immediatePushCounter);

  useEffect(() => {
    lastPushedRef.current = 0;
  }, [activeSchoolId]);

  useEffect(() => {
    const handler = (e: Event) => {
      const custom = e as CustomEvent<GasConfig>;
      if (custom.detail) {
        setGasConfig(custom.detail);
      } else {
        setGasConfig(loadGasConfig());
      }
    };
    window.addEventListener('osis-gas-config-change', handler);
    return () => window.removeEventListener('osis-gas-config-change', handler);
  }, []);

  const syncWithGas = useCallback(async () => {
    const schoolId = activeSchoolIdRef.current;
    const cfg = gasConfigRef.current;
    if (!cfg.autoSync || !isValidGasWebAppUrl(cfg.webAppUrl)) return;
    if (schoolId !== CANONICAL_DEFAULT_SCHOOL_ID && cfg.webAppUrl === DEFAULT_GAS_WEB_APP_URL) {
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (gasSyncInFlightRef.current || pushPendingRef.current) return;

    gasSyncInFlightRef.current = true;
    try {
      const res = await gasPullState(cfg.webAppUrl);
      if (!res?.ok || !res.db || pushPendingRef.current) return;
      if (schoolId !== activeSchoolIdRef.current) return;
      if (res.db.schoolId && res.db.schoolId !== schoolId) return;

      const remoteNormalized = normalizeDatabase(res.db, schoolId);
      const currentLocal = dbRef.current;
      const action = resolveGasSyncAction({
        localLastUpdated: currentLocal.lastUpdated,
        remoteLastUpdated: remoteNormalized.lastUpdated,
        seedTimestamp: SEED_TIMESTAMP,
      });

      if (action === 'PULL_REMOTE') {
        const reconciled = reconcilePendingVotesIntoDb(
          remoteNormalized,
          filterOfflineVotesBySchool(loadPendingOfflineVotes(), schoolId)
        );
        const saved = saveDatabase(reconciled, true, schoolId);
        lastPushedRef.current = saved.lastUpdated;
        onRemoteDbRef.current(saved);
        saveGasConfig({ ...cfg, lastSyncedAt: Date.now() });
      } else if (action === 'PUSH_LOCAL' && currentLocal.lastUpdated !== SEED_TIMESTAMP) {
        await gasPushState(cfg.webAppUrl, currentLocal);
        lastPushedRef.current = currentLocal.lastUpdated;
        saveGasConfig({ ...cfg, lastSyncedAt: Date.now() });
      }
    } catch {
      // Tolerate transient GAS/network errors cleanly in background
    } finally {
      gasSyncInFlightRef.current = false;
    }
  }, []);

  // Automatic initial pull & periodic sync on startup + focus/online/visibility (works on Netlify too)
  useEffect(() => {
    if (!gasConfig.autoSync || !isValidGasWebAppUrl(gasConfig.webAppUrl)) return;
    if (
      activeSchoolId !== CANONICAL_DEFAULT_SCHOOL_ID &&
      gasConfig.webAppUrl === DEFAULT_GAS_WEB_APP_URL
    ) {
      return;
    }

    void syncWithGas();

    const intervalId = window.setInterval(() => {
      void syncWithGas();
    }, 6000);

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        void syncWithGas();
      }
    };
    const handleFocusOrOnline = () => {
      void syncWithGas();
    };
    const handlePageHide = () => {
      const schoolId = activeSchoolIdRef.current;
      const currentLocal = dbRef.current;
      const cfg = gasConfigRef.current;
      if (
        cfg.autoSync &&
        isValidGasWebAppUrl(cfg.webAppUrl) &&
        !(schoolId !== CANONICAL_DEFAULT_SCHOOL_ID && cfg.webAppUrl === DEFAULT_GAS_WEB_APP_URL) &&
        currentLocal.lastUpdated !== SEED_TIMESTAMP &&
        currentLocal.lastUpdated !== lastPushedRef.current
      ) {
        lastPushedRef.current = currentLocal.lastUpdated;
        void gasPushState(cfg.webAppUrl, currentLocal).catch(() => {});
      }
    };

    window.addEventListener('online', handleFocusOrOnline);
    window.addEventListener('focus', handleFocusOrOnline);
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleResume);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('online', handleFocusOrOnline);
      window.removeEventListener('focus', handleFocusOrOnline);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleResume);
    };
  }, [activeSchoolId, gasConfig.autoSync, gasConfig.webAppUrl, syncWithGas]);

  // Automatic push when local state changes (immediate on vote/reset/import, debounced otherwise)
  useEffect(() => {
    if (!gasConfig.autoSync || !isValidGasWebAppUrl(gasConfig.webAppUrl)) return;
    if (
      activeSchoolId !== CANONICAL_DEFAULT_SCHOOL_ID &&
      gasConfig.webAppUrl === DEFAULT_GAS_WEB_APP_URL
    ) {
      return;
    }
    if (db.lastUpdated === SEED_TIMESTAMP || db.lastUpdated === lastPushedRef.current) return;

    const isImmediate = immediatePushCounter !== lastImmediateCounterRef.current;
    lastImmediateCounterRef.current = immediatePushCounter;
    const delayMs = isImmediate ? 100 : 450;

    pushPendingRef.current = true;
    const timer = window.setTimeout(async () => {
      try {
        await gasPushState(gasConfig.webAppUrl, dbRef.current);
        lastPushedRef.current = dbRef.current.lastUpdated;
        saveGasConfig({ ...gasConfig, lastSyncedAt: Date.now() });
      } catch (err) {
        console.error('GAS auto-sync error:', err);
      } finally {
        pushPendingRef.current = false;
      }
    }, delayMs);

    return () => {
      pushPendingRef.current = false;
      window.clearTimeout(timer);
    };
  }, [activeSchoolId, db.lastUpdated, immediatePushCounter, gasConfig]);

  return null;
}
