import { SEED_DATABASE, SEED_TIMESTAMP } from '../data/seedData';
import type {
  AdminRole,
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
  VoteReceipt,
  Voter,
} from '../types/evoting';
import { DEFAULT_PAYMENT_METHODS, DEFAULT_PRO_PACKAGES } from './subscriptionLogic';
import { DEFAULT_THEME, resolveTheme } from './theme';
import {
  filterOfflineVotesBySchool,
  loadPendingOfflineVotes,
  reconcilePendingVotesIntoDb,
} from './offlineVoteQueue';
import { computeOverlapSinceTimestamp, isHybridServerFallback } from './hybridSyncLogic';
import { shouldAcceptServerState } from './syncArbitration';
import {
  CANONICAL_DEFAULT_SCHOOL_ID,
  createInitialSchoolDatabase,
  DEFAULT_MASTER_SETTINGS,
  DEFAULT_SCHOOL_LOGO,
  DEFAULT_SCHOOL_RECORD,
  isValidSchoolId,
  mergeSchoolRegistries,
} from './schoolRegistry';

export const STORAGE_KEY = 'osis_evoting_db_v2';
export const SAME_TAB_EVENT = 'osis-evoting-storage-update';
export const ADMIN_SESSION_KEY = 'osis_evoting_admin_session_v1';
export const ACTIVE_SCHOOL_ID_KEY = 'osis_evoting_active_school_id_v1';
export const SCHOOL_REGISTRY_KEY = 'osis_evoting_schools_v1';
export const MASTER_SETTINGS_KEY = 'osis_evoting_master_settings_v1';
export const PRO_PACKAGES_KEY = 'osis_evoting_pro_packages_v1';
export const PRO_PAYMENT_METHODS_KEY = 'osis_evoting_pro_payment_methods_v1';
export const PRO_REQUESTS_KEY = 'osis_evoting_pro_requests_v1';
export const SUPPORT_MESSAGES_KEY = 'osis_evoting_support_messages_v1';
export const SCHOOL_REGISTRY_EVENT = 'osis-evoting-schools-update';

export interface StoredAdminSession {
  adminId: string;
  schoolId?: string;
  adminSnapshot: AdminUser;
  view: 'LOGIN' | 'ADMIN' | 'MONITOR';
  previousViewBeforeMonitor?: 'LOGIN' | 'ADMIN_LOGIN' | 'VOTER' | 'ADMIN' | 'MONITOR';
}

export function getSchoolStorageKey(schoolId: string = CANONICAL_DEFAULT_SCHOOL_ID): string {
  const cleanId = isValidSchoolId(schoolId) ? schoolId : CANONICAL_DEFAULT_SCHOOL_ID;
  return cleanId === CANONICAL_DEFAULT_SCHOOL_ID ? STORAGE_KEY : `${STORAGE_KEY}_${cleanId}`;
}

export function loadActiveSchoolId(): string {
  if (typeof window === 'undefined') return CANONICAL_DEFAULT_SCHOOL_ID;
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = (params.get('school') || '').trim();
    if (fromQuery && isValidSchoolId(fromQuery)) {
      window.localStorage.setItem(ACTIVE_SCHOOL_ID_KEY, fromQuery);
      return fromQuery;
    }
    const stored = (window.localStorage.getItem(ACTIVE_SCHOOL_ID_KEY) || '').trim();
    if (stored && isValidSchoolId(stored)) {
      return stored;
    }
  } catch {
    // Ignore storage access failure
  }
  return CANONICAL_DEFAULT_SCHOOL_ID;
}

export function saveActiveSchoolId(schoolId: string): string {
  const cleanId = isValidSchoolId(schoolId) ? schoolId : CANONICAL_DEFAULT_SCHOOL_ID;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(ACTIVE_SCHOOL_ID_KEY, cleanId);
      const url = new URL(window.location.href);
      if (cleanId === CANONICAL_DEFAULT_SCHOOL_ID) {
        url.searchParams.delete('school');
      } else {
        url.searchParams.set('school', cleanId);
      }
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore storage/history error
    }
  }
  return cleanId;
}

export function loadSchoolsRegistry(): SchoolAccount[] {
  if (typeof window === 'undefined') return [DEFAULT_SCHOOL_RECORD];
  try {
    const raw = window.localStorage.getItem(SCHOOL_REGISTRY_KEY);
    if (raw === null) {
      const initial = [DEFAULT_SCHOOL_RECORD];
      window.localStorage.setItem(SCHOOL_REGISTRY_KEY, JSON.stringify(initial));
      return initial;
    }
    const parsed = JSON.parse(raw) as SchoolAccount[];
    if (!Array.isArray(parsed)) return [DEFAULT_SCHOOL_RECORD];
    return mergeSchoolRegistries([], parsed);
  } catch {
    return [DEFAULT_SCHOOL_RECORD];
  }
}

