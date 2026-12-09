import { initializeApp, onLog } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  disableNetwork,
  doc,
  enableNetwork,
  getDoc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  AdminUser,
  AuditLogEntry,
  Candidate,
  DatabaseState,
  ElectionSettings,
  MasterPlatformSettings,
  ProPackage,
  ProPaymentMethod,
  ProUpgradeRequest,
  SchoolAccount,
  SupportChatMessage,
  ThemeSurface,
  Voter,
  VoterLoginMode,
} from '../types/evoting';
import {
  formatFirebaseAuthError,
  getQuotaCooldownUntilMs,
  isFirestoreQuotaError,
  isQuotaCooldownActive,
  loadQuotaCooldownUntil,
  recordFirestoreQuotaOps,
  saveQuotaCooldownUntil,
} from '../utils/firebaseSyncLogic';
import {
  sanitizeAdminsForRelay,
  sanitizeSchoolsForRelay,
  stripUndefinedDeep,
} from '../utils/hybridSyncLogic';
import {
  CANONICAL_DEFAULT_SCHOOL_ID,
  DEFAULT_MASTER_SETTINGS,
  isValidSchoolId,
} from '../utils/schoolRegistry';
import { DEFAULT_PAYMENT_METHODS, DEFAULT_PRO_PACKAGES } from '../utils/subscriptionLogic';
import { loadActiveSchoolId, normalizeDatabase } from '../utils/storage';

export const FIRESTORE_PROJECT_ID =
  (firebaseConfig as { projectId?: string }).projectId || 'gen-lang-client-0680921408';

export const FIRESTORE_DATABASE_ID =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  'ai-studio-evotingosissiste-88f70507-a0c9-4611-90fb-cc689f7c3b12';

export const CANONICAL_ELECTION_ID = 'osis_main';
export const SHARED_WORKSPACE_OWNER_ID = 'osis_shared_workspace';

// Hybrid Architecture: Firestore is used as `sync_signals/global` when Cloud SQL is configured,
// and as automatic multi-device real-time Cloud Relay when Cloud SQL env vars are unconfigured on Netlify.
export const SYNC_SIGNALS_COLLECTION = 'sync_signals';
export const GLOBAL_SIGNAL_DOC_ID = 'global';
export const CLOUD_RELAY_COLLECTION = 'cloud_relay';
export const CLOUD_RELAY_PLATFORM_DOC_ID = 'platform';
export const CLOUD_RELAY_WORKSPACES_COLLECTION = 'cloud_relay_workspaces';
const DEVICE_SESSION_STORAGE_KEY = 'osis_evoting_device_session_id_v1';

