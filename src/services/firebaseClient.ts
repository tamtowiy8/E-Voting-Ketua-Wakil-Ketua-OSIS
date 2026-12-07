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
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { ThemeSurface, VoterLoginMode } from '../types/evoting';
import {
  formatFirebaseAuthError,
  getQuotaCooldownUntilMs,
  isFirestoreQuotaError,
  isQuotaCooldownActive,
  loadQuotaCooldownUntil,
  recordFirestoreQuotaOps,
  saveQuotaCooldownUntil,
} from '../utils/firebaseSyncLogic';
import { CANONICAL_DEFAULT_SCHOOL_ID, isValidSchoolId } from '../utils/schoolRegistry';
import { loadActiveSchoolId } from '../utils/storage';

export const FIRESTORE_PROJECT_ID =
  (firebaseConfig as { projectId?: string }).projectId || 'gen-lang-client-0680921408';

export const FIRESTORE_DATABASE_ID =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  'ai-studio-evotingosissiste-88f70507-a0c9-4611-90fb-cc689f7c3b12';

export const CANONICAL_ELECTION_ID = 'osis_main';
export const SHARED_WORKSPACE_OWNER_ID = 'osis_shared_workspace';

// Hybrid Architecture: Firestore is used ONLY as a real-time update signal via `sync_signals/global`
export const SYNC_SIGNALS_COLLECTION = 'sync_signals';
export const GLOBAL_SIGNAL_DOC_ID = 'global';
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