export function saveSchoolsRegistry(schools: SchoolAccount[]): SchoolAccount[] {
  const merged = mergeSchoolRegistries([], schools);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SCHOOL_REGISTRY_KEY, JSON.stringify(merged));
      window.dispatchEvent(new CustomEvent(SCHOOL_REGISTRY_EVENT, { detail: merged }));
    } catch {
      // Ignore quota error
    }
  }
  return merged;
}

const STALE_LOCAL_SELF_REG_CUTOFF_MS = Date.parse('2026-12-02T02:15:00.000Z');

export function loadMasterPlatformSettings(): MasterPlatformSettings {
  if (typeof window === 'undefined') return DEFAULT_MASTER_SETTINGS;
  try {
    const raw = window.localStorage.getItem(MASTER_SETTINGS_KEY);
    if (!raw) return DEFAULT_MASTER_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<MasterPlatformSettings>;
    const updatedMs = typeof parsed.updatedAt === 'string' ? Date.parse(parsed.updatedAt) || 0 : 0;
    const rawAllow =
      typeof parsed.allowSelfRegistration === 'boolean'
        ? parsed.allowSelfRegistration
        : DEFAULT_MASTER_SETTINGS.allowSelfRegistration;
    const rawLogo =
      typeof parsed.platformLogoUrl === 'string' ? parsed.platformLogoUrl.trim() : '';
    const platformLogoUrl = rawLogo.length <= 250000 ? rawLogo : '';
    const rawSig =
      typeof parsed.masterSignatureUrl === 'string' ? parsed.masterSignatureUrl.trim() : '';
    const masterSignatureUrl = rawSig.length <= 250000 ? rawSig : '';
    return {
      ...DEFAULT_MASTER_SETTINGS,
      ...parsed,
      platformLogoUrl,
      masterSignatureUrl,
      theme: resolveTheme(parsed.theme),
      allowSelfRegistration:
        !rawAllow && updatedMs > 0 && updatedMs < STALE_LOCAL_SELF_REG_CUTOFF_MS
          ? true
          : rawAllow,
    };
  } catch {
    return DEFAULT_MASTER_SETTINGS;
  }
}

export function saveMasterPlatformSettings(
  settings: MasterPlatformSettings
): MasterPlatformSettings {
  const rawLogo =
    typeof settings.platformLogoUrl === 'string' ? settings.platformLogoUrl.trim() : '';
  const rawSig =
    typeof settings.masterSignatureUrl === 'string' ? settings.masterSignatureUrl.trim() : '';
  const sanitized: MasterPlatformSettings = {
    ...DEFAULT_MASTER_SETTINGS,
    ...settings,
    platformLogoUrl: rawLogo.length <= 250000 ? rawLogo : '',
    masterSignatureUrl: rawSig.length <= 250000 ? rawSig : '',
    theme: resolveTheme(settings.theme),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(MASTER_SETTINGS_KEY, JSON.stringify(sanitized));
    } catch {
      // Ignore quota error
    }
  }
  return sanitized;
}

export function loadProPackagesCache(): ProPackage[] {
  if (typeof window === 'undefined') return DEFAULT_PRO_PACKAGES;
  try {
    const raw = window.localStorage.getItem(PRO_PACKAGES_KEY);
    if (!raw) return DEFAULT_PRO_PACKAGES;
    const parsed = JSON.parse(raw) as ProPackage[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_PRO_PACKAGES;
  } catch {
    return DEFAULT_PRO_PACKAGES;
  }
}

export function saveProPackagesCache(items: ProPackage[]): ProPackage[] {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PRO_PACKAGES_KEY, JSON.stringify(items));
    } catch {
      // Ignore quota error
    }
  }
  return items;
}

export function loadProPaymentMethodsCache(): ProPaymentMethod[] {
  if (typeof window === 'undefined') return DEFAULT_PAYMENT_METHODS;
  try {
    const raw = window.localStorage.getItem(PRO_PAYMENT_METHODS_KEY);
    if (!raw) return DEFAULT_PAYMENT_METHODS;
    const parsed = JSON.parse(raw) as ProPaymentMethod[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_PAYMENT_METHODS;
  } catch {
    return DEFAULT_PAYMENT_METHODS;
  }
}

export function saveProPaymentMethodsCache(items: ProPaymentMethod[]): ProPaymentMethod[] {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PRO_PAYMENT_METHODS_KEY, JSON.stringify(items));
    } catch {
      // Ignore quota error
    }
  }
  return items;
}

export function loadProRequestsCache(): ProUpgradeRequest[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PRO_REQUESTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ProUpgradeRequest[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveProRequestsCache(items: ProUpgradeRequest[]): ProUpgradeRequest[] {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PRO_REQUESTS_KEY, JSON.stringify(items));
    } catch {
      // Ignore quota error
    }
  }
  return items;
}

export function loadSupportMessagesCache(): SupportChatMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SUPPORT_MESSAGES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SupportChatMessage[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveSupportMessagesCache(items: SupportChatMessage[]): SupportChatMessage[] {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SUPPORT_MESSAGES_KEY, JSON.stringify(items));
    } catch {
      // Ignore quota error
    }
  }
  return items;
}