function createOrLoadDeviceSessionId(): string {
  if (typeof window === 'undefined') {
    return `srv_${Date.now().toString(36)}`;
  }
  try {
    const existing = (window.sessionStorage.getItem(DEVICE_SESSION_STORAGE_KEY) || '').trim();
    if (existing && /^[a-zA-Z0-9_-]{4,128}$/.test(existing)) {
      return existing;
    }
    const randomPart =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
        : Math.random().toString(36).slice(2, 12);
    const created = `dev_${Date.now().toString(36)}_${randomPart}`.slice(0, 64);
    window.sessionStorage.setItem(DEVICE_SESSION_STORAGE_KEY, created);
    return created;
  } catch {
    return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export const CLIENT_DEVICE_SESSION_ID = createOrLoadDeviceSessionId();

const app = initializeApp(firebaseConfig);
export const firestoreDb = getFirestore(app, FIRESTORE_DATABASE_ID);
export const auth = getAuth(app);

async function testFirestoreConnection(): Promise<void> {
  if (isQuotaCooldownActive(loadQuotaCooldownUntil())) return;
  try {
    await getDocFromServer(doc(firestoreDb, SYNC_SIGNALS_COLLECTION, GLOBAL_SIGNAL_DOC_ID));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  void testFirestoreConnection();
}

type QuotaListener = (err: Error) => void;
const quotaWaiters = new Set<QuotaListener>();
const quotaSubscribers = new Set<(untilMs: number) => void>();

export function onFirestoreQuotaExhausted(cb: (untilMs: number) => void): () => void {
  quotaSubscribers.add(cb);
  return () => quotaSubscribers.delete(cb);
}

export async function resetFirestoreQuotaAndEnableNetwork(): Promise<void> {
  saveQuotaCooldownUntil(null);
  await enableNetwork(firestoreDb);
}

if (isQuotaCooldownActive(loadQuotaCooldownUntil())) {
  void disableNetwork(firestoreDb);
}

onLog(
  (log) => {
    if (isFirestoreQuotaError(log.message)) {
      const untilMs = getQuotaCooldownUntilMs();
      saveQuotaCooldownUntil(untilMs);
      void disableNetwork(firestoreDb);
      const err = new Error(
        log.message || 'FirebaseError: [code=resource-exhausted]: Quota limit exceeded.'
      );
      for (const rejectWaiter of Array.from(quotaWaiters)) {
        rejectWaiter(err);
      }
      for (const sub of Array.from(quotaSubscribers)) {
        sub(untilMs);
      }
    }
  },
  { level: 'error' }
);

async function runFirestoreWrite<T>(operation: () => Promise<T>, timeoutMs = 10000): Promise<T> {
  const cooldownUntil = loadQuotaCooldownUntil();
  if (isQuotaCooldownActive(cooldownUntil)) {
    void disableNetwork(firestoreDb);
    throw new Error(
      'FirebaseError: [code=resource-exhausted]: Quota limit exceeded. Sinyal Firestore dijeda sementara.'
    );
  }

  let timer: number | undefined;
  let waiter: QuotaListener | undefined;

  try {
    const guardPromise = new Promise<never>((_, reject) => {
      waiter = (err: Error) => reject(err);
      quotaWaiters.add(waiter);
      if (typeof window !== 'undefined') {
        timer = window.setTimeout(() => {
          reject(new Error('Pengiriman sinyal Firestore melebihi batas waktu.'));
        }, timeoutMs);
      }
    });

    return await Promise.race([operation(), guardPromise]);
  } finally {
    if (timer !== undefined && typeof window !== 'undefined') {
      window.clearTimeout(timer);
    }
    if (waiter) {
      quotaWaiters.delete(waiter);
    }
  }
}

export const SCOPES = ['https://www.googleapis.com/auth/spreadsheets'] as const;

const googleProvider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  googleProvider.addScope(scope);
}
googleProvider.setCustomParameters({ prompt: 'select_account' });

// In-memory cache ONLY for Google OAuth access token (never persist to localStorage/sessionStorage)
let cachedAccessToken: string | null = null;
let isSigningIn = false;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Signal Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function initAuthListener(
  onUpdate: (state: { user: User | null; accessToken: string | null }) => void
): Unsubscribe {
  return onAuthStateChanged(auth, (user) => {
    if (user) {
      if (cachedAccessToken) {
        onUpdate({ user, accessToken: cachedAccessToken });
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onUpdate({ user, accessToken: null });
      }
    } else {
      cachedAccessToken = null;
      onUpdate({ user: null, accessToken: null });
    }
  });
}

export async function googleSignIn(
  loginHint?: string
): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningIn = true;
    const customParams: Record<string, string> = { prompt: 'select_account' };
    if (loginHint && loginHint.trim()) {
      customParams.login_hint = loginHint.trim();
    }
    googleProvider.setCustomParameters(customParams);
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Gagal mendapatkan token akses Google dari sesi masuk.');
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (err) {
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    throw new Error(formatFirebaseAuthError(err, host));
  } finally {
    isSigningIn = false;
  }
}

export async function getAccessToken(): Promise<string | null> {
  return cachedAccessToken;
}

export async function googleSignOut(): Promise<void> {
  cachedAccessToken = null;
  await signOut(auth);
}

const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

export function sanitizeDocId(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned && ID_PATTERN.test(cleaned) ? cleaned : fallback;
}

export function getSharedElectionId(schoolId?: string): string {
  const candidate = (schoolId || loadActiveSchoolId() || CANONICAL_DEFAULT_SCHOOL_ID).trim();
  return isValidSchoolId(candidate) ? candidate : CANONICAL_ELECTION_ID;
}

export function getUserElectionId(_user?: User | null, schoolId?: string): string {
  return getSharedElectionId(schoolId);
}

export interface SheetLinkDoc {
  id: string;
  ownerId: string;
  spreadsheetId: string;
  spreadsheetTitle: string;
  sheetName: string;
  purpose: 'dpt_import' | 'results_export' | 'both';
  spreadsheetUrl: string;
  updatedAt?: unknown;
}

export interface CloudElectionSummary {
  id: string;
  ownerId: string;
  schoolName: string;
  academicYear: string;
  electionTitle: string;
  isBoothOpen: boolean;
  hideLiveResults: boolean;
  totalDpt: number;
  totalVoted: number;
  totalValidVotes: number;
  startTime: string;
  endTime: string;
  logoUrl: string;
  themePresetId: string;
  themePrimaryColor: string;
  themeSecondaryColor: string;
  themeAccentColor: string;
  themeSurfaceMode: ThemeSurface;
  voterLoginMode?: VoterLoginMode;
  candidateVotes?: Record<string, number>;
  gradeTotals?: Record<string, number>;
  gradeVoted?: Record<string, number>;
  clientUpdatedAt: number;
  status: 'draft' | 'active' | 'closed';
  isLocalOptimistic?: boolean;
}

export interface HybridSyncSignalPayload {
  updatedBy: string;
  lastUpdatedMs: number;
  hasPendingWrites: boolean;
  fromCache: boolean;
}

function extractTimestampMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  if (raw instanceof Date) {
    return raw.getTime();
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
    if (typeof obj.toMillis === 'function') {
      const ms = obj.toMillis();
      return Number.isFinite(ms) ? ms : 0;
    }
    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      const ns = typeof obj.nanoseconds === 'number' ? obj.nanoseconds : 0;
      return Math.round(obj.seconds * 1000 + ns / 1_000_000);
    }
  }
  return 0;
}