function getFallbackDatabaseForSchool(schoolId: string): DatabaseState {
  const cleanId = isValidSchoolId(schoolId) ? schoolId : CANONICAL_DEFAULT_SCHOOL_ID;
  if (cleanId === CANONICAL_DEFAULT_SCHOOL_ID) {
    return { ...SEED_DATABASE, schoolId: CANONICAL_DEFAULT_SCHOOL_ID };
  }
  const schoolMatch = loadSchoolsRegistry().find((s) => s.id === cleanId);
  if (schoolMatch) {
    return createInitialSchoolDatabase(schoolMatch);
  }
  return createInitialSchoolDatabase({
    ...DEFAULT_SCHOOL_RECORD,
    id: cleanId,
    schoolName: 'Sekolah Terdaftar',
    adminUsername: 'admin',
    status: 'verified',
  });
}

export function normalizeDatabase(
  parsed: Partial<DatabaseState> | null | undefined,
  explicitSchoolId?: string
): DatabaseState {
  const resolvedSchoolId =
    (explicitSchoolId && isValidSchoolId(explicitSchoolId) ? explicitSchoolId : undefined) ||
    (parsed?.schoolId && isValidSchoolId(parsed.schoolId) ? parsed.schoolId : undefined) ||
    CANONICAL_DEFAULT_SCHOOL_ID;

  const isDefaultCanonical = resolvedSchoolId === CANONICAL_DEFAULT_SCHOOL_ID;

  if (!parsed || !Array.isArray(parsed.voters) || !Array.isArray(parsed.candidates)) {
    return getFallbackDatabaseForSchool(resolvedSchoolId);
  }

  const fallbackDb = getFallbackDatabaseForSchool(resolvedSchoolId);

  const rawAdmins =
    Array.isArray(parsed.admins) && parsed.admins.length > 0
      ? parsed.admins
      : fallbackDb.admins;

  const admins = rawAdmins.map((admin) => {
    if (!isDefaultCanonical) {
      return {
        ...admin,
        schoolId: resolvedSchoolId,
        whatsappNumber: admin.whatsappNumber ?? '',
      };
    }
    const seedMatch = SEED_DATABASE.admins.find((s) => s.id === admin.id);
    const isLegacyDefaultSuper =
      admin.id === 'adm_super' && admin.username === 'superadmin';
    const username = isLegacyDefaultSuper ? 'smansakabun' : admin.username;
    const password =
      isLegacyDefaultSuper && admin.password === 'super123'
        ? 'Smansakabun123!'
        : admin.password;
    const fullName =
      admin.id === 'adm_super' && admin.fullName === 'Drs. Rizky Pratama, M.Pd.'
        ? 'Tamtowi Yahya, S.Pd.'
        : admin.fullName;
    const whatsappNumber = admin.whatsappNumber ?? seedMatch?.whatsappNumber ?? '';
    return {
      ...admin,
      schoolId: resolvedSchoolId,
      username,
      password,
      fullName,
      whatsappNumber,
    };
  });

  const candidates = parsed.candidates.map((c) => {
    if (!isDefaultCanonical) return c;
    const colorUpper = (c.accentColor || '').trim().toUpperCase();
    const shouldUpgradePaslon1Green =
      (c.id === 'paslon_1' || c.nomorUrut === 1) && (!colorUpper || colorUpper === '#1E3A5F');
    return shouldUpgradePaslon1Green ? { ...c, accentColor: '#059669' } : c;
  });

  const candidateIds = new Set(candidates.map((c) => c.id));
  const voters = parsed.voters.map((voter) => {
    if (!voter.hasVoted || voter.votedCandidateId) return voter;
    if (isDefaultCanonical) {
      const seedVoter = SEED_DATABASE.voters.find((s) => s.id === voter.id);
      if (seedVoter?.votedCandidateId && candidateIds.has(seedVoter.votedCandidateId)) {
        return { ...voter, votedCandidateId: seedVoter.votedCandidateId };
      }
    }
    return voter;
  });

  const rawLogo = (parsed.settings?.logoUrl || '').trim();
  const normalizedLogoUrl =
    !rawLogo || rawLogo === '/src/assets/images/school_osis_emblem_1794869431849.jpg'
      ? fallbackDb.settings.logoUrl || DEFAULT_SCHOOL_LOGO
      : rawLogo;

  const rawMode = parsed.settings?.voterLoginMode;
  const voterLoginMode =
    rawMode === 'QR_CODE' || rawMode === 'BOTH' || rawMode === 'NISN'
      ? rawMode
      : fallbackDb.settings.voterLoginMode || 'QR_CODE';

  return {
    schoolId: resolvedSchoolId,
    voters,
    candidates,
    admins,
    auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
    settings: {
      ...fallbackDb.settings,
      ...(parsed.settings || {}),
      logoUrl: normalizedLogoUrl,
      voterLoginMode,
      theme: {
        ...DEFAULT_THEME,
        ...(parsed.settings?.theme || {}),
      },
    },
    lastUpdated: typeof parsed.lastUpdated === 'number' ? parsed.lastUpdated : Date.now(),
  };
}

export function loadDatabase(schoolId?: string): DatabaseState {
  const targetSchoolId = schoolId && isValidSchoolId(schoolId) ? schoolId : loadActiveSchoolId();
  const storageKey = getSchoolStorageKey(targetSchoolId);
  const schoolQueue = filterOfflineVotesBySchool(loadPendingOfflineVotes(), targetSchoolId);

  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      const initial = getFallbackDatabaseForSchool(targetSchoolId);
      window.localStorage.setItem(storageKey, JSON.stringify(initial));
      return reconcilePendingVotesIntoDb(initial, schoolQueue);
    }
    const parsed = JSON.parse(raw) as Partial<DatabaseState>;
    const normalized = normalizeDatabase(parsed, targetSchoolId);
    if (!parsed || !Array.isArray(parsed.voters) || !Array.isArray(parsed.candidates)) {
      window.localStorage.setItem(storageKey, JSON.stringify(normalized));
    }
    return reconcilePendingVotesIntoDb(normalized, schoolQueue);
  } catch {
    return reconcilePendingVotesIntoDb(getFallbackDatabaseForSchool(targetSchoolId), schoolQueue);
  }
}

const latestLocalSavedTsBySchool = new Map<string, number>();

export function saveDatabase(
  nextState: DatabaseState,
  preserveTimestamp = false,
  schoolId?: string
): DatabaseState {
  const targetSchoolId =
    (schoolId && isValidSchoolId(schoolId) ? schoolId : undefined) ||
    (nextState.schoolId && isValidSchoolId(nextState.schoolId) ? nextState.schoolId : undefined) ||
    loadActiveSchoolId();

  const normalized = normalizeDatabase(nextState, targetSchoolId);
  const stamped: DatabaseState = {
    ...normalized,
    schoolId: targetSchoolId,
    lastUpdated:
      preserveTimestamp && nextState.lastUpdated ? nextState.lastUpdated : Date.now(),
  };
  latestLocalSavedTsBySchool.set(targetSchoolId, stamped.lastUpdated);
  try {
    window.localStorage.setItem(getSchoolStorageKey(targetSchoolId), JSON.stringify(stamped));
    window.dispatchEvent(new CustomEvent(SAME_TAB_EVENT, { detail: stamped }));
  } catch (err) {
    console.error('Gagal menyimpan database ke LocalStorage:', err);
  }
  return stamped;
}

export function subscribeDatabaseChanges(
  onChange: (nextState: DatabaseState) => void,
  schoolId?: string
): () => void {
  const resolvedId = schoolId && isValidSchoolId(schoolId) ? schoolId : loadActiveSchoolId();
  const targetKey = getSchoolStorageKey(resolvedId);

  const handleStorageEvent = (e: StorageEvent) => {
    if (e.key === targetKey && e.newValue) {
      try {
        const parsed = JSON.parse(e.newValue) as Partial<DatabaseState>;
        onChange(normalizeDatabase(parsed, resolvedId));
      } catch {
        // Ignore malformed storage payload
      }
    }
  };

  const handleSameTabEvent = (e: Event) => {
    const custom = e as CustomEvent<DatabaseState>;
    if (custom.detail) {
      const eventSchoolId = custom.detail.schoolId || CANONICAL_DEFAULT_SCHOOL_ID;
      if (eventSchoolId !== resolvedId) return;
      onChange(normalizeDatabase(custom.detail, resolvedId));
    } else {
      onChange(loadDatabase(resolvedId));
    }
  };

  window.addEventListener('storage', handleStorageEvent);
  window.addEventListener(SAME_TAB_EVENT, handleSameTabEvent);

  return () => {
    window.removeEventListener('storage', handleStorageEvent);
    window.removeEventListener(SAME_TAB_EVENT, handleSameTabEvent);
  };
}