/**
 * Publishes a tiny signal to `sync_signals/global` AFTER Cloud SQL PostgreSQL
 * confirms a successful write. Never stores primary election data in Firestore.
 */
export async function publishHybridSyncSignal(
  sessionId: string = CLIENT_DEVICE_SESSION_ID
): Promise<{ ok: boolean; updatedBy: string }> {
  const safeSessionId = sanitizeDocId(sessionId, CLIENT_DEVICE_SESSION_ID);
  const signalRef = doc(firestoreDb, SYNC_SIGNALS_COLLECTION, GLOBAL_SIGNAL_DOC_ID);
  const path = `${SYNC_SIGNALS_COLLECTION}/${GLOBAL_SIGNAL_DOC_ID}`;

  try {
    await runFirestoreWrite(() =>
      setDoc(signalRef, {
        last_updated: serverTimestamp(),
        updated_by: safeSessionId,
      })
    );
    recordFirestoreQuotaOps({ writes: 1 }, 'Sinyal Pembaruan (sync_signals/global)');
    return { ok: true, updatedBy: safeSessionId };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Listens solely to `sync_signals/global` to detect remote Cloud SQL mutations
 * and trigger an incremental `?since=` fetch on receiving devices.
 */
export function subscribeHybridSyncSignal(
  onSignal: (signal: HybridSyncSignalPayload) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const signalRef = doc(firestoreDb, SYNC_SIGNALS_COLLECTION, GLOBAL_SIGNAL_DOC_ID);
  const path = `${SYNC_SIGNALS_COLLECTION}/${GLOBAL_SIGNAL_DOC_ID}`;

  return onSnapshot(
    signalRef,
    { includeMetadataChanges: false },
    (snap) => {
      if (!snap.exists()) {
        return;
      }
      if (!snap.metadata.fromCache) {
        recordFirestoreQuotaOps({ reads: 1 }, 'Sinyal Real-Time (sync_signals/global)');
      }
      const data = snap.data() as { last_updated?: unknown; updated_by?: unknown } | undefined;
      const updatedBy = typeof data?.updated_by === 'string' ? data.updated_by.trim() : '';
      const lastUpdatedMs = extractTimestampMs(data?.last_updated);

      onSignal({
        updatedBy,
        lastUpdatedMs,
        hasPendingWrites: snap.metadata.hasPendingWrites,
        fromCache: snap.metadata.fromCache,
      });
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

// --- Automatic Multi-Device Real-Time Cloud Relay (used ONLY when Cloud SQL env vars are unconfigured) ---

export interface CloudRelayPlatformData {
  masterSettings: MasterPlatformSettings;
  schools: SchoolAccount[];
  proPackages: ProPackage[];
  proPaymentMethods: ProPaymentMethod[];
  proRequests: ProUpgradeRequest[];
  supportMessages: SupportChatMessage[];
  updatedBy: string;
  updatedAtMs: number;
}

export interface CloudRelayWorkspaceData {
  schoolId: string;
  settings: ElectionSettings;
  admins: AdminUser[];
  candidates: Candidate[];
  voters: Voter[];
  auditLogs: AuditLogEntry[];
  updatedBy: string;
  updatedAtMs: number;
}

function parseCloudRelayPlatformDoc(raw: Record<string, unknown>): CloudRelayPlatformData {
  return {
    masterSettings:
      raw.masterSettings && typeof raw.masterSettings === 'object'
        ? { ...DEFAULT_MASTER_SETTINGS, ...(raw.masterSettings as MasterPlatformSettings) }
        : DEFAULT_MASTER_SETTINGS,
    schools: Array.isArray(raw.schools) ? (raw.schools as SchoolAccount[]) : [],
    proPackages:
      Array.isArray(raw.proPackages) && raw.proPackages.length > 0
        ? (raw.proPackages as ProPackage[])
        : DEFAULT_PRO_PACKAGES,
    proPaymentMethods:
      Array.isArray(raw.proPaymentMethods) && raw.proPaymentMethods.length > 0
        ? (raw.proPaymentMethods as ProPaymentMethod[])
        : DEFAULT_PAYMENT_METHODS,
    proRequests: Array.isArray(raw.proRequests) ? (raw.proRequests as ProUpgradeRequest[]) : [],
    supportMessages: Array.isArray(raw.supportMessages)
      ? (raw.supportMessages as SupportChatMessage[])
      : [],
    updatedBy: typeof raw.updated_by === 'string' ? raw.updated_by : '',
    updatedAtMs: extractTimestampMs(raw.updated_at),
  };
}

function serializeCloudRelayPlatformDoc(
  data: Omit<CloudRelayPlatformData, 'updatedBy' | 'updatedAtMs'>
) {
  return stripUndefinedDeep({
    masterSettings: data.masterSettings || DEFAULT_MASTER_SETTINGS,
    schools: sanitizeSchoolsForRelay(data.schools || []).slice(0, 500),
    proPackages: (data.proPackages || DEFAULT_PRO_PACKAGES).slice(0, 100),
    proPaymentMethods: (data.proPaymentMethods || DEFAULT_PAYMENT_METHODS).slice(0, 100),
    proRequests: (data.proRequests || []).slice(0, 250),
    supportMessages: (data.supportMessages || []).slice(-400),
    updated_by: sanitizeDocId(CLIENT_DEVICE_SESSION_ID, 'dev_relay'),
    updated_at: serverTimestamp(),
  });
}

function parseCloudRelayWorkspaceDoc(
  schoolId: string,
  raw: Record<string, unknown>
): CloudRelayWorkspaceData {
  const normalized = normalizeDatabase(
    {
      schoolId,
      settings: raw.settings as ElectionSettings | undefined,
      admins: Array.isArray(raw.admins) ? (raw.admins as AdminUser[]) : undefined,
      candidates: Array.isArray(raw.candidates) ? (raw.candidates as Candidate[]) : undefined,
      voters: Array.isArray(raw.voters) ? (raw.voters as Voter[]) : undefined,
      auditLogs: Array.isArray(raw.auditLogs) ? (raw.auditLogs as AuditLogEntry[]) : undefined,
      lastUpdated: extractTimestampMs(raw.updated_at) || Date.now(),
    },
    schoolId
  );

  return {
    schoolId,
    settings: normalized.settings,
    admins: normalized.admins,
    candidates: normalized.candidates,
    voters: normalized.voters,
    auditLogs: normalized.auditLogs,
    updatedBy: typeof raw.updated_by === 'string' ? raw.updated_by : '',
    updatedAtMs: extractTimestampMs(raw.updated_at),
  };
}

function serializeCloudRelayWorkspaceDoc(schoolId: string, dbState: DatabaseState) {
  return stripUndefinedDeep({
    schoolId,
    settings: dbState.settings,
    admins: sanitizeAdminsForRelay(dbState.admins || []).slice(0, 200),
    candidates: (dbState.candidates || []).slice(0, 50),
    voters: (dbState.voters || []).slice(0, 5000),
    auditLogs: (dbState.auditLogs || []).slice(0, 150),
    updated_by: sanitizeDocId(CLIENT_DEVICE_SESSION_ID, 'dev_relay'),
    updated_at: serverTimestamp(),
  });
}

export async function fetchCloudRelayPlatform(): Promise<CloudRelayPlatformData | null> {
  const path = `${CLOUD_RELAY_COLLECTION}/${CLOUD_RELAY_PLATFORM_DOC_ID}`;
  const docRef = doc(firestoreDb, CLOUD_RELAY_COLLECTION, CLOUD_RELAY_PLATFORM_DOC_ID);
  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    recordFirestoreQuotaOps({ reads: 1 }, 'Cloud Relay Platform (Baca)');
    return parseCloudRelayPlatformDoc(snap.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function ensureCloudRelayPlatformInitialized(
  fallback: Omit<CloudRelayPlatformData, 'updatedBy' | 'updatedAtMs'>
): Promise<CloudRelayPlatformData> {
  const path = `${CLOUD_RELAY_COLLECTION}/${CLOUD_RELAY_PLATFORM_DOC_ID}`;
  const docRef = doc(firestoreDb, CLOUD_RELAY_COLLECTION, CLOUD_RELAY_PLATFORM_DOC_ID);
  try {
    const result = await runFirestoreWrite(() =>
      runTransaction(firestoreDb, async (tx) => {
        const snap = await tx.get(docRef);
        if (snap.exists()) {
          return parseCloudRelayPlatformDoc(snap.data() as Record<string, unknown>);
        }
        const payload = serializeCloudRelayPlatformDoc(fallback);
        tx.set(docRef, payload);
        return {
          ...fallback,
          schools: payload.schools as SchoolAccount[],
          updatedBy: CLIENT_DEVICE_SESSION_ID,
          updatedAtMs: Date.now(),
        };
      })
    );
    recordFirestoreQuotaOps({ reads: 1, writes: 1 }, 'Cloud Relay Platform (Inisialisasi)');
    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function mutateCloudRelayPlatform(
  fallback: Omit<CloudRelayPlatformData, 'updatedBy' | 'updatedAtMs'>,
  updater: (
    current: Omit<CloudRelayPlatformData, 'updatedBy' | 'updatedAtMs'>
  ) => Omit<CloudRelayPlatformData, 'updatedBy' | 'updatedAtMs'> | null
): Promise<CloudRelayPlatformData | null> {
  const path = `${CLOUD_RELAY_COLLECTION}/${CLOUD_RELAY_PLATFORM_DOC_ID}`;
  const docRef = doc(firestoreDb, CLOUD_RELAY_COLLECTION, CLOUD_RELAY_PLATFORM_DOC_ID);
  try {
    let wrote = false;
    const result = await runFirestoreWrite(() =>
      runTransaction(firestoreDb, async (tx) => {
        const snap = await tx.get(docRef);
        const currentBase: Omit<CloudRelayPlatformData, 'updatedBy' | 'updatedAtMs'> = snap.exists()
          ? parseCloudRelayPlatformDoc(snap.data() as Record<string, unknown>)
          : fallback;
        const next = updater({
          masterSettings: currentBase.masterSettings,
          schools: currentBase.schools,
          proPackages: currentBase.proPackages,
          proPaymentMethods: currentBase.proPaymentMethods,
          proRequests: currentBase.proRequests,
          supportMessages: currentBase.supportMessages,
        });
        if (!next) {
          return null;
        }
        const payload = serializeCloudRelayPlatformDoc(next);
        tx.set(docRef, payload);
        wrote = true;
        return {
          ...next,
          schools: payload.schools as SchoolAccount[],
          updatedBy: CLIENT_DEVICE_SESSION_ID,
          updatedAtMs: Date.now(),
        };
      })
    );
    recordFirestoreQuotaOps(
      wrote ? { reads: 1, writes: 1 } : { reads: 1 },
      'Cloud Relay Platform (Mutasi)'
    );
    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeCloudRelayPlatform(
  onData: (data: CloudRelayPlatformData | null, meta: { fromCache: boolean }) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `${CLOUD_RELAY_COLLECTION}/${CLOUD_RELAY_PLATFORM_DOC_ID}`;
  const docRef = doc(firestoreDb, CLOUD_RELAY_COLLECTION, CLOUD_RELAY_PLATFORM_DOC_ID);

  return onSnapshot(
    docRef,
    { includeMetadataChanges: false },
    (snap) => {
      if (snap.metadata.hasPendingWrites) {
        return;
      }
      if (!snap.metadata.fromCache) {
        recordFirestoreQuotaOps({ reads: 1 }, 'Cloud Relay Platform (Real-Time)');
      }
      if (!snap.exists()) {
        onData(null, { fromCache: snap.metadata.fromCache });
        return;
      }
      onData(parseCloudRelayPlatformDoc(snap.data() as Record<string, unknown>), {
        fromCache: snap.metadata.fromCache,
      });
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export async function fetchCloudRelayWorkspace(
  schoolId: string
): Promise<CloudRelayWorkspaceData | null> {
  if (!isValidSchoolId(schoolId)) return null;
  const path = `${CLOUD_RELAY_WORKSPACES_COLLECTION}/${schoolId}`;
  const docRef = doc(firestoreDb, CLOUD_RELAY_WORKSPACES_COLLECTION, schoolId);
  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    recordFirestoreQuotaOps({ reads: 1 }, `Cloud Relay Sekolah (${schoolId})`);
    return parseCloudRelayWorkspaceDoc(schoolId, snap.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function ensureCloudRelayWorkspaceInitialized(
  schoolId: string,
  fallbackDb: DatabaseState
): Promise<CloudRelayWorkspaceData> {
  const safeId = isValidSchoolId(schoolId) ? schoolId : CANONICAL_DEFAULT_SCHOOL_ID;
  const path = `${CLOUD_RELAY_WORKSPACES_COLLECTION}/${safeId}`;
  const docRef = doc(firestoreDb, CLOUD_RELAY_WORKSPACES_COLLECTION, safeId);
  try {
    const result = await runFirestoreWrite(() =>
      runTransaction(firestoreDb, async (tx) => {
        const snap = await tx.get(docRef);
        if (snap.exists()) {
          return parseCloudRelayWorkspaceDoc(safeId, snap.data() as Record<string, unknown>);
        }
        const payload = serializeCloudRelayWorkspaceDoc(safeId, fallbackDb);
        tx.set(docRef, payload);
        return parseCloudRelayWorkspaceDoc(safeId, payload as Record<string, unknown>);
      })
    );
    recordFirestoreQuotaOps({ reads: 1, writes: 1 }, `Cloud Relay Sekolah (${safeId})`);
    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function mutateCloudRelayWorkspace(
  schoolId: string,
  fallbackDb: DatabaseState,
  updater: (current: DatabaseState) => DatabaseState | null
): Promise<CloudRelayWorkspaceData | null> {
  const safeId = isValidSchoolId(schoolId) ? schoolId : CANONICAL_DEFAULT_SCHOOL_ID;
  const path = `${CLOUD_RELAY_WORKSPACES_COLLECTION}/${safeId}`;
  const docRef = doc(firestoreDb, CLOUD_RELAY_WORKSPACES_COLLECTION, safeId);
  try {
    let wrote = false;
    const result = await runFirestoreWrite(() =>
      runTransaction(firestoreDb, async (tx) => {
        const snap = await tx.get(docRef);
        const currentParsed = snap.exists()
          ? parseCloudRelayWorkspaceDoc(safeId, snap.data() as Record<string, unknown>)
          : null;
        const currentDb: DatabaseState = currentParsed
          ? {
              schoolId: safeId,
              settings: currentParsed.settings,
              admins: currentParsed.admins,
              candidates: currentParsed.candidates,
              voters: currentParsed.voters,
              auditLogs: currentParsed.auditLogs,
              lastUpdated: currentParsed.updatedAtMs || Date.now(),
            }
          : normalizeDatabase(fallbackDb, safeId);
        const nextDb = updater(currentDb);
        if (!nextDb) {
          return null;
        }
        const payload = serializeCloudRelayWorkspaceDoc(safeId, { ...nextDb, schoolId: safeId });
        tx.set(docRef, payload);
        wrote = true;
        return parseCloudRelayWorkspaceDoc(safeId, payload as Record<string, unknown>);
      })
    );
    recordFirestoreQuotaOps(
      wrote ? { reads: 1, writes: 1 } : { reads: 1 },
      `Cloud Relay Sekolah (${safeId})`
    );
    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeCloudRelayWorkspace(
  schoolId: string,
  onData: (data: CloudRelayWorkspaceData | null, meta: { fromCache: boolean }) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const safeId = isValidSchoolId(schoolId) ? schoolId : CANONICAL_DEFAULT_SCHOOL_ID;
  const path = `${CLOUD_RELAY_WORKSPACES_COLLECTION}/${safeId}`;
  const docRef = doc(firestoreDb, CLOUD_RELAY_WORKSPACES_COLLECTION, safeId);

  return onSnapshot(
    docRef,
    { includeMetadataChanges: false },
    (snap) => {
      if (snap.metadata.hasPendingWrites) {
        return;
      }
      if (!snap.metadata.fromCache) {
        recordFirestoreQuotaOps({ reads: 1 }, `Cloud Relay Sekolah (${safeId})`);
      }
      if (!snap.exists()) {
        onData(null, { fromCache: snap.metadata.fromCache });
        return;
      }
      onData(parseCloudRelayWorkspaceDoc(safeId, snap.data() as Record<string, unknown>), {
        fromCache: snap.metadata.fromCache,
      });
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