// Persistent Admin Session helpers
export function loadAdminSession(): StoredAdminSession | null {
  try {
    const raw = window.localStorage.getItem(ADMIN_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAdminSession>;
    if (!parsed || !parsed.adminId || !parsed.adminSnapshot) return null;
    return {
      adminId: parsed.adminId,
      schoolId: parsed.schoolId || parsed.adminSnapshot.schoolId || CANONICAL_DEFAULT_SCHOOL_ID,
      adminSnapshot: parsed.adminSnapshot,
      view:
        parsed.view === 'MONITOR'
          ? 'MONITOR'
          : parsed.view === 'LOGIN'
            ? 'LOGIN'
            : 'ADMIN',
      previousViewBeforeMonitor: parsed.previousViewBeforeMonitor || 'ADMIN',
    };
  } catch {
    return null;
  }
}

export function saveAdminSession(session: StoredAdminSession): void {
  try {
    window.localStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota error
  }
}

export function clearAdminSession(): void {
  try {
    window.localStorage.removeItem(ADMIN_SESSION_KEY);
  } catch {
    // Ignore
  }
}

// Hybrid Cloud SQL PostgreSQL + Netlify Functions synchronization helpers
export interface HybridSyncResponse {
  ok: boolean;
  fullSync?: boolean;
  syncTimestamp?: string;
  schoolId?: string;
  masterSettings?: MasterPlatformSettings;
  schools?: SchoolAccount[];
  deletedSchoolIds?: string[];
  proPackages?: ProPackage[];
  deletedProPackageIds?: string[];
  proPaymentMethods?: ProPaymentMethod[];
  deletedProPaymentMethodIds?: string[];
  proRequests?: ProUpgradeRequest[];
  supportMessages?: SupportChatMessage[];
  db?: DatabaseState | null;
  delta?: {
    schoolId: string;
    syncTimestamp: string;
    settings?: ElectionSettings;
    schoolResetAt?: number;
    candidates?: Candidate[];
    deletedCandidateIds?: string[];
    voters?: Voter[];
    deletedVoterIds?: string[];
    admins?: AdminUser[];
    deletedAdminIds?: string[];
    auditLogs?: DatabaseState['auditLogs'];
    workspaceUpdatedAt?: number;
  };
  error?: string;
}

const HYBRID_SYNC_ENDPOINT = '/.netlify/functions/sync';
type ServerBackendStatus = 'unknown' | 'ready' | 'unavailable';
let serverBackendStatus: ServerBackendStatus = 'unknown';
let probeBackendPromise: Promise<boolean> | null = null;

function isJsonResponse(res: Response): boolean {
  const contentType = res.headers.get('content-type');
  return Boolean(contentType && contentType.toLowerCase().includes('application/json'));
}

export function hasExpressBackend(): boolean {
  return serverBackendStatus === 'ready';
}

export function getServerBackendStatus(): ServerBackendStatus {
  return serverBackendStatus;
}

export async function probeServerBackend(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  if (serverBackendStatus === 'ready') return true;
  if (probeBackendPromise) {
    return probeBackendPromise;
  }

  probeBackendPromise = (async () => {
    try {
      const res = await fetch(`${HYBRID_SYNC_ENDPOINT}?action=lookup-voter&nis=__probe__`, {
        cache: 'no-store',
      });
      if (isJsonResponse(res)) {
        const probeData = (await res.json()) as { ok?: unknown };
        if (isHybridServerFallback(probeData, res.status)) {
          serverBackendStatus = 'unavailable';
          return false;
        }
        if (res.ok && probeData?.ok !== false) {
          serverBackendStatus = 'ready';
          return true;
        }
      }
      const healthRes = await fetch('/api/health', { cache: 'no-store' });
      if (healthRes.ok && isJsonResponse(healthRes)) {
        serverBackendStatus = 'ready';
        return true;
      }
      serverBackendStatus = 'unavailable';
      return false;
    } catch {
      return false;
    } finally {
      probeBackendPromise = null;
    }
  })();

  return probeBackendPromise;
}

let localMutationInFlightCount = 0;

export function isLocalSyncMutationInFlight(): boolean {
  return localMutationInFlightCount > 0;
}

export function initServerSync(
  _onRemoteDb: (nextDb: DatabaseState) => void,
  _schoolId: string = loadActiveSchoolId()
): () => void {
  // Real-time synchronization is handled by the hybrid Cloud SQL + Firestore sync_signals/global listener in App.tsx.
  return () => {};
}

async function callHybridSyncEndpoint<T>(
  method: 'POST' | 'PUT' | 'DELETE',
  body: Record<string, unknown>,
  syncLocalOnSuccess = true,
  schoolId: string = loadActiveSchoolId()
): Promise<T | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }
  if (syncLocalOnSuccess) {
    localMutationInFlightCount += 1;
  }
  try {
    const res = await fetch(HYBRID_SYNC_ENDPOINT, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!isJsonResponse(res)) {
      return null;
    }
    const data = (await res.json()) as T & {
      ok?: boolean;
      db?: DatabaseState;
      syncTimestamp?: string;
      schoolId?: string;
    };
    if (isHybridServerFallback(data, res.status)) {
      serverBackendStatus = 'unavailable';
      return null;
    }
    if (res.ok && data?.ok !== false) {
      serverBackendStatus = 'ready';
    }
    if (
      syncLocalOnSuccess &&
      res.ok &&
      data &&
      typeof data === 'object' &&
      data.ok !== false &&
      'db' in data &&
      data.db
    ) {
      const resolvedId = data.schoolId || data.db.schoolId || schoolId;
      const schoolQueue = filterOfflineVotesBySchool(loadPendingOfflineVotes(), resolvedId);
      const reconciled = reconcilePendingVotesIntoDb(
        normalizeDatabase(data.db, resolvedId),
        schoolQueue
      );
      saveDatabase(reconciled, true, resolvedId);
    }
    return data;
  } catch {
    return null;
  } finally {
    if (syncLocalOnSuccess) {
      localMutationInFlightCount = Math.max(0, localMutationInFlightCount - 1);
    }
  }
}

export async function apiFetchHybridSync(
  schoolId: string = loadActiveSchoolId(),
  since?: string | null
): Promise<HybridSyncResponse | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }
  try {
    const params = new URLSearchParams({ schoolId });
    const safeSince = computeOverlapSinceTimestamp(since, 2000);
    if (safeSince) {
      params.set('since', safeSince);
    }
    const res = await fetch(`${HYBRID_SYNC_ENDPOINT}?${params.toString()}`, {
      cache: 'no-store',
    });
    if (!res.ok || !isJsonResponse(res)) {
      return null;
    }
    const data = (await res.json()) as HybridSyncResponse;
    if (isHybridServerFallback(data, res.status) || !data?.ok) {
      if (isHybridServerFallback(data, res.status)) {
        serverBackendStatus = 'unavailable';
      }
      return null;
    }
    serverBackendStatus = 'ready';
    return data;
  } catch {
    return null;
  }
}

export async function apiLookupVoter(
  nisInput: string,
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; found: boolean; voter?: Voter; alreadyVoted?: boolean } | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }
  try {
    const params = new URLSearchParams({
      action: 'lookup-voter',
      schoolId,
      nis: nisInput.trim(),
    });
    const res = await fetch(`${HYBRID_SYNC_ENDPOINT}?${params.toString()}`, {
      cache: 'no-store',
    });
    if (!res.ok || !isJsonResponse(res)) return null;
    const data = (await res.json()) as {
      ok: boolean;
      found: boolean;
      voter?: Voter;
      alreadyVoted?: boolean;
    };
    if (isHybridServerFallback(data, res.status) || !data?.ok) {
      if (isHybridServerFallback(data, res.status)) {
        serverBackendStatus = 'unavailable';
      }
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

export async function apiFetchLatestState(
  schoolId: string = loadActiveSchoolId()
): Promise<DatabaseState | null> {
  const payload = await apiFetchHybridSync(schoolId);
  if (!payload?.ok || !payload.db) return null;
  const schoolQueue = filterOfflineVotesBySchool(loadPendingOfflineVotes(), schoolId);
  const reconciled = reconcilePendingVotesIntoDb(
    normalizeDatabase(payload.db, schoolId),
    schoolQueue
  );
  return saveDatabase(reconciled, true, schoolId);
}

export async function apiFetchSchools(): Promise<{
  ok: boolean;
  schools?: SchoolAccount[];
} | null> {
  const payload = await apiFetchHybridSync(loadActiveSchoolId());
  if (!payload?.ok) return null;
  return { ok: true, schools: payload.schools || [] };
}

export async function apiRegisterSchool(
  school: SchoolAccount,
  initialAdmin: AdminUser
): Promise<{ ok: boolean; syncTimestamp?: string; school?: SchoolAccount; error?: string } | null> {
  return callHybridSyncEndpoint(
    'POST',
    { action: 'REGISTER_SCHOOL', school, initialAdmin },
    false,
    school.id
  );
}

export async function apiUpdateSchoolStatus(
  schoolId: string,
  status: SchoolStatus,
  masterEmail: string,
  rejectionReason?: string
): Promise<{ ok: boolean; syncTimestamp?: string; school?: SchoolAccount; error?: string } | null> {
  return callHybridSyncEndpoint(
    'PUT',
    { action: 'UPDATE_SCHOOL_STATUS', schoolId, status, masterEmail, rejectionReason },
    false,
    schoolId
  );
}

export async function apiDeleteSchool(
  schoolId: string,
  masterEmail: string
): Promise<{ ok: boolean; syncTimestamp?: string; error?: string } | null> {
  return callHybridSyncEndpoint(
    'DELETE',
    { action: 'DELETE_SCHOOL', schoolId, masterEmail },
    false,
    schoolId
  );
}

export async function apiSchoolLogin(
  username: string,
  password: string,
  schoolId?: string
): Promise<{
  ok: boolean;
  syncTimestamp?: string;
  admin?: AdminUser;
  school?: SchoolAccount;
  db?: DatabaseState;
  error?: string;
} | null> {
  return callHybridSyncEndpoint(
    'POST',
    { action: 'SCHOOL_LOGIN', schoolId, username, password },
    true,
    schoolId
  );
}

export async function apiFetchMasterSettings(): Promise<{
  ok: boolean;
  settings?: MasterPlatformSettings;
} | null> {
  const payload = await apiFetchHybridSync(loadActiveSchoolId());
  if (!payload?.ok) return null;
  return { ok: true, settings: payload.masterSettings };
}

export async function apiUpdateMasterSettings(
  settings: MasterPlatformSettings,
  masterEmail: string
): Promise<{
  ok: boolean;
  syncTimestamp?: string;
  settings?: MasterPlatformSettings;
  error?: string;
} | null> {
  return callHybridSyncEndpoint(
    'PUT',
    { action: 'UPDATE_MASTER_SETTINGS', settings, masterEmail },
    false
  );
}

export async function apiCastVote(
  voterId: string,
  candidateId: string,
  schoolId: string = loadActiveSchoolId()
): Promise<{
  ok: boolean;
  syncTimestamp?: string;
  db?: DatabaseState;
  receipt?: VoteReceipt;
  error?: string;
} | null> {
  return callHybridSyncEndpoint(
    'POST',
    { action: 'CAST_VOTE', schoolId, voterId, candidateId },
    true,
    schoolId
  );
}

export async function apiUpdateVoters(
  voters: Voter[],
  actorName: string,
  actorRole: AdminRole | 'SYSTEM',
  action: string,
  detail: string,
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string; db?: DatabaseState } | null> {
  return callHybridSyncEndpoint(
    'POST',
    {
      action: 'UPDATE_VOTERS',
      schoolId,
      voters,
      actorName,
      actorRole,
      logAction: action,
      detail,
    },
    true,
    schoolId
  );
}

export async function apiEditVoter(
  voterId: string,
  payload: {
    nis: string;
    name: string;
    kelas: string;
    hasVoted: boolean;
    votedCandidateId?: string;
  },
  actorName: string,
  actorRole: AdminRole,
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string; db?: DatabaseState; error?: string } | null> {
  return callHybridSyncEndpoint(
    'PUT',
    {
      action: 'EDIT_VOTER',
      schoolId,
      voterId,
      ...payload,
      actorName,
      actorRole,
    },
    false,
    schoolId
  );
}

export async function apiUpdateCandidates(
  candidates: Candidate[],
  actorName: string,
  actorRole: AdminRole | 'SYSTEM',
  action: string,
  detail: string,
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string; db?: DatabaseState } | null> {
  return callHybridSyncEndpoint(
    'POST',
    {
      action: 'UPDATE_CANDIDATES',
      schoolId,
      candidates,
      actorName,
      actorRole,
      logAction: action,
      detail,
    },
    true,
    schoolId
  );
}

export async function apiUpdateAdmins(
  admins: AdminUser[],
  actorName: string,
  actorRole: AdminRole | 'SYSTEM',
  action: string,
  detail: string,
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string; db?: DatabaseState } | null> {
  return callHybridSyncEndpoint(
    'POST',
    {
      action: 'UPDATE_ADMINS',
      schoolId,
      admins,
      actorName,
      actorRole,
      logAction: action,
      detail,
    },
    true,
    schoolId
  );
}

export async function apiUpdateSettings(
  settings: ElectionSettings,
  actorName: string,
  actorRole: AdminRole | 'SYSTEM',
  action: string,
  detail: string,
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string; db?: DatabaseState } | null> {
  return callHybridSyncEndpoint(
    'PUT',
    {
      action: 'UPDATE_SETTINGS',
      schoolId,
      settings,
      actorName,
      actorRole,
      logAction: action,
      detail,
    },
    true,
    schoolId
  );
}

export async function apiRestoreDatabase(
  dbState: DatabaseState,
  preserveTimestamp = false,
  schoolId: string = dbState.schoolId || loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string; db?: DatabaseState } | null> {
  return callHybridSyncEndpoint(
    'POST',
    {
      action: 'RESTORE_DATABASE',
      schoolId,
      db: { ...dbState, schoolId },
      preserveTimestamp,
    },
    !preserveTimestamp,
    schoolId
  );
}

export async function apiLogAdminLogin(
  actorName: string,
  actorRole: AdminRole,
  detail: string,
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string; db?: DatabaseState } | null> {
  return callHybridSyncEndpoint(
    'POST',
    { action: 'LOG_ADMIN_LOGIN', schoolId, actorName, actorRole, detail },
    false,
    schoolId
  );
}

export async function apiAdminQrLogin(
  qrPayload: string,
  schoolId?: string
): Promise<{
  ok: boolean;
  syncTimestamp?: string;
  schoolId?: string;
  school?: SchoolAccount;
  admin?: AdminUser;
  db?: DatabaseState;
  error?: string;
} | null> {
  return callHybridSyncEndpoint(
    'POST',
    { action: 'ADMIN_QR_LOGIN', schoolId, qrPayload },
    true,
    schoolId
  );
}

export async function apiResetElection(
  actor: AdminUser,
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string; db?: DatabaseState } | null> {
  return callHybridSyncEndpoint(
    'POST',
    { action: 'RESET_ELECTION', schoolId, actor },
    true,
    schoolId
  );
}

export async function apiToggleSecretMode(
  hideLiveResults: boolean,
  actorName: string,
  actorRole: AdminRole | 'SYSTEM',
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string; db?: DatabaseState } | null> {
  return callHybridSyncEndpoint(
    'PUT',
    { action: 'TOGGLE_SECRET_MODE', schoolId, hideLiveResults, actorName, actorRole },
    true,
    schoolId
  );
}

export async function apiRequestForgotPassword(
  username: string,
  whatsappNumber: string,
  schoolId?: string
): Promise<{
  ok: boolean;
  syncTimestamp?: string;
  schoolId?: string;
  error?: string;
  db?: DatabaseState;
  maskedWhatsapp?: string;
  waUrl?: string;
  otpPreview?: string;
  adminFullName?: string;
  role?: AdminRole;
} | null> {
  return callHybridSyncEndpoint(
    'POST',
    { action: 'FORGOT_PASSWORD_REQUEST', schoolId, username, whatsappNumber },
    true,
    schoolId
  );
}

export async function apiResetForgotPassword(
  username: string,
  otp: string,
  newPassword: string,
  schoolId?: string
): Promise<{
  ok: boolean;
  syncTimestamp?: string;
  schoolId?: string;
  error?: string;
  db?: DatabaseState;
} | null> {
  return callHybridSyncEndpoint(
    'POST',
    { action: 'FORGOT_PASSWORD_RESET', schoolId, username, otp, newPassword },
    true,
    schoolId
  );
}

export async function apiClaimProDemo(
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string; school?: SchoolAccount; error?: string } | null> {
  return callHybridSyncEndpoint('POST', { action: 'CLAIM_PRO_DEMO', schoolId }, false, schoolId);
}

export async function apiDismissProDemo(
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string; school?: SchoolAccount; error?: string } | null> {
  return callHybridSyncEndpoint('POST', { action: 'DISMISS_PRO_DEMO', schoolId }, false, schoolId);
}

export async function apiExpireProToReguler(
  schoolId: string = loadActiveSchoolId()
): Promise<{
  ok: boolean;
  syncTimestamp?: string;
  school?: SchoolAccount;
  db?: DatabaseState;
  error?: string;
} | null> {
  return callHybridSyncEndpoint(
    'POST',
    { action: 'EXPIRE_PRO_TO_REGULER', schoolId },
    true,
    schoolId
  );
}

export async function apiSubmitProRequest(
  schoolId: string,
  request: Partial<ProUpgradeRequest>
): Promise<{ ok: boolean; syncTimestamp?: string; request?: ProUpgradeRequest; error?: string } | null> {
  return callHybridSyncEndpoint(
    'POST',
    { action: 'SUBMIT_PRO_REQUEST', schoolId, request },
    false,
    schoolId
  );
}

export async function apiReviewProRequest(params: {
  requestId: string;
  decision: 'approved' | 'rejected';
  masterEmail: string;
  rejectionReason?: string;
}): Promise<{
  ok: boolean;
  syncTimestamp?: string;
  request?: ProUpgradeRequest;
  school?: SchoolAccount;
  error?: string;
} | null> {
  return callHybridSyncEndpoint('PUT', { action: 'REVIEW_PRO_REQUEST', ...params }, false);
}

export async function apiMarkProNotificationsRead(
  schoolId: string = loadActiveSchoolId()
): Promise<{ ok: boolean; syncTimestamp?: string } | null> {
  return callHybridSyncEndpoint(
    'PUT',
    { action: 'MARK_PRO_NOTIFICATIONS_READ', schoolId },
    false,
    schoolId
  );
}

export async function apiUpsertProConfig(params: {
  masterEmail: string;
  proPackages?: ProPackage[];
  proPaymentMethods?: ProPaymentMethod[];
}): Promise<{
  ok: boolean;
  syncTimestamp?: string;
  proPackages?: ProPackage[];
  proPaymentMethods?: ProPaymentMethod[];
  error?: string;
} | null> {
  return callHybridSyncEndpoint('PUT', { action: 'UPSERT_PRO_CONFIG', ...params }, false);
}

export async function apiSetSchoolPlan(params: {
  schoolId: string;
  planTier: SchoolPlanTier;
  masterEmail: string;
  packageId?: string;
  packageName?: string;
  durationDays?: number;
}): Promise<{
  ok: boolean;
  syncTimestamp?: string;
  school?: SchoolAccount;
  error?: string;
} | null> {
  return callHybridSyncEndpoint(
    'PUT',
    { action: 'SET_SCHOOL_PLAN', ...params },
    false,
    params.schoolId
  );
}

export async function apiSendChatMessage(params: {
  schoolId: string;
  schoolName?: string;
  senderRole: ChatSenderRole;
  senderName: string;
  message: string;
}): Promise<{
  ok: boolean;
  syncTimestamp?: string;
  message?: SupportChatMessage;
  error?: string;
} | null> {
  return callHybridSyncEndpoint(
    'POST',
    { action: 'SEND_CHAT_MESSAGE', ...params },
    false,
    params.schoolId
  );
}

export async function apiMarkChatRead(params: {
  schoolId: string;
  readerRole: ChatSenderRole;
}): Promise<{ ok: boolean; syncTimestamp?: string } | null> {
  return callHybridSyncEndpoint(
    'PUT',
    { action: 'MARK_CHAT_READ', ...params },
    false,
    params.schoolId
  );
}
