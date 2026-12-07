import { GoogleGenAI } from '@google/genai';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { SEED_DATABASE } from './src/data/seedData.ts';
import type {
  AdminRole,
  AdminUser,
  AuditLogEntry,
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
} from './src/types/evoting.ts';
import {
  addAuditLog,
  applyVoterEditInState,
  castVoteInState,
  ensureAdminQrTokens,
  generateSixDigitToken,
  isAdditionalVoter,
  maskWhatsappNumber,
  normalizeWhatsappNumber,
  resetElectionData,
  validateAdminQrLogin,
} from './src/utils/electionLogic.ts';
import { isValidGasWebAppUrl } from './src/utils/gasGenerator.ts';
import { isHtmlResponseText, parseGasPayloadText } from './src/utils/safeJson.ts';
import {
  CANONICAL_DEFAULT_SCHOOL_ID,
  canSchoolLogin,
  createInitialSchoolDatabase,
  createPasswordHash,
  DEFAULT_MASTER_SETTINGS,
  DEFAULT_SCHOOL_LOGO,
  DEFAULT_SCHOOL_RECORD,
  filterPanitiaForSchoolAdmin,
  isMasterAdminEmail,
  isValidSchoolId,
  resolveSchoolLoginAcrossWorkspaces,
  resolveSchoolQrLoginAcrossWorkspaces,
  transitionSchoolStatus,
  verifyPasswordCredential,
} from './src/utils/schoolRegistry.ts';
import {
  activatePaidProInSchool,
  activateProDemoInSchool,
  DEFAULT_PAYMENT_METHODS,
  DEFAULT_PRO_PACKAGES,
  dismissProDemoInSchool,
  enforceRegulerElectionSettings,
  getDefaultAppIdentity,
  getSchoolEntitlements,
  validateCandidateUpdateEntitlement,
  validateVoterUpdateEntitlement,
} from './src/utils/subscriptionLogic.ts';
import { DEFAULT_THEME, resolveTheme } from './src/utils/theme.ts';
import {
  getHybridSyncPayload,
  handleHybridActionRequest,
  isCloudSqlConfigured,
  lookupVoterInCloudSql,
} from './netlify/functions/_shared/cloudSql.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '.data');
const LEGACY_DATA_FILE = path.resolve(DATA_DIR, 'evoting-db.json');
const MULTI_TENANT_FILE = path.resolve(DATA_DIR, 'evoting-multitenant.json');
const TTS_CACHE_DIR = path.resolve(DATA_DIR, 'tts-cache');
const PORT = Number(process.env.PORT) || 3000;

interface MultiTenantStore {
  schools: Record<string, SchoolAccount>;
  workspaces: Record<string, DatabaseState>;
  masterSettings: MasterPlatformSettings;
  proPackages: ProPackage[];
  proPaymentMethods: ProPaymentMethod[];
  proRequests: ProUpgradeRequest[];
  supportMessages: SupportChatMessage[];
}

const ttsMemoryCache = new Map<string, string>();
let geminiTtsClient: GoogleGenAI | null = null;

function getGeminiTtsClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  if (!geminiTtsClient) {
    geminiTtsClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return geminiTtsClient;
}

function normalizeAdmins(rawAdmins: AdminUser[] | undefined, schoolId: string): AdminUser[] {
  const isCanonical = schoolId === CANONICAL_DEFAULT_SCHOOL_ID;
  const baseList =
    !Array.isArray(rawAdmins) || rawAdmins.length === 0
      ? isCanonical
        ? structuredClone(SEED_DATABASE.admins)
        : []
      : rawAdmins;

  const mapped = filterPanitiaForSchoolAdmin(baseList).map((admin) => {
    if (!isCanonical) {
      return {
        ...admin,
        schoolId,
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
      schoolId,
      username,
      password,
      fullName,
      whatsappNumber,
    };
  });

  return ensureAdminQrTokens(mapped).admins;
}

function normalizeState(
  raw: Partial<DatabaseState> | null | undefined,
  schoolId: string = CANONICAL_DEFAULT_SCHOOL_ID,
  schoolMeta?: SchoolAccount
): DatabaseState {
  const isCanonical = schoolId === CANONICAL_DEFAULT_SCHOOL_ID;
  const fallbackDb = isCanonical
    ? { ...structuredClone(SEED_DATABASE), schoolId: CANONICAL_DEFAULT_SCHOOL_ID }
    : createInitialSchoolDatabase(
        schoolMeta || {
          ...DEFAULT_SCHOOL_RECORD,
          id: schoolId,
          schoolName: 'Sekolah Terdaftar',
          adminUsername: 'admin',
          status: 'verified',
        }
      );

  if (!raw || !Array.isArray(raw.voters) || !Array.isArray(raw.candidates)) {
    return { ...fallbackDb, admins: normalizeAdmins(fallbackDb.admins, schoolId) };
  }

  const candidateIds = new Set(raw.candidates.map((c) => c.id));
  const voters = raw.voters.map((voter) => {
    if (!voter.hasVoted || voter.votedCandidateId) return voter;
    if (isCanonical) {
      const seedVoter = SEED_DATABASE.voters.find((s) => s.id === voter.id);
      if (seedVoter?.votedCandidateId && candidateIds.has(seedVoter.votedCandidateId)) {
        return { ...voter, votedCandidateId: seedVoter.votedCandidateId };
      }
    }
    return voter;
  });

  const rawLogo = (raw.settings?.logoUrl || '').trim();
  const normalizedLogoUrl =
    !rawLogo || rawLogo === '/src/assets/images/school_osis_emblem_1794869431849.jpg'
      ? fallbackDb.settings.logoUrl || DEFAULT_SCHOOL_LOGO
      : rawLogo;

  const rawMode = raw.settings?.voterLoginMode;
  const voterLoginMode =
    rawMode === 'QR_CODE' || rawMode === 'BOTH' || rawMode === 'NISN'
      ? rawMode
      : fallbackDb.settings.voterLoginMode || 'QR_CODE';

  return {
    schoolId,
    voters,
    candidates: raw.candidates,
    admins: normalizeAdmins(raw.admins, schoolId),
    auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs.slice(0, 200) : [],
    settings: {
      ...fallbackDb.settings,
      ...(raw.settings || {}),
      logoUrl: normalizedLogoUrl,
      voterLoginMode,
      theme: {
        ...DEFAULT_THEME,
        ...(raw.settings?.theme || {}),
      },
    },
    lastUpdated: typeof raw.lastUpdated === 'number' ? raw.lastUpdated : Date.now(),
  };
}

function sanitizeSchoolForPublic(school: SchoolAccount): SchoolAccount {
  const { adminPasswordHash: _omitted, ...publicRecord } = school;
  return publicRecord;
}

function persistStore(store: MultiTenantStore): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(MULTI_TENANT_FILE, JSON.stringify(store), 'utf-8');
  } catch (err) {
    console.error('Failed persisting multi-tenant DB file:', err);
  }
}

function loadInitialStore(): MultiTenantStore {
  try {
    if (fs.existsSync(MULTI_TENANT_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(MULTI_TENANT_FILE, 'utf-8')) as Partial<MultiTenantStore>;
      const rawSchools =
        parsed.schools && typeof parsed.schools === 'object' ? parsed.schools : {};
      const schools: Record<string, SchoolAccount> = {};
      for (const [sid, sRec] of Object.entries(rawSchools)) {
        const isCanon = sid === CANONICAL_DEFAULT_SCHOOL_ID;
        schools[sid] = {
          ...sRec,
          planTier:
            sRec.planTier === 'PRO' || sRec.planTier === 'PRO_DEMO'
              ? sRec.planTier
              : isCanon
                ? 'PRO'
                : 'REGULER',
          proDemoClaimed: Boolean(sRec.proDemoClaimed ?? isCanon),
          proDemoPromptDismissed: Boolean(sRec.proDemoPromptDismissed ?? isCanon),
        };
      }
      const workspaces: Record<string, DatabaseState> = {};
      for (const [sid, sRec] of Object.entries(schools)) {
        workspaces[sid] = normalizeState(parsed.workspaces?.[sid], sid, sRec);
      }
      return {
        schools,
        workspaces,
        masterSettings: {
          ...DEFAULT_MASTER_SETTINGS,
          ...(parsed.masterSettings || {}),
          theme: resolveTheme(parsed.masterSettings?.theme),
        },
        proPackages:
          Array.isArray(parsed.proPackages) && parsed.proPackages.length > 0
            ? parsed.proPackages
            : structuredClone(DEFAULT_PRO_PACKAGES),
        proPaymentMethods:
          Array.isArray(parsed.proPaymentMethods) && parsed.proPaymentMethods.length > 0
            ? parsed.proPaymentMethods
            : structuredClone(DEFAULT_PAYMENT_METHODS),
        proRequests: Array.isArray(parsed.proRequests) ? parsed.proRequests : [],
        supportMessages: Array.isArray(parsed.supportMessages) ? parsed.supportMessages : [],
      };
    }
  } catch (err) {
    console.error('Failed reading multi-tenant file, initializing store:', err);
  }

  // Seamless migration from legacy single-school file if present
  let canonicalDb: DatabaseState = normalizeState(
    structuredClone(SEED_DATABASE),
    CANONICAL_DEFAULT_SCHOOL_ID,
    DEFAULT_SCHOOL_RECORD
  );
  try {
    if (fs.existsSync(LEGACY_DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LEGACY_DATA_FILE, 'utf-8')) as Partial<DatabaseState>;
      canonicalDb = normalizeState(parsed, CANONICAL_DEFAULT_SCHOOL_ID, DEFAULT_SCHOOL_RECORD);
    }
  } catch (err) {
    console.warn('Legacy DB read fallback to seed:', err);
  }

  const initial: MultiTenantStore = {
    schools: { [CANONICAL_DEFAULT_SCHOOL_ID]: DEFAULT_SCHOOL_RECORD },
    workspaces: { [CANONICAL_DEFAULT_SCHOOL_ID]: canonicalDb },
    masterSettings: DEFAULT_MASTER_SETTINGS,
    proPackages: structuredClone(DEFAULT_PRO_PACKAGES),
    proPaymentMethods: structuredClone(DEFAULT_PAYMENT_METHODS),
    proRequests: [],
    supportMessages: [],
  };
  persistStore(initial);
  return initial;
}

const store: MultiTenantStore = loadInitialStore();
let serverVersion = Date.now();
const sseClients = new Map<express.Response, string>();
const pendingPasswordResets = new Map<
  string,
  { otp: string; adminId: string; schoolId: string; expiresAt: number }
>();

function resolveRequestSchoolId(req: express.Request): string {
  const fromQuery = typeof req.query?.schoolId === 'string' ? req.query.schoolId.trim() : '';
  const fromBody =
    req.body && typeof (req.body as { schoolId?: unknown }).schoolId === 'string'
      ? String((req.body as { schoolId: string }).schoolId).trim()
      : '';
  const candidate = fromBody || fromQuery || CANONICAL_DEFAULT_SCHOOL_ID;
  return isValidSchoolId(candidate) ? candidate : CANONICAL_DEFAULT_SCHOOL_ID;
}

function getExistingWorkspaceDb(schoolId: string): DatabaseState | null {
  const schoolMeta = store.schools[schoolId];
  if (!schoolMeta) {
    return null;
  }
  if (!store.workspaces[schoolId]) {
    store.workspaces[schoolId] = normalizeState(null, schoolId, schoolMeta);
    persistStore(store);
  }
  return store.workspaces[schoolId];
}

function getWorkspaceDb(schoolId: string): DatabaseState {
  if (!store.workspaces[schoolId]) {
    const schoolMeta = store.schools[schoolId];
    const nextDb = normalizeState(null, schoolId, schoolMeta);
    if (!schoolMeta) {
      return nextDb;
    }
    store.workspaces[schoolId] = nextDb;
    persistStore(store);
  }
  return store.workspaces[schoolId];
}

function broadcastState(schoolId: string, eventName: 'init' | 'state' = 'state'): void {
  const db = getExistingWorkspaceDb(schoolId);
  if (!db) return;
  const payload = JSON.stringify({
    type: eventName,
    schoolId,
    version: serverVersion,
    db,
  });
  for (const [res, clientSchoolId] of sseClients.entries()) {
    if (clientSchoolId !== schoolId) continue;
    try {
      res.write(`event: ${eventName}\ndata: ${payload}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}

const hybridDeltaMeta: {
  masterUpdatedAt: number;
  schoolUpdatedAt: Map<string, number>;
  schoolResetAt: Map<string, number>;
  deletedSchoolIds: Map<string, number>;
  voterUpdatedAt: Map<string, Map<string, number>>;
  deletedVoterIds: Map<string, Map<string, number>>;
  candidateUpdatedAt: Map<string, Map<string, number>>;
  deletedCandidateIds: Map<string, Map<string, number>>;
  adminUpdatedAt: Map<string, Map<string, number>>;
  deletedAdminIds: Map<string, Map<string, number>>;
  auditUpdatedAt: Map<string, Map<string, number>>;
  proPackagesUpdatedAt: Map<string, number>;
  deletedProPackageIds: Map<string, number>;
  proPaymentMethodsUpdatedAt: Map<string, number>;
  deletedProPaymentMethodIds: Map<string, number>;
  proRequestsUpdatedAt: Map<string, number>;
  supportMessagesUpdatedAt: Map<string, number>;
} = {
  masterUpdatedAt: Date.now(),
  schoolUpdatedAt: new Map(),
  schoolResetAt: new Map(),
  deletedSchoolIds: new Map(),
  voterUpdatedAt: new Map(),
  deletedVoterIds: new Map(),
  candidateUpdatedAt: new Map(),
  deletedCandidateIds: new Map(),
  adminUpdatedAt: new Map(),
  deletedAdminIds: new Map(),
  auditUpdatedAt: new Map(),
  proPackagesUpdatedAt: new Map(),
  deletedProPackageIds: new Map(),
  proPaymentMethodsUpdatedAt: new Map(),
  deletedProPaymentMethodIds: new Map(),
  proRequestsUpdatedAt: new Map(),
  supportMessagesUpdatedAt: new Map(),
};

function getOrCreateSchoolTsMap(
  container: Map<string, Map<string, number>>,
  schoolId: string
): Map<string, number> {
  let m = container.get(schoolId);
  if (!m) {
    m = new Map<string, number>();
    container.set(schoolId, m);
  }
  return m;
}

function recordWorkspaceDeltaTimestamps(
  schoolId: string,
  prevDb: DatabaseState | undefined,
  nextDb: DatabaseState,
  nowMs: number,
  isReset = false
): void {
  hybridDeltaMeta.schoolUpdatedAt.set(schoolId, nowMs);
  if (isReset) {
    hybridDeltaMeta.schoolResetAt.set(schoolId, nowMs);
  }

  const vTs = getOrCreateSchoolTsMap(hybridDeltaMeta.voterUpdatedAt, schoolId);
  const vDel = getOrCreateSchoolTsMap(hybridDeltaMeta.deletedVoterIds, schoolId);
  const prevVMap = new Map((prevDb?.voters || []).map((v) => [v.id, JSON.stringify(v)]));
  const nextVIds = new Set(nextDb.voters.map((v) => v.id));
  for (const v of nextDb.voters) {
    const serialized = JSON.stringify(v);
    if (prevVMap.get(v.id) !== serialized || !vTs.has(v.id)) {
      vTs.set(v.id, nowMs);
      vDel.delete(v.id);
    }
  }
  for (const prevV of prevDb?.voters || []) {
    if (!nextVIds.has(prevV.id)) {
      vDel.set(prevV.id, nowMs);
    }
  }

  const cTs = getOrCreateSchoolTsMap(hybridDeltaMeta.candidateUpdatedAt, schoolId);
  const cDel = getOrCreateSchoolTsMap(hybridDeltaMeta.deletedCandidateIds, schoolId);
  const prevCMap = new Map((prevDb?.candidates || []).map((c) => [c.id, JSON.stringify(c)]));
  const nextCIds = new Set(nextDb.candidates.map((c) => c.id));
  for (const c of nextDb.candidates) {
    if (prevCMap.get(c.id) !== JSON.stringify(c) || !cTs.has(c.id)) {
      cTs.set(c.id, nowMs);
      cDel.delete(c.id);
    }
  }
  for (const prevC of prevDb?.candidates || []) {
    if (!nextCIds.has(prevC.id)) {
      cDel.set(prevC.id, nowMs);
    }
  }

  const aTs = getOrCreateSchoolTsMap(hybridDeltaMeta.adminUpdatedAt, schoolId);
  const aDel = getOrCreateSchoolTsMap(hybridDeltaMeta.deletedAdminIds, schoolId);
  const prevAMap = new Map((prevDb?.admins || []).map((a) => [a.id, JSON.stringify(a)]));
  const nextAIds = new Set(nextDb.admins.map((a) => a.id));
  for (const a of nextDb.admins) {
    if (prevAMap.get(a.id) !== JSON.stringify(a) || !aTs.has(a.id)) {
      aTs.set(a.id, nowMs);
      aDel.delete(a.id);
    }
  }
  for (const prevA of prevDb?.admins || []) {
    if (!nextAIds.has(prevA.id)) {
      aDel.set(prevA.id, nowMs);
    }
  }

  const logTs = getOrCreateSchoolTsMap(hybridDeltaMeta.auditUpdatedAt, schoolId);
  const prevLogIds = new Set((prevDb?.auditLogs || []).map((l) => l.id));
  for (const log of nextDb.auditLogs) {
    if (!prevLogIds.has(log.id) || !logTs.has(log.id)) {
      logTs.set(log.id, nowMs);
    }
  }
}

for (const [sid, sRec] of Object.entries(store.schools)) {
  const initialTs = Date.parse(sRec.updatedAt || sRec.createdAt || '') || Date.now();
  hybridDeltaMeta.schoolUpdatedAt.set(sid, initialTs);
  if (store.workspaces[sid]) {
    recordWorkspaceDeltaTimestamps(sid, undefined, store.workspaces[sid], initialTs);
  }
}
for (const pkg of store.proPackages) {
  hybridDeltaMeta.proPackagesUpdatedAt.set(pkg.id, Date.parse(pkg.updatedAt || '') || Date.now());
}
for (const pm of store.proPaymentMethods) {
  hybridDeltaMeta.proPaymentMethodsUpdatedAt.set(pm.id, Date.parse(pm.updatedAt || '') || Date.now());
}
for (const reqItem of store.proRequests) {
  hybridDeltaMeta.proRequestsUpdatedAt.set(
    reqItem.id,
    Date.parse(reqItem.updatedAt || reqItem.createdAt || '') || Date.now()
  );
}
for (const msg of store.supportMessages) {
  hybridDeltaMeta.supportMessagesUpdatedAt.set(msg.id, Date.parse(msg.createdAt || '') || Date.now());
}

function commitWorkspaceDb(
  schoolId: string,
  nextState: DatabaseState,
  preservedLastUpdated?: number,
  isReset = false
): DatabaseState {
  serverVersion = Math.max(Date.now(), serverVersion + 1);
  const resolvedLastUpdated =
    typeof preservedLastUpdated === 'number' && preservedLastUpdated > 0
      ? preservedLastUpdated
      : serverVersion;
  const schoolMeta = store.schools[schoolId];
  const prevDb = store.workspaces[schoolId];
  const committed = normalizeState(
    {
      ...nextState,
      schoolId,
      lastUpdated: resolvedLastUpdated,
    },
    schoolId,
    schoolMeta
  );
  store.workspaces[schoolId] = committed;
  recordWorkspaceDeltaTimestamps(schoolId, prevDb, committed, resolvedLastUpdated, isReset);
  persistStore(store);
  broadcastState(schoolId, 'state');
  return committed;
}

function prependAudit(
  logs: AuditLogEntry[],
  actorName: string,
  actorRole: AdminRole | 'SYSTEM',
  action: string,
  detail: string
): AuditLogEntry[] {
  return addAuditLog(logs, actorName, actorRole, action, detail);
}

function parseSinceQueryMs(sinceRaw: string | undefined): number | null {
  if (!sinceRaw) return null;
  const trimmed = sinceRaw.trim();
  if (!trimmed) return null;
  if (/^\d{10,16}$/.test(trimmed)) {
    const ms = Number(trimmed);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function buildLocalHybridSyncPayload(schoolId: string, sinceRaw?: string) {
  const syncTimestamp = new Date(Math.max(Date.now(), serverVersion)).toISOString();
  const sinceMs = parseSinceQueryMs(sinceRaw);
  const db = getExistingWorkspaceDb(schoolId);

  if (sinceMs === null) {
    return {
      ok: true,
      fullSync: true,
      syncTimestamp,
      schoolId,
      masterSettings: store.masterSettings,
      schools: Object.values(store.schools).map(sanitizeSchoolForPublic),
      deletedSchoolIds: [] as string[],
      proPackages: store.proPackages,
      deletedProPackageIds: [] as string[],
      proPaymentMethods: store.proPaymentMethods,
      deletedProPaymentMethodIds: [] as string[],
      proRequests: store.proRequests,
      supportMessages: store.supportMessages,
      db,
    };
  }

  const changedSchools = Object.values(store.schools)
    .filter((s) => {
      const ts =
        hybridDeltaMeta.schoolUpdatedAt.get(s.id) ||
        Date.parse(s.updatedAt || s.createdAt || '') ||
        0;
      return ts > sinceMs;
    })
    .map(sanitizeSchoolForPublic);

  const deletedSchoolIds: string[] = [];
  for (const [sid, ts] of hybridDeltaMeta.deletedSchoolIds.entries()) {
    if (ts > sinceMs) deletedSchoolIds.push(sid);
  }

  const changedPackages = store.proPackages.filter(
    (p) => (hybridDeltaMeta.proPackagesUpdatedAt.get(p.id) || 0) > sinceMs
  );
  const deletedProPackageIds = Array.from(hybridDeltaMeta.deletedProPackageIds.entries())
    .filter(([, ts]) => ts > sinceMs)
    .map(([id]) => id);

  const changedPaymentMethods = store.proPaymentMethods.filter(
    (pm) => (hybridDeltaMeta.proPaymentMethodsUpdatedAt.get(pm.id) || 0) > sinceMs
  );
  const deletedProPaymentMethodIds = Array.from(
    hybridDeltaMeta.deletedProPaymentMethodIds.entries()
  )
    .filter(([, ts]) => ts > sinceMs)
    .map(([id]) => id);

  const changedProRequests = store.proRequests.filter(
    (r) => (hybridDeltaMeta.proRequestsUpdatedAt.get(r.id) || 0) > sinceMs
  );
  const changedSupportMessages = store.supportMessages.filter(
    (m) => (hybridDeltaMeta.supportMessagesUpdatedAt.get(m.id) || 0) > sinceMs
  );

  if (!db) {
    return {
      ok: true,
      fullSync: false,
      syncTimestamp,
      schoolId,
      masterSettings:
        hybridDeltaMeta.masterUpdatedAt > sinceMs ? store.masterSettings : undefined,
      schools: changedSchools,
      deletedSchoolIds,
      proPackages: changedPackages,
      deletedProPackageIds,
      proPaymentMethods: changedPaymentMethods,
      deletedProPaymentMethodIds,
      proRequests: changedProRequests,
      supportMessages: changedSupportMessages,
      delta: undefined,
    };
  }

  const vTs = getOrCreateSchoolTsMap(hybridDeltaMeta.voterUpdatedAt, schoolId);
  const vDel = getOrCreateSchoolTsMap(hybridDeltaMeta.deletedVoterIds, schoolId);
  const cTs = getOrCreateSchoolTsMap(hybridDeltaMeta.candidateUpdatedAt, schoolId);
  const cDel = getOrCreateSchoolTsMap(hybridDeltaMeta.deletedCandidateIds, schoolId);
  const aTs = getOrCreateSchoolTsMap(hybridDeltaMeta.adminUpdatedAt, schoolId);
  const aDel = getOrCreateSchoolTsMap(hybridDeltaMeta.deletedAdminIds, schoolId);
  const logTs = getOrCreateSchoolTsMap(hybridDeltaMeta.auditUpdatedAt, schoolId);

  const schoolTs = hybridDeltaMeta.schoolUpdatedAt.get(schoolId) || db.lastUpdated || 0;
  const resetAt = hybridDeltaMeta.schoolResetAt.get(schoolId);

  return {
    ok: true,
    fullSync: false,
    syncTimestamp,
    schoolId,
    masterSettings:
      hybridDeltaMeta.masterUpdatedAt > sinceMs ? store.masterSettings : undefined,
    schools: changedSchools,
    deletedSchoolIds,
    proPackages: changedPackages,
    deletedProPackageIds,
    proPaymentMethods: changedPaymentMethods,
    deletedProPaymentMethodIds,
    proRequests: changedProRequests,
    supportMessages: changedSupportMessages,
    delta: {
      schoolId,
      syncTimestamp,
      settings: schoolTs > sinceMs ? db.settings : undefined,
      schoolResetAt: resetAt && resetAt > sinceMs ? resetAt : undefined,
      candidates: db.candidates.filter((c) => (cTs.get(c.id) || 0) > sinceMs),
      deletedCandidateIds: Array.from(cDel.entries())
        .filter(([, ts]) => ts > sinceMs)
        .map(([id]) => id),
      voters: db.voters.filter((v) => (vTs.get(v.id) || 0) > sinceMs),
      deletedVoterIds: Array.from(vDel.entries())
        .filter(([, ts]) => ts > sinceMs)
        .map(([id]) => id),
      admins: db.admins.filter((a) => (aTs.get(a.id) || 0) > sinceMs),
      deletedAdminIds: Array.from(aDel.entries())
        .filter(([, ts]) => ts > sinceMs)
        .map(([id]) => id),
      auditLogs: db.auditLogs.filter((l) => (logTs.get(l.id) || 0) > sinceMs),
      workspaceUpdatedAt: schoolTs > sinceMs ? schoolTs : undefined,
    },
  };
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, version: serverVersion });
  });

  // --- Multi-School & Master Admin Endpoints ---
  app.get('/api/schools', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const schools = Object.values(store.schools).map(sanitizeSchoolForPublic);
    res.json({ ok: true, schools });
  });

  app.post('/api/schools/register', (req, res) => {
    const { school, initialAdmin } = req.body as {
      school?: SchoolAccount;
      initialAdmin?: AdminUser;
    };
    if (!school || !school.id || !isValidSchoolId(school.id) || !school.schoolName) {
      res.status(400).json({ ok: false, error: 'Data pendaftaran sekolah tidak valid.' });
      return;
    }
    if (store.schools[school.id]) {
      res.status(409).json({ ok: false, error: 'ID Sekolah sudah terdaftar.' });
      return;
    }
    const cleanAdminUsername = (school.adminUsername || '').trim().toLowerCase();
    const existingDuplicateUser = Object.values(store.schools).find(
      (s) => s.status !== 'rejected' && s.adminUsername.trim().toLowerCase() === cleanAdminUsername
    );
    if (existingDuplicateUser) {
      res.status(409).json({
        ok: false,
        error: `Username "@${cleanAdminUsername}" sudah digunakan. Gunakan username admin sekolah yang lain.`,
      });
      return;
    }
    if (!store.masterSettings.allowSelfRegistration) {
      res.status(403).json({
        ok: false,
        error: 'Pendaftaran sekolah mandiri sedang ditutup sementara oleh Master Admin.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const pendingSchool: SchoolAccount = {
      ...school,
      status: 'pending',
      createdAt: school.createdAt || nowIso,
      updatedAt: nowIso,
    };
    const safeInitialAdmin: AdminUser = initialAdmin
      ? {
          ...initialAdmin,
          role: 'SUPERADMIN',
          schoolId: pendingSchool.id,
          password: initialAdmin.password.startsWith('sha256$')
            ? initialAdmin.password
            : createPasswordHash(initialAdmin.password),
        }
      : {
          id: `adm_${pendingSchool.id}_super`,
          username: pendingSchool.adminUsername,
          password: pendingSchool.adminPasswordHash || createPasswordHash('Sekolah123!'),
          fullName: pendingSchool.contactPerson,
          role: 'SUPERADMIN',
          schoolId: pendingSchool.id,
          whatsappNumber: pendingSchool.whatsappNumber,
          createdAt: nowIso,
        };

    store.schools[pendingSchool.id] = pendingSchool;
    store.workspaces[pendingSchool.id] = normalizeState(
      createInitialSchoolDatabase(pendingSchool, safeInitialAdmin),
      pendingSchool.id,
      pendingSchool
    );
    persistStore(store);

    res.json({ ok: true, school: sanitizeSchoolForPublic(pendingSchool) });
  });

  app.post('/api/schools/status', (req, res) => {
    const { schoolId, status, masterEmail, rejectionReason } = req.body as {
      schoolId?: string;
      status?: SchoolStatus;
      masterEmail?: string;
      rejectionReason?: string;
    };
    if (!isMasterAdminEmail(masterEmail)) {
      res.status(403).json({ ok: false, error: 'Hanya Master Admin yang dapat memverifikasi akun sekolah.' });
      return;
    }
    if (!schoolId || !store.schools[schoolId]) {
      res.status(404).json({ ok: false, error: 'Akun sekolah tidak ditemukan.' });
      return;
    }
    if (!status || !['pending', 'verified', 'rejected', 'suspended'].includes(status)) {
      res.status(400).json({ ok: false, error: 'Status verifikasi tidak valid.' });
      return;
    }

    const updated = transitionSchoolStatus(
      store.schools[schoolId],
      status,
      masterEmail!,
      rejectionReason
    );
    store.schools[schoolId] = updated;
    hybridDeltaMeta.schoolUpdatedAt.set(schoolId, Date.now());
    if (!store.workspaces[schoolId]) {
      store.workspaces[schoolId] = normalizeState(
        createInitialSchoolDatabase(updated),
        schoolId,
        updated
      );
    }
    persistStore(store);
    res.json({ ok: true, school: sanitizeSchoolForPublic(updated) });
  });

  app.post('/api/schools/delete', (req, res) => {
    const { schoolId, masterEmail } = req.body as { schoolId?: string; masterEmail?: string };
    if (!isMasterAdminEmail(masterEmail)) {
      res.status(403).json({ ok: false, error: 'Hanya Master Admin yang dapat menghapus akun sekolah.' });
      return;
    }
    if (!schoolId || !isValidSchoolId(schoolId)) {
      res.status(400).json({ ok: false, error: 'ID sekolah tidak valid.' });
      return;
    }
    delete store.schools[schoolId];
    delete store.workspaces[schoolId];
    store.proRequests = store.proRequests.filter((r) => r.schoolId !== schoolId);
    store.supportMessages = store.supportMessages.filter((m) => m.schoolId !== schoolId);
    hybridDeltaMeta.deletedSchoolIds.set(schoolId, Date.now());
    persistStore(store);
    res.json({ ok: true });
  });

  app.post('/api/schools/login', (req, res) => {
    const { schoolId, username, password } = req.body as {
      schoolId?: string;
      username?: string;
      password?: string;
    };
    const u = (username || '').trim().toLowerCase();
    const pw = password || '';

    // If caller explicitly passed a valid schoolId, check only that school; otherwise resolve across all schools silently
    if (schoolId && isValidSchoolId(schoolId)) {
      const school = store.schools[schoolId];
      if (!school) {
        res.status(401).json({ ok: false, error: 'Username atau kata sandi tidak cocok.' });
        return;
      }
      const ws = getWorkspaceDb(schoolId);
      const resolution = resolveSchoolLoginAcrossWorkspaces(u, pw, [school], () => ws.admins);
      if (!resolution.ok) {
        res.status(resolution.blockedStatus ? 403 : 401).json({ ok: false, error: resolution.error });
        return;
      }
      res.json({
        ok: true,
        admin: resolution.admin,
        school: sanitizeSchoolForPublic(resolution.school),
        db: ws,
      });
      return;
    }

    const allSchools = Object.values(store.schools);
    const resolution = resolveSchoolLoginAcrossWorkspaces(u, pw, allSchools, (sid) =>
      getWorkspaceDb(sid).admins
    );
    if (!resolution.ok) {
      res.status(resolution.blockedStatus ? 403 : 401).json({ ok: false, error: resolution.error });
      return;
    }
    const ws = getWorkspaceDb(resolution.school.id);
    res.json({
      ok: true,
      admin: resolution.admin,
      school: sanitizeSchoolForPublic(resolution.school),
      db: ws,
    });
  });

  app.get('/api/master-settings', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, settings: store.masterSettings });
  });

  app.post('/api/master-settings', (req, res) => {
    const { settings, masterEmail } = req.body as {
      settings?: MasterPlatformSettings;
      masterEmail?: string;
    };
    if (!isMasterAdminEmail(masterEmail)) {
      res.status(403).json({ ok: false, error: 'Akses ditolak: hanya Master Admin.' });
      return;
    }
    if (!settings) {
      res.status(400).json({ ok: false, error: 'Pengaturan platform tidak valid.' });
      return;
    }
    const rawLogo =
      typeof settings.platformLogoUrl === 'string' ? settings.platformLogoUrl.trim() : '';
    const safeLogoUrl =
      rawLogo.length <= 250000
        ? rawLogo
        : typeof store.masterSettings.platformLogoUrl === 'string'
          ? store.masterSettings.platformLogoUrl
          : '';
    const rawSig =
      typeof settings.masterSignatureUrl === 'string' ? settings.masterSignatureUrl.trim() : '';
    const safeSignatureUrl =
      rawSig.length <= 250000
        ? rawSig
        : typeof store.masterSettings.masterSignatureUrl === 'string'
          ? store.masterSettings.masterSignatureUrl
          : '';
    store.masterSettings = {
      ...store.masterSettings,
      ...settings,
      platformLogoUrl: safeLogoUrl,
      masterSignatureUrl: safeSignatureUrl,
      theme: resolveTheme(settings.theme),
      updatedBy: masterEmail!.trim().toLowerCase(),
      updatedAt: new Date().toISOString(),
    };
    persistStore(store);
    res.json({ ok: true, settings: store.masterSettings });
  });

  // --- Per-School Workspace Endpoints ---
  app.get('/api/state', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    const db = getWorkspaceDb(schoolId);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ db, schoolId, version: serverVersion });
  });

  app.get('/api/events', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    sseClients.set(res, schoolId);
    const initPayload = JSON.stringify({
      type: 'init',
      schoolId,
      version: serverVersion,
      db: getWorkspaceDb(schoolId),
    });
    res.write(`event: init\ndata: ${initPayload}\n\n`);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  // Atomic vote submission scoped strictly to schoolId
  app.post('/api/vote', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    const currentDb = getWorkspaceDb(schoolId);
    const { voterId, candidateId } = req.body as { voterId?: string; candidateId?: string };
    if (!voterId || !candidateId) {
      res.status(400).json({ ok: false, error: 'Parameter pemilih atau kandidat tidak lengkap.' });
      return;
    }

    try {
      const { nextState, receipt } = castVoteInState(currentDb, voterId, candidateId);
      const saved = commitWorkspaceDb(schoolId, nextState);
      res.json({ ok: true, schoolId, db: saved, version: serverVersion, receipt });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal mencatat suara.';
      res.status(409).json({ ok: false, schoolId, error: msg, db: currentDb, version: serverVersion });
    }
  });

  app.post('/api/admin/voters', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    const currentDb = getWorkspaceDb(schoolId);
    const { voters, actorName, actorRole, action, detail } = req.body as {
      voters?: Voter[];
      actorName?: string;
      actorRole?: AdminRole | 'SYSTEM';
      action?: string;
      detail?: string;
    };
    if (!Array.isArray(voters)) {
      res.status(400).json({ ok: false, error: 'Daftar pemilih tidak valid.' });
      return;
    }
    const auditLogs =
      actorName && action && detail
        ? prependAudit(currentDb.auditLogs, actorName, actorRole || 'ADMIN', action, detail)
        : currentDb.auditLogs;
    const saved = commitWorkspaceDb(schoolId, { ...currentDb, voters, auditLogs });
    res.json({ ok: true, schoolId, db: saved, version: serverVersion });
  });

  app.post('/api/admin/voter-edit', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    const currentDb = getWorkspaceDb(schoolId);
    const {
      voterId,
      nis,
      name,
      kelas,
      hasVoted,
      votedCandidateId,
      actorName,
      actorRole,
    } = req.body as {
      voterId?: string;
      nis?: string;
      name?: string;
      kelas?: string;
      hasVoted?: boolean;
      votedCandidateId?: string;
      actorName?: string;
      actorRole?: AdminRole;
    };
    if (!voterId || typeof nis !== 'string' || typeof name !== 'string' || typeof kelas !== 'string') {
      res.status(400).json({ ok: false, error: 'Data pemilih tidak lengkap.' });
      return;
    }
    try {
      const { nextState } = applyVoterEditInState(
        currentDb,
        voterId,
        {
          nis,
          name,
          kelas,
          hasVoted: Boolean(hasVoted),
          votedCandidateId,
        },
        {
          fullName: actorName || 'Panitia OSIS',
          role: actorRole === 'SUPERADMIN' ? 'SUPERADMIN' : 'ADMIN',
        }
      );
      const saved = commitWorkspaceDb(schoolId, nextState);
      res.json({ ok: true, schoolId, db: saved, version: serverVersion });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memperbarui pemilih.';
      res.status(400).json({ ok: false, schoolId, error: msg, db: currentDb, version: serverVersion });
    }
  });

  app.post('/api/admin/candidates', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    const currentDb = getWorkspaceDb(schoolId);
    const { candidates, actorName, actorRole, action, detail } = req.body as {
      candidates?: Candidate[];
      actorName?: string;
      actorRole?: AdminRole | 'SYSTEM';
      action?: string;
      detail?: string;
    };
    if (!Array.isArray(candidates)) {
      res.status(400).json({ ok: false, error: 'Daftar kandidat tidak valid.' });
      return;
    }
    const auditLogs =
      actorName && action && detail
        ? prependAudit(currentDb.auditLogs, actorName, actorRole || 'SUPERADMIN', action, detail)
        : currentDb.auditLogs;
    const saved = commitWorkspaceDb(schoolId, { ...currentDb, candidates, auditLogs });
    res.json({ ok: true, schoolId, db: saved, version: serverVersion });
  });

  app.post('/api/admin/admins', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    const currentDb = getWorkspaceDb(schoolId);
    const { admins, actorName, actorRole, action, detail } = req.body as {
      admins?: AdminUser[];
      actorName?: string;
      actorRole?: AdminRole | 'SYSTEM';
      action?: string;
      detail?: string;
    };
    if (!Array.isArray(admins) || admins.length === 0) {
      res.status(400).json({ ok: false, error: 'Minimal satu akun pengelola harus tersedia.' });
      return;
    }
    const sanitizedAdmins = ensureAdminQrTokens(
      filterPanitiaForSchoolAdmin(admins).map((a) => ({ ...a, schoolId }))
    ).admins;
    const auditLogs =
      actorName && action && detail
        ? prependAudit(currentDb.auditLogs, actorName, actorRole || 'SUPERADMIN', action, detail)
        : currentDb.auditLogs;
    const saved = commitWorkspaceDb(schoolId, { ...currentDb, admins: sanitizedAdmins, auditLogs });
    res.json({ ok: true, schoolId, db: saved, version: serverVersion });
  });

  app.post('/api/admin/settings', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    const currentDb = getWorkspaceDb(schoolId);
    const { settings, actorName, actorRole, action, detail } = req.body as {
      settings?: ElectionSettings;
      actorName?: string;
      actorRole?: AdminRole | 'SYSTEM';
      action?: string;
      detail?: string;
    };
    if (!settings) {
      res.status(400).json({ ok: false, error: 'Data pengaturan tidak valid.' });
      return;
    }
    if (store.schools[schoolId]) {
      store.schools[schoolId] = {
        ...store.schools[schoolId],
        schoolName: settings.schoolName || store.schools[schoolId].schoolName,
        academicYear: settings.academicYear || store.schools[schoolId].academicYear,
        electionTitle: settings.electionTitle || store.schools[schoolId].electionTitle,
        logoUrl: settings.logoUrl || store.schools[schoolId].logoUrl,
        updatedAt: new Date().toISOString(),
      };
    }
    const auditLogs =
      actorName && action && detail
        ? prependAudit(currentDb.auditLogs, actorName, actorRole || 'SUPERADMIN', action, detail)
        : currentDb.auditLogs;
    const saved = commitWorkspaceDb(schoolId, { ...currentDb, settings, auditLogs });
    res.json({ ok: true, schoolId, db: saved, version: serverVersion });
  });

  app.post('/api/admin/restore', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    const { db: incomingDb, preserveTimestamp } = req.body as {
      db?: Partial<DatabaseState>;
      preserveTimestamp?: boolean;
    };
    if (!incomingDb || !Array.isArray(incomingDb.voters) || !Array.isArray(incomingDb.candidates)) {
      res.status(400).json({ ok: false, error: 'Snapshot database tidak valid.' });
      return;
    }
    const normalized = normalizeState(incomingDb, schoolId, store.schools[schoolId]);
    const preservedTs =
      preserveTimestamp && typeof normalized.lastUpdated === 'number' && normalized.lastUpdated > 0
        ? normalized.lastUpdated
        : undefined;
    const saved = commitWorkspaceDb(schoolId, normalized, preservedTs);
    res.json({ ok: true, schoolId, db: saved, version: serverVersion });
  });

  app.post('/api/gas/proxy', async (req, res) => {
    const { url, method = 'GET', queryAction, payload } = req.body as {
      url?: string;
      method?: 'GET' | 'POST';
      queryAction?: string;
      payload?: unknown;
    };

    if (!url || !isValidGasWebAppUrl(url)) {
      res.status(400).json({
        ok: false,
        error: 'URL Web App Google Apps Script tidak valid. Gunakan URL https://script.google.com/macros/s/.../exec',
      });
      return;
    }

    try {
      const targetUrl = new URL(url);
      if (method === 'GET') {
        if (queryAction) {
          targetUrl.searchParams.set('action', queryAction);
        }
        targetUrl.searchParams.set('_ts', String(Date.now()));
      }

      const gasResponse = await fetch(targetUrl.toString(), {
        method,
        cache: 'no-store',
        headers:
          method === 'POST'
            ? { 'Content-Type': 'text/plain;charset=utf-8', Accept: 'application/json' }
            : { Accept: 'application/json', 'Cache-Control': 'no-cache' },
        body: method === 'POST' ? JSON.stringify(payload ?? {}) : undefined,
        redirect: 'follow',
        signal: AbortSignal.timeout(25000),
      });
      res.setHeader('Cache-Control', 'no-store');

      const rawText = await gasResponse.text();
      try {
        const parsed = parseGasPayloadText<{ ok?: boolean; error?: string }>(
          rawText,
          gasResponse.status,
          targetUrl.toString()
        );
        res.json({ ok: true, data: parsed });
      } catch (parseErr) {
        const msg =
          parseErr instanceof Error ? parseErr.message : 'Gagal membaca respons Google Apps Script.';
        const statusCode = isHtmlResponseText(rawText) ? 403 : gasResponse.ok ? 400 : 502;
        res.status(statusCode).json({ ok: false, error: msg });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal terhubung ke Google Apps Script.';
      res.status(502).json({ ok: false, error: msg });
    }
  });

  app.post('/api/admin/login-log', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    const currentDb = getWorkspaceDb(schoolId);
    const { actorName, actorRole, detail } = req.body as {
      actorName?: string;
      actorRole?: AdminRole;
      detail?: string;
    };
    if (!actorName || !actorRole) {
      res.status(400).json({ ok: false });
      return;
    }
    const auditLogs = prependAudit(
      currentDb.auditLogs,
      actorName,
      actorRole,
      'ADMIN_LOGIN',
      detail || `Login ke Panel Pengelola sebagai ${actorRole}.`
    );
    const saved = commitWorkspaceDb(schoolId, { ...currentDb, auditLogs });
    res.json({ ok: true, schoolId, db: saved, version: serverVersion });
  });

  app.post('/api/admin/qr-login', (req, res) => {
    const { qrPayload, schoolId } = req.body as { qrPayload?: string; schoolId?: string };
    if (!qrPayload || typeof qrPayload !== 'string') {
      res.status(400).json({ ok: false, error: 'Payload QR Code Panitia tidak valid.' });
      return;
    }

    if (schoolId && isValidSchoolId(schoolId)) {
      const school = store.schools[schoolId];
      const loginCheck = canSchoolLogin(school);
      if (!loginCheck.ok) {
        res.status(403).json({ ok: false, error: loginCheck.reason });
        return;
      }
      const currentDb = getWorkspaceDb(schoolId);
      const check = validateAdminQrLogin(filterPanitiaForSchoolAdmin(currentDb.admins), qrPayload);
      if (!check.ok) {
        res.status(401).json({ ok: false, error: check.error });
        return;
      }
      res.json({
        ok: true,
        schoolId,
        school: sanitizeSchoolForPublic(school),
        admin: check.admin,
        db: currentDb,
      });
      return;
    }

    const allSchools = Object.values(store.schools);
    const resolution = resolveSchoolQrLoginAcrossWorkspaces(qrPayload, allSchools, (sid) =>
      getWorkspaceDb(sid).admins
    );
    if (!resolution.ok) {
      res.status(resolution.blockedStatus ? 403 : 401).json({ ok: false, error: resolution.error });
      return;
    }
    const ws = getWorkspaceDb(resolution.school.id);
    res.json({
      ok: true,
      schoolId: resolution.school.id,
      school: sanitizeSchoolForPublic(resolution.school),
      admin: resolution.admin,
      db: ws,
    });
  });

  app.post('/api/tts', async (req, res) => {
    const rawText = (req.body as { text?: unknown })?.text;
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!text || text.length > 400) {
      res.status(400).json({ ok: false, fallback: true, error: 'Teks suara tidak valid.' });
      return;
    }

    const cacheKey = crypto
      .createHash('sha256')
      .update(`gemini-3.8-flash-lite-tts:Charon:${text}`)
      .digest('hex');

    const memHit = ttsMemoryCache.get(cacheKey);
    if (memHit) {
      res.json({ ok: true, mimeType: 'audio/wav', audioBase64: memHit });
      return;
    }

    const cacheFile = path.resolve(TTS_CACHE_DIR, `${cacheKey}.wav`);
    try {
      if (fs.existsSync(cacheFile)) {
        const diskBase64 = fs.readFileSync(cacheFile).toString('base64');
        ttsMemoryCache.set(cacheKey, diskBase64);
        res.json({ ok: true, mimeType: 'audio/wav', audioBase64: diskBase64 });
        return;
      }
    } catch {
      // Ignore cache read error
    }

    const ai = getGeminiTtsClient();
    if (!ai) {
      res.json({ ok: false, fallback: true, reason: 'NO_API_KEY' });
      return;
    }

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text,
                speechMetadata: {
                  style: 'Warm, clear, authoritative Indonesian male voice speaking naturally in Bahasa Indonesia',
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Charon' },
            },
          },
        },
      });

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        res.json({ ok: false, fallback: true, reason: 'EMPTY_AUDIO' });
        return;
      }

      ttsMemoryCache.set(cacheKey, base64Audio);
      try {
        if (!fs.existsSync(TTS_CACHE_DIR)) {
          fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
        }
        fs.writeFileSync(cacheFile, Buffer.from(base64Audio, 'base64'));
      } catch {
        // Ignore disk cache write error
      }

      res.json({ ok: true, mimeType: 'audio/wav', audioBase64: base64Audio });
    } catch (err) {
      console.warn('Gemini TTS fallback to browser speech synthesis:', err instanceof Error ? err.message : err);
      res.json({ ok: false, fallback: true, reason: 'TTS_ERROR' });
    }
  });

  app.post('/api/admin/reset', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    const currentDb = getWorkspaceDb(schoolId);
    const { actor } = req.body as { actor?: AdminUser };
    if (!actor) {
      res.status(400).json({ ok: false, error: 'Aktor reset tidak valid.' });
      return;
    }
    const resetState = resetElectionData(currentDb, actor);
    const saved = commitWorkspaceDb(schoolId, resetState);
    res.json({ ok: true, schoolId, db: saved, version: serverVersion });
  });

  app.post('/api/monitor/secret-mode', (req, res) => {
    const schoolId = resolveRequestSchoolId(req);
    const currentDb = getWorkspaceDb(schoolId);
    const { hideLiveResults, actorName, actorRole } = req.body as {
      hideLiveResults?: boolean;
      actorName?: string;
      actorRole?: AdminRole | 'SYSTEM';
    };
    const nextHide =
      typeof hideLiveResults === 'boolean'
        ? hideLiveResults
        : !currentDb.settings.hideLiveResults;
    const auditLogs = prependAudit(
      currentDb.auditLogs,
      actorName || 'Operator Live Monitor',
      actorRole || 'SYSTEM',
      'TOGGLE_SECRET_MODE',
      nextHide
        ? 'Menyembunyikan angka hasil pada Live Monitor.'
        : 'Menampilkan angka hasil pada Live Monitor.'
    );
    const saved = commitWorkspaceDb(schoolId, {
      ...currentDb,
      settings: { ...currentDb.settings, hideLiveResults: nextHide },
      auditLogs,
    });
    res.json({ ok: true, schoolId, db: saved, version: serverVersion });
  });

  app.post('/api/admin/forgot-password/request', (req, res) => {
    const { schoolId: explicitSchoolId, username, whatsappNumber } = req.body as {
      schoolId?: string;
      username?: string;
      whatsappNumber?: string;
    };
    const u = (username || '').trim().toLowerCase();
    const waNorm = normalizeWhatsappNumber(whatsappNumber || '');
    if (!u || !waNorm) {
      res.status(400).json({
        ok: false,
        error: 'Masukkan username dan nomor WhatsApp pengelola yang terdaftar.',
      });
      return;
    }

    const candidateSchools =
      explicitSchoolId && isValidSchoolId(explicitSchoolId) && store.schools[explicitSchoolId]
        ? [store.schools[explicitSchoolId]]
        : Object.values(store.schools).filter((s) => s.status === 'verified');

    let matchedSchoolId: string | null = null;
    let matchedAdmin: AdminUser | null = null;
    let matchedStoredWa = '';
    let foundUsernameOnly = false;

    for (const s of candidateSchools) {
      if (s.status !== 'verified') continue;
      const ws = getWorkspaceDb(s.id);
      const candidateAdmin = filterPanitiaForSchoolAdmin(ws.admins).find(
        (a) => a.username.trim().toLowerCase() === u
      );
      if (!candidateAdmin) continue;
      foundUsernameOnly = true;
      const storedWa = normalizeWhatsappNumber(candidateAdmin.whatsappNumber || '');
      if (storedWa && storedWa === waNorm) {
        matchedSchoolId = s.id;
        matchedAdmin = candidateAdmin;
        matchedStoredWa = storedWa;
        break;
      }
    }

    if (!matchedSchoolId || !matchedAdmin) {
      if (!foundUsernameOnly) {
        res.status(404).json({ ok: false, error: 'Username pengelola tidak ditemukan.' });
      } else {
        res.status(400).json({
          ok: false,
          error:
            'Nomor WhatsApp tidak sesuai dengan nomor yang terdaftar pada Manajemen Akun Panitia.',
        });
      }
      return;
    }

    const currentDb = getWorkspaceDb(matchedSchoolId);
    const otp = generateSixDigitToken();
    pendingPasswordResets.set(`${matchedSchoolId}:${matchedAdmin.username.toLowerCase()}`, {
      otp,
      adminId: matchedAdmin.id,
      schoolId: matchedSchoolId,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });

    const msg = `Konfirmasi Reset Kata Sandi ${matchedAdmin.role} (${matchedAdmin.fullName}) pada E-VOTING PENGURUS OSIS ${currentDb.settings.schoolName}. Kode konfirmasi Anda: ${otp}`;
    const waUrl = `https://wa.me/${matchedStoredWa}?text=${encodeURIComponent(msg)}`;
    const auditLogs = prependAudit(
      currentDb.auditLogs,
      matchedAdmin.fullName,
      matchedAdmin.role,
      'FORGOT_PASSWORD_REQUEST',
      `Mengirim kode konfirmasi lupa kata sandi ke WhatsApp ${maskWhatsappNumber(matchedAdmin.whatsappNumber || matchedStoredWa)}.`
    );
    const saved = commitWorkspaceDb(matchedSchoolId, { ...currentDb, auditLogs });

    res.json({
      ok: true,
      schoolId: matchedSchoolId,
      db: saved,
      version: serverVersion,
      maskedWhatsapp: maskWhatsappNumber(matchedAdmin.whatsappNumber || matchedStoredWa),
      waUrl,
      otpPreview: otp,
      adminFullName: matchedAdmin.fullName,
      role: matchedAdmin.role,
    });
  });

  app.post('/api/admin/forgot-password/reset', (req, res) => {
    const { schoolId: explicitSchoolId, username, otp, newPassword } = req.body as {
      schoolId?: string;
      username?: string;
      otp?: string;
      newPassword?: string;
    };
    const u = (username || '').trim().toLowerCase();

    let resolvedRecord:
      | { otp: string; adminId: string; schoolId: string; expiresAt: number }
      | undefined;
    let resolvedKey = '';

    if (explicitSchoolId && isValidSchoolId(explicitSchoolId)) {
      resolvedKey = `${explicitSchoolId}:${u}`;
      resolvedRecord = pendingPasswordResets.get(resolvedKey);
    } else {
      for (const [k, rec] of pendingPasswordResets.entries()) {
        if (k.endsWith(`:${u}`) && rec.expiresAt >= Date.now()) {
          resolvedKey = k;
          resolvedRecord = rec;
          break;
        }
      }
    }

    if (!resolvedRecord || resolvedRecord.expiresAt < Date.now()) {
      res.status(400).json({
        ok: false,
        error: 'Sesi konfirmasi telah kedaluwarsa. Silakan ajukan konfirmasi WhatsApp ulang.',
      });
      return;
    }
    if ((otp || '').trim() !== resolvedRecord.otp) {
      res.status(400).json({ ok: false, error: 'Kode konfirmasi WhatsApp tidak cocok.' });
      return;
    }
    if (!newPassword || newPassword.length < 4) {
      res.status(400).json({ ok: false, error: 'Kata sandi baru minimal 4 karakter.' });
      return;
    }

    const schoolId = resolvedRecord.schoolId;
    const currentDb = getWorkspaceDb(schoolId);
    const targetAdmin = currentDb.admins.find((a) => a.id === resolvedRecord!.adminId);
    if (!targetAdmin) {
      res.status(404).json({ ok: false, error: 'Akun pengelola tidak ditemukan.' });
      return;
    }

    const hashedPassword = createPasswordHash(newPassword);
    const nextAdmins = currentDb.admins.map((a) =>
      a.id === resolvedRecord!.adminId ? { ...a, password: hashedPassword } : a
    );
    if (
      store.schools[schoolId] &&
      store.schools[schoolId].adminUsername.trim().toLowerCase() ===
        targetAdmin.username.trim().toLowerCase()
    ) {
      store.schools[schoolId] = {
        ...store.schools[schoolId],
        adminPasswordHash: hashedPassword,
        updatedAt: new Date().toISOString(),
      };
    }
    const auditLogs = prependAudit(
      currentDb.auditLogs,
      targetAdmin.fullName,
      targetAdmin.role,
      'RESET_ADMIN_PASSWORD',
      `Mengatur ulang kata sandi akun @${targetAdmin.username} setelah konfirmasi WhatsApp.`
    );
    pendingPasswordResets.delete(resolvedKey);
    const saved = commitWorkspaceDb(schoolId, { ...currentDb, admins: nextAdmins, auditLogs });
    res.json({ ok: true, schoolId, db: saved, version: serverVersion });
  });

  // --- Hybrid Sync Endpoint (/.netlify/functions/sync) ---
  app.all('/.netlify/functions/sync', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const method = req.method.toUpperCase();
    if (method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    const schoolId = resolveRequestSchoolId(req);

    // Use real Cloud SQL PostgreSQL whenever DB_HOST/DB_USER/DB_NAME are configured
    if (isCloudSqlConfigured()) {
      try {
        if (method === 'GET') {
          const actionQuery =
            typeof req.query?.action === 'string' ? req.query.action.trim() : '';
          if (actionQuery === 'lookup-voter') {
            const nis = typeof req.query?.nis === 'string' ? req.query.nis : '';
            const lookup = await lookupVoterInCloudSql(schoolId, nis);
            res.json(lookup);
            return;
          }
          const since = typeof req.query?.since === 'string' ? req.query.since : undefined;
          const payload = await getHybridSyncPayload({ schoolId, since });
          res.json(payload);
          return;
        }
        const body =
          req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
        const result = await handleHybridActionRequest({
          method,
          body,
          schoolIdFromQuery: schoolId,
        });
        res.status(result.status).json(result.body);
        return;
      } catch (err) {
        console.error('Hybrid Cloud SQL route error:', err instanceof Error ? err.message : err);
        res.status(500).json({ ok: false, error: 'Gagal memproses operasi Cloud SQL PostgreSQL.' });
        return;
      }
    }

    // Preview / local container fallback using multi-tenant store with incremental ?since= timestamps
    if (method === 'GET') {
      const actionQuery = typeof req.query?.action === 'string' ? req.query.action.trim() : '';
      if (actionQuery === 'lookup-voter') {
        const nis = typeof req.query?.nis === 'string' ? req.query.nis.trim().toLowerCase() : '';
        const ws = getExistingWorkspaceDb(schoolId);
        const voter = ws ? ws.voters.find((v) => v.nis.trim().toLowerCase() === nis) : undefined;
        res.json(
          voter
            ? { ok: true, found: true, voter, alreadyVoted: Boolean(voter.hasVoted) }
            : { ok: true, found: false }
        );
        return;
      }
      const since = typeof req.query?.since === 'string' ? req.query.since : undefined;
      res.json(buildLocalHybridSyncPayload(schoolId, since));
      return;
    }

    const body =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const action = String(body.action || '').trim().toUpperCase();
    const syncTimestamp = () => new Date(Math.max(Date.now(), serverVersion)).toISOString();

    if (action === 'REGISTER_SCHOOL') {
      const { school, initialAdmin } = body as { school?: SchoolAccount; initialAdmin?: AdminUser };
      if (!school || !school.id || !isValidSchoolId(school.id) || !school.schoolName) {
        res.status(400).json({ ok: false, error: 'Data pendaftaran sekolah tidak valid.' });
        return;
      }
      if (store.schools[school.id]) {
        res.status(409).json({ ok: false, error: 'ID Sekolah sudah terdaftar.' });
        return;
      }
      const cleanAdminUsername = (school.adminUsername || '').trim().toLowerCase();
      const dupUser = Object.values(store.schools).find(
        (s) => s.status !== 'rejected' && s.adminUsername.trim().toLowerCase() === cleanAdminUsername
      );
      if (dupUser) {
        res.status(409).json({
          ok: false,
          error: `Username "@${cleanAdminUsername}" sudah digunakan. Gunakan username admin sekolah yang lain.`,
        });
        return;
      }
      if (!store.masterSettings.allowSelfRegistration) {
        res.status(403).json({
          ok: false,
          error: 'Pendaftaran sekolah mandiri sedang ditutup sementara oleh Master Admin.',
        });
        return;
      }
      const nowIso = new Date().toISOString();
      const pendingSchool: SchoolAccount = {
        ...school,
        status: 'pending',
        createdAt: school.createdAt || nowIso,
        updatedAt: nowIso,
      };
      const safeInitialAdmin: AdminUser = initialAdmin
        ? {
            ...initialAdmin,
            role: 'SUPERADMIN',
            schoolId: pendingSchool.id,
            password: initialAdmin.password.startsWith('sha256$')
              ? initialAdmin.password
              : createPasswordHash(initialAdmin.password),
          }
        : {
            id: `adm_${pendingSchool.id}_super`,
            username: pendingSchool.adminUsername,
            password: pendingSchool.adminPasswordHash || createPasswordHash('Sekolah123!'),
            fullName: pendingSchool.contactPerson,
            role: 'SUPERADMIN',
            schoolId: pendingSchool.id,
            whatsappNumber: pendingSchool.whatsappNumber,
            createdAt: nowIso,
          };
      store.schools[pendingSchool.id] = pendingSchool;
      hybridDeltaMeta.schoolUpdatedAt.set(pendingSchool.id, Date.now());
      commitWorkspaceDb(
        pendingSchool.id,
        createInitialSchoolDatabase(pendingSchool, safeInitialAdmin)
      );
      res.json({ ok: true, syncTimestamp: syncTimestamp(), school: sanitizeSchoolForPublic(pendingSchool) });
      return;
    }

    if (action === 'UPDATE_SCHOOL_STATUS') {
      const { schoolId: targetSid, status, masterEmail, rejectionReason } = body as {
        schoolId?: string;
        status?: SchoolStatus;
        masterEmail?: string;
        rejectionReason?: string;
      };
      if (!isMasterAdminEmail(masterEmail)) {
        res.status(403).json({ ok: false, error: 'Hanya Master Admin yang dapat memverifikasi akun sekolah.' });
        return;
      }
      if (!targetSid || !store.schools[targetSid]) {
        res.status(404).json({ ok: false, error: 'Akun sekolah tidak ditemukan.' });
        return;
      }
      if (!status || !['pending', 'verified', 'rejected', 'suspended'].includes(status)) {
        res.status(400).json({ ok: false, error: 'Status verifikasi tidak valid.' });
        return;
      }
      const updated = transitionSchoolStatus(store.schools[targetSid], status, masterEmail!, rejectionReason);
      store.schools[targetSid] = updated;
      hybridDeltaMeta.schoolUpdatedAt.set(targetSid, Date.now());
      if (!store.workspaces[targetSid]) {
        commitWorkspaceDb(targetSid, createInitialSchoolDatabase(updated));
      } else {
        persistStore(store);
      }
      res.json({ ok: true, syncTimestamp: syncTimestamp(), school: sanitizeSchoolForPublic(updated) });
      return;
    }

    if (action === 'DELETE_SCHOOL') {
      const { schoolId: targetSid, masterEmail } = body as { schoolId?: string; masterEmail?: string };
      if (!isMasterAdminEmail(masterEmail)) {
        res.status(403).json({ ok: false, error: 'Hanya Master Admin yang dapat menghapus akun sekolah.' });
        return;
      }
      if (!targetSid || !isValidSchoolId(targetSid)) {
        res.status(400).json({ ok: false, error: 'ID sekolah tidak valid.' });
        return;
      }
      delete store.schools[targetSid];
      delete store.workspaces[targetSid];
      store.proRequests = store.proRequests.filter((r) => r.schoolId !== targetSid);
      store.supportMessages = store.supportMessages.filter((m) => m.schoolId !== targetSid);
      hybridDeltaMeta.deletedSchoolIds.set(targetSid, Date.now());
      persistStore(store);
      res.json({ ok: true, syncTimestamp: syncTimestamp() });
      return;
    }

    if (action === 'SCHOOL_LOGIN') {
      const { schoolId: targetSid, username, password } = body as {
        schoolId?: string;
        username?: string;
        password?: string;
      };
      const u = (username || '').trim().toLowerCase();
      const pw = password || '';
      const candidateSchools =
        targetSid && isValidSchoolId(targetSid)
          ? store.schools[targetSid]
            ? [store.schools[targetSid]]
            : []
          : Object.values(store.schools);
      const resolution = resolveSchoolLoginAcrossWorkspaces(
        u,
        pw,
        candidateSchools,
        (sid) => getWorkspaceDb(sid).admins
      );
      if (!resolution.ok) {
        res.status(resolution.blockedStatus ? 403 : 401).json({ ok: false, error: resolution.error });
        return;
      }
      const ws = getWorkspaceDb(resolution.school.id);
      res.json({
        ok: true,
        syncTimestamp: syncTimestamp(),
        admin: resolution.admin,
        school: sanitizeSchoolForPublic(resolution.school),
        db: ws,
      });
      return;
    }

    if (action === 'ADMIN_QR_LOGIN') {
      const { qrPayload, schoolId: targetSid } = body as { qrPayload?: string; schoolId?: string };
      if (!qrPayload || typeof qrPayload !== 'string') {
        res.status(400).json({ ok: false, error: 'Payload QR Code Panitia tidak valid.' });
        return;
      }
      const candidateSchools =
        targetSid && isValidSchoolId(targetSid)
          ? store.schools[targetSid]
            ? [store.schools[targetSid]]
            : []
          : Object.values(store.schools);
      const resolution = resolveSchoolQrLoginAcrossWorkspaces(
        qrPayload,
        candidateSchools,
        (sid) => getWorkspaceDb(sid).admins
      );
      if (!resolution.ok) {
        res.status(resolution.blockedStatus ? 403 : 401).json({ ok: false, error: resolution.error });
        return;
      }
      const ws = getWorkspaceDb(resolution.school.id);
      res.json({
        ok: true,
        syncTimestamp: syncTimestamp(),
        schoolId: resolution.school.id,
        school: sanitizeSchoolForPublic(resolution.school),
        admin: resolution.admin,
        db: ws,
      });
      return;
    }

    if (action === 'UPDATE_MASTER_SETTINGS') {
      const { settings, masterEmail } = body as {
        settings?: MasterPlatformSettings;
        masterEmail?: string;
      };
      if (!isMasterAdminEmail(masterEmail)) {
        res.status(403).json({ ok: false, error: 'Akses ditolak: hanya Master Admin.' });
        return;
      }
      if (!settings) {
        res.status(400).json({ ok: false, error: 'Pengaturan platform tidak valid.' });
        return;
      }
      const rawLogo =
        typeof settings.platformLogoUrl === 'string' ? settings.platformLogoUrl.trim() : '';
      const safeLogoUrl =
        rawLogo.length <= 250000
          ? rawLogo
          : typeof store.masterSettings.platformLogoUrl === 'string'
            ? store.masterSettings.platformLogoUrl
            : '';
      const rawSig =
        typeof settings.masterSignatureUrl === 'string' ? settings.masterSignatureUrl.trim() : '';
      const safeSignatureUrl =
        rawSig.length <= 250000
          ? rawSig
          : typeof store.masterSettings.masterSignatureUrl === 'string'
            ? store.masterSettings.masterSignatureUrl
            : '';
      store.masterSettings = {
        ...store.masterSettings,
        ...settings,
        platformLogoUrl: safeLogoUrl,
        masterSignatureUrl: safeSignatureUrl,
        theme: resolveTheme(settings.theme),
        updatedBy: masterEmail!.trim().toLowerCase(),
        updatedAt: new Date().toISOString(),
      };
      hybridDeltaMeta.masterUpdatedAt = Date.now();
      persistStore(store);
      res.json({ ok: true, syncTimestamp: syncTimestamp(), settings: store.masterSettings });
      return;
    }

    if (action === 'CAST_VOTE') {
      const currentDb = getWorkspaceDb(schoolId);
      const { voterId, candidateId } = body as { voterId?: string; candidateId?: string };
      if (!voterId || !candidateId) {
        res.status(400).json({ ok: false, error: 'Parameter pemilih atau kandidat tidak lengkap.' });
        return;
      }
      try {
        const { nextState, receipt } = castVoteInState(currentDb, voterId, candidateId);
        const saved = commitWorkspaceDb(schoolId, nextState);
        res.json({ ok: true, syncTimestamp: syncTimestamp(), schoolId, db: saved, receipt });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal mencatat suara.';
        res.status(409).json({ ok: false, schoolId, error: msg, db: currentDb });
      }
      return;
    }

    if (action === 'UPDATE_VOTERS' || action === 'DELETE_VOTERS') {
      const currentDb = getWorkspaceDb(schoolId);
      const { voters, actorName, actorRole, logAction, detail } = body as {
        voters?: Voter[];
        actorName?: string;
        actorRole?: AdminRole | 'SYSTEM';
        logAction?: string;
        detail?: string;
      };
      if (!Array.isArray(voters)) {
        res.status(400).json({ ok: false, error: 'Daftar pemilih tidak valid.' });
        return;
      }
      const entCheck = validateVoterUpdateEntitlement(voters, store.schools[schoolId], isAdditionalVoter);
      if (!entCheck.ok) {
        res.status(403).json({ ok: false, error: entCheck.error });
        return;
      }
      const auditLogs =
        actorName && logAction && detail
          ? prependAudit(currentDb.auditLogs, actorName, actorRole || 'ADMIN', logAction, detail)
          : currentDb.auditLogs;
      const saved = commitWorkspaceDb(schoolId, { ...currentDb, voters, auditLogs });
      res.json({ ok: true, syncTimestamp: syncTimestamp(), schoolId, db: saved });
      return;
    }

    if (action === 'EDIT_VOTER') {
      const currentDb = getWorkspaceDb(schoolId);
      const { voterId, nis, name, kelas, hasVoted, votedCandidateId, actorName, actorRole } =
        body as {
          voterId?: string;
          nis?: string;
          name?: string;
          kelas?: string;
          hasVoted?: boolean;
          votedCandidateId?: string;
          actorName?: string;
          actorRole?: AdminRole;
        };
      if (!voterId || typeof nis !== 'string' || typeof name !== 'string' || typeof kelas !== 'string') {
        res.status(400).json({ ok: false, error: 'Data pemilih tidak lengkap.' });
        return;
      }
      try {
        const { nextState } = applyVoterEditInState(
          currentDb,
          voterId,
          { nis, name, kelas, hasVoted: Boolean(hasVoted), votedCandidateId },
          {
            fullName: actorName || 'Panitia OSIS',
            role: actorRole === 'SUPERADMIN' ? 'SUPERADMIN' : 'ADMIN',
          }
        );
        const saved = commitWorkspaceDb(schoolId, nextState);
        res.json({ ok: true, syncTimestamp: syncTimestamp(), schoolId, db: saved });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal memperbarui pemilih.';
        res.status(400).json({ ok: false, schoolId, error: msg, db: currentDb });
      }
      return;
    }

    if (action === 'UPDATE_CANDIDATES' || action === 'DELETE_CANDIDATES') {
      const currentDb = getWorkspaceDb(schoolId);
      const { candidates, actorName, actorRole, logAction, detail } = body as {
        candidates?: Candidate[];
        actorName?: string;
        actorRole?: AdminRole | 'SYSTEM';
        logAction?: string;
        detail?: string;
      };
      if (!Array.isArray(candidates)) {
        res.status(400).json({ ok: false, error: 'Daftar kandidat tidak valid.' });
        return;
      }
      const candCheck = validateCandidateUpdateEntitlement(candidates, store.schools[schoolId]);
      if (!candCheck.ok) {
        res.status(403).json({ ok: false, error: candCheck.error });
        return;
      }
      const auditLogs =
        actorName && logAction && detail
          ? prependAudit(currentDb.auditLogs, actorName, actorRole || 'SUPERADMIN', logAction, detail)
          : currentDb.auditLogs;
      const saved = commitWorkspaceDb(schoolId, { ...currentDb, candidates, auditLogs });
      res.json({ ok: true, syncTimestamp: syncTimestamp(), schoolId, db: saved });
      return;
    }

    if (action === 'UPDATE_ADMINS') {
      const currentDb = getWorkspaceDb(schoolId);
      const { admins, actorName, actorRole, logAction, detail } = body as {
        admins?: AdminUser[];
        actorName?: string;
        actorRole?: AdminRole | 'SYSTEM';
        logAction?: string;
        detail?: string;
      };
      if (!Array.isArray(admins) || admins.length === 0) {
        res.status(400).json({ ok: false, error: 'Minimal satu akun pengelola harus tersedia.' });
        return;
      }
      const sanitizedAdmins = ensureAdminQrTokens(
        filterPanitiaForSchoolAdmin(admins).map((a) => ({ ...a, schoolId }))
      ).admins;
      const auditLogs =
        actorName && logAction && detail
          ? prependAudit(currentDb.auditLogs, actorName, actorRole || 'SUPERADMIN', logAction, detail)
          : currentDb.auditLogs;
      const saved = commitWorkspaceDb(schoolId, { ...currentDb, admins: sanitizedAdmins, auditLogs });
      res.json({ ok: true, syncTimestamp: syncTimestamp(), schoolId, db: saved });
      return;
    }

    if (action === 'UPDATE_SETTINGS') {
      const currentDb = getWorkspaceDb(schoolId);
      const { settings, actorName, actorRole, logAction, detail } = body as {
        settings?: ElectionSettings;
        actorName?: string;
        actorRole?: AdminRole | 'SYSTEM';
        logAction?: string;
        detail?: string;
      };
      if (!settings) {
        res.status(400).json({ ok: false, error: 'Data pengaturan tidak valid.' });
        return;
      }
      const entitlements = getSchoolEntitlements(store.schools[schoolId]);
      const effectiveSettings = enforceRegulerElectionSettings(
        settings,
        entitlements,
        store.masterSettings
      );
      if (store.schools[schoolId]) {
        store.schools[schoolId] = {
          ...store.schools[schoolId],
          ...(entitlements.canEditSchoolIdentity
            ? {
                schoolName: effectiveSettings.schoolName || store.schools[schoolId].schoolName,
                logoUrl: effectiveSettings.logoUrl || store.schools[schoolId].logoUrl,
              }
            : {}),
          academicYear: effectiveSettings.academicYear || store.schools[schoolId].academicYear,
          electionTitle: effectiveSettings.electionTitle || store.schools[schoolId].electionTitle,
          updatedAt: new Date().toISOString(),
        };
      }
      const auditLogs =
        actorName && logAction && detail
          ? prependAudit(currentDb.auditLogs, actorName, actorRole || 'SUPERADMIN', logAction, detail)
          : currentDb.auditLogs;
      const saved = commitWorkspaceDb(schoolId, {
        ...currentDb,
        settings: effectiveSettings,
        auditLogs,
      });
      res.json({ ok: true, syncTimestamp: syncTimestamp(), schoolId, db: saved });
      return;
    }

    if (action === 'TOGGLE_SECRET_MODE') {
      const currentDb = getWorkspaceDb(schoolId);
      const { hideLiveResults, actorName, actorRole } = body as {
        hideLiveResults?: boolean;
        actorName?: string;
        actorRole?: AdminRole | 'SYSTEM';
      };
      const nextHide =
        typeof hideLiveResults === 'boolean'
          ? hideLiveResults
          : !currentDb.settings.hideLiveResults;
      const auditLogs = prependAudit(
        currentDb.auditLogs,
        actorName || 'Operator Live Monitor',
        actorRole || 'SYSTEM',
        'TOGGLE_SECRET_MODE',
        nextHide
          ? 'Menyembunyikan angka hasil pada Live Monitor.'
          : 'Menampilkan angka hasil pada Live Monitor.'
      );
      const saved = commitWorkspaceDb(schoolId, {
        ...currentDb,
        settings: { ...currentDb.settings, hideLiveResults: nextHide },
        auditLogs,
      });
      res.json({ ok: true, syncTimestamp: syncTimestamp(), schoolId, db: saved });
      return;
    }

    if (action === 'RESET_ELECTION') {
      const currentDb = getWorkspaceDb(schoolId);
      const { actor } = body as { actor?: AdminUser };
      if (!actor) {
        res.status(400).json({ ok: false, error: 'Aktor reset tidak valid.' });
        return;
      }
      const resetState = resetElectionData(currentDb, actor);
      const saved = commitWorkspaceDb(schoolId, resetState, undefined, true);
      res.json({ ok: true, syncTimestamp: syncTimestamp(), schoolId, db: saved });
      return;
    }

    if (action === 'RESTORE_DATABASE') {
      const { db: incomingDb, preserveTimestamp } = body as {
        db?: Partial<DatabaseState>;
        preserveTimestamp?: boolean;
      };
      if (!incomingDb || !Array.isArray(incomingDb.voters) || !Array.isArray(incomingDb.candidates)) {
        res.status(400).json({ ok: false, error: 'Snapshot database tidak valid.' });
        return;
      }
      const voterCheck = validateVoterUpdateEntitlement(
        incomingDb.voters,
        store.schools[schoolId],
        isAdditionalVoter
      );
      if (!voterCheck.ok) {
        res.status(403).json({ ok: false, error: voterCheck.error });
        return;
      }
      const candCheck = validateCandidateUpdateEntitlement(
        incomingDb.candidates,
        store.schools[schoolId]
      );
      if (!candCheck.ok) {
        res.status(403).json({ ok: false, error: candCheck.error });
        return;
      }
      const normalized = normalizeState(incomingDb, schoolId, store.schools[schoolId]);
      const entitlements = getSchoolEntitlements(store.schools[schoolId]);
      normalized.settings = enforceRegulerElectionSettings(
        normalized.settings,
        entitlements,
        store.masterSettings
      );
      const preservedTs =
        preserveTimestamp && typeof normalized.lastUpdated === 'number' && normalized.lastUpdated > 0
          ? normalized.lastUpdated
          : undefined;
      const saved = commitWorkspaceDb(schoolId, normalized, preservedTs);
      res.json({ ok: true, syncTimestamp: syncTimestamp(), schoolId, db: saved });
      return;
    }

    if (action === 'LOG_ADMIN_LOGIN') {
      const currentDb = getWorkspaceDb(schoolId);
      const { actorName, actorRole, detail } = body as {
        actorName?: string;
        actorRole?: AdminRole;
        detail?: string;
      };
      if (!actorName || !actorRole) {
        res.status(400).json({ ok: false });
        return;
      }
      const auditLogs = prependAudit(
        currentDb.auditLogs,
        actorName,
        actorRole,
        'ADMIN_LOGIN',
        detail || `Login ke Panel Pengelola sebagai ${actorRole}.`
      );
      const saved = commitWorkspaceDb(schoolId, { ...currentDb, auditLogs });
      res.json({ ok: true, syncTimestamp: syncTimestamp(), schoolId, db: saved });
      return;
    }

    if (action === 'FORGOT_PASSWORD_REQUEST') {
      const { schoolId: explicitSchoolId, username, whatsappNumber } = body as {
        schoolId?: string;
        username?: string;
        whatsappNumber?: string;
      };
      const u = (username || '').trim().toLowerCase();
      const waNorm = normalizeWhatsappNumber(whatsappNumber || '');
      if (!u || !waNorm) {
        res.status(400).json({
          ok: false,
          error: 'Masukkan username dan nomor WhatsApp pengelola yang terdaftar.',
        });
        return;
      }
      const candidateSchools =
        explicitSchoolId && isValidSchoolId(explicitSchoolId) && store.schools[explicitSchoolId]
          ? [store.schools[explicitSchoolId]]
          : Object.values(store.schools).filter((s) => s.status === 'verified');
      let matchedSchoolId: string | null = null;
      let matchedAdmin: AdminUser | null = null;
      let matchedStoredWa = '';
      let foundUsernameOnly = false;
      for (const s of candidateSchools) {
        if (s.status !== 'verified') continue;
        const ws = getWorkspaceDb(s.id);
        const candidateAdmin = filterPanitiaForSchoolAdmin(ws.admins).find(
          (a) => a.username.trim().toLowerCase() === u
        );
        if (!candidateAdmin) continue;
        foundUsernameOnly = true;
        const storedWa = normalizeWhatsappNumber(candidateAdmin.whatsappNumber || '');
        if (storedWa && storedWa === waNorm) {
          matchedSchoolId = s.id;
          matchedAdmin = candidateAdmin;
          matchedStoredWa = storedWa;
          break;
        }
      }
      if (!matchedSchoolId || !matchedAdmin) {
        res.status(foundUsernameOnly ? 400 : 404).json({
          ok: false,
          error: foundUsernameOnly
            ? 'Nomor WhatsApp tidak sesuai dengan nomor yang terdaftar pada Manajemen Akun Panitia.'
            : 'Username pengelola tidak ditemukan.',
        });
        return;
      }
      const currentDb = getWorkspaceDb(matchedSchoolId);
      const otp = generateSixDigitToken();
      pendingPasswordResets.set(`${matchedSchoolId}:${matchedAdmin.username.toLowerCase()}`, {
        otp,
        adminId: matchedAdmin.id,
        schoolId: matchedSchoolId,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });
      const msg = `Konfirmasi Reset Kata Sandi ${matchedAdmin.role} (${matchedAdmin.fullName}) pada E-VOTING PENGURUS OSIS ${currentDb.settings.schoolName}. Kode konfirmasi Anda: ${otp}`;
      const waUrl = `https://wa.me/${matchedStoredWa}?text=${encodeURIComponent(msg)}`;
      const auditLogs = prependAudit(
        currentDb.auditLogs,
        matchedAdmin.fullName,
        matchedAdmin.role,
        'FORGOT_PASSWORD_REQUEST',
        `Mengirim kode konfirmasi lupa kata sandi ke WhatsApp ${maskWhatsappNumber(matchedAdmin.whatsappNumber || matchedStoredWa)}.`
      );
      const saved = commitWorkspaceDb(matchedSchoolId, { ...currentDb, auditLogs });
      res.json({
        ok: true,
        syncTimestamp: syncTimestamp(),
        schoolId: matchedSchoolId,
        db: saved,
        maskedWhatsapp: maskWhatsappNumber(matchedAdmin.whatsappNumber || matchedStoredWa),
        waUrl,
        otpPreview: otp,
        adminFullName: matchedAdmin.fullName,
        role: matchedAdmin.role,
      });
      return;
    }

    if (action === 'FORGOT_PASSWORD_RESET') {
      const { schoolId: explicitSchoolId, username, otp, newPassword } = body as {
        schoolId?: string;
        username?: string;
        otp?: string;
        newPassword?: string;
      };
      const u = (username || '').trim().toLowerCase();
      let resolvedRecord:
        | { otp: string; adminId: string; schoolId: string; expiresAt: number }
        | undefined;
      let resolvedKey = '';
      if (explicitSchoolId && isValidSchoolId(explicitSchoolId)) {
        resolvedKey = `${explicitSchoolId}:${u}`;
        resolvedRecord = pendingPasswordResets.get(resolvedKey);
      } else {
        for (const [k, rec] of pendingPasswordResets.entries()) {
          if (k.endsWith(`:${u}`) && rec.expiresAt >= Date.now()) {
            resolvedKey = k;
            resolvedRecord = rec;
            break;
          }
        }
      }
      if (!resolvedRecord || resolvedRecord.expiresAt < Date.now()) {
        res.status(400).json({
          ok: false,
          error: 'Sesi konfirmasi telah kedaluwarsa. Silakan ajukan konfirmasi WhatsApp ulang.',
        });
        return;
      }
      if ((otp || '').trim() !== resolvedRecord.otp) {
        res.status(400).json({ ok: false, error: 'Kode konfirmasi WhatsApp tidak cocok.' });
        return;
      }
      if (!newPassword || newPassword.length < 4) {
        res.status(400).json({ ok: false, error: 'Kata sandi baru minimal 4 karakter.' });
        return;
      }
      const targetSid = resolvedRecord.schoolId;
      const currentDb = getWorkspaceDb(targetSid);
      const targetAdmin = currentDb.admins.find((a) => a.id === resolvedRecord!.adminId);
      if (!targetAdmin) {
        res.status(404).json({ ok: false, error: 'Akun pengelola tidak ditemukan.' });
        return;
      }
      const hashedPassword = createPasswordHash(newPassword);
      const nextAdmins = currentDb.admins.map((a) =>
        a.id === resolvedRecord!.adminId ? { ...a, password: hashedPassword } : a
      );
      if (
        store.schools[targetSid] &&
        store.schools[targetSid].adminUsername.trim().toLowerCase() ===
          targetAdmin.username.trim().toLowerCase()
      ) {
        store.schools[targetSid] = {
          ...store.schools[targetSid],
          adminPasswordHash: hashedPassword,
          updatedAt: new Date().toISOString(),
        };
      }
      const auditLogs = prependAudit(
        currentDb.auditLogs,
        targetAdmin.fullName,
        targetAdmin.role,
        'RESET_ADMIN_PASSWORD',
        `Mengatur ulang kata sandi akun @${targetAdmin.username} setelah konfirmasi WhatsApp.`
      );
      pendingPasswordResets.delete(resolvedKey);
      const saved = commitWorkspaceDb(targetSid, { ...currentDb, admins: nextAdmins, auditLogs });
      res.json({ ok: true, syncTimestamp: syncTimestamp(), schoolId: targetSid, db: saved });
      return;
    }

    if (action === 'CLAIM_PRO_DEMO' || action === 'DISMISS_PRO_DEMO') {
      const existing = store.schools[schoolId];
      if (!existing) {
        res.status(404).json({ ok: false, error: 'Akun sekolah tidak ditemukan.' });
        return;
      }
      if (action === 'CLAIM_PRO_DEMO' && existing.proDemoClaimed) {
        res.status(409).json({
          ok: false,
          error: 'Demo gratis 2 hari sudah pernah digunakan pada akun sekolah ini.',
        });
        return;
      }
      const nextSchool =
        action === 'CLAIM_PRO_DEMO'
          ? activateProDemoInSchool(existing)
          : dismissProDemoInSchool(existing);
      store.schools[schoolId] = nextSchool;
      hybridDeltaMeta.schoolUpdatedAt.set(schoolId, Date.now());
      persistStore(store);
      res.json({
        ok: true,
        syncTimestamp: syncTimestamp(),
        schoolId,
        school: sanitizeSchoolForPublic(nextSchool),
      });
      return;
    }

    if (action === 'EXPIRE_PRO_TO_REGULER') {
      const existing = store.schools[schoolId];
      if (!existing) {
        res.status(404).json({ ok: false, error: 'Sekolah tidak ditemukan.' });
        return;
      }
      const currentDb = getWorkspaceDb(schoolId);
      const defaults = getDefaultAppIdentity(store.masterSettings);
      const revertedSettings: ElectionSettings = {
        ...currentDb.settings,
        schoolName: defaults.appName,
        logoUrl: defaults.appLogoUrl,
        voterLoginMode: 'NISN',
        theme: { ...DEFAULT_THEME },
      };
      const updatedSchool: SchoolAccount = {
        ...existing,
        planTier: 'REGULER',
        proExpiresAt: undefined,
        activePackageId: undefined,
        activePackageName: undefined,
        proUpdatedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      store.schools[schoolId] = updatedSchool;
      const saved = commitWorkspaceDb(schoolId, { ...currentDb, settings: revertedSettings });
      res.json({
        ok: true,
        syncTimestamp: syncTimestamp(),
        schoolId,
        school: sanitizeSchoolForPublic(updatedSchool),
        db: saved,
      });
      return;
    }

    if (action === 'SUBMIT_PRO_REQUEST') {
      const reqPayload = body.request as Partial<ProUpgradeRequest> | undefined;
      if (
        !reqPayload ||
        !reqPayload.packageId ||
        !reqPayload.paymentMethodId ||
        !reqPayload.senderName?.trim() ||
        !reqPayload.paymentProofUrl?.trim()
      ) {
        res.status(400).json({
          ok: false,
          error: 'Lengkapi pilihan paket, metode pembayaran, nama pengirim, dan bukti transfer.',
        });
        return;
      }
      const proof = reqPayload.paymentProofUrl.trim();
      if (proof.length > 350000) {
        res.status(400).json({ ok: false, error: 'Ukuran gambar bukti pembayaran terlalu besar.' });
        return;
      }
      const school = store.schools[schoolId];
      if (!school) {
        res.status(404).json({ ok: false, error: 'Akun sekolah tidak ditemukan.' });
        return;
      }
      const pkg = store.proPackages.find((p) => p.id === reqPayload.packageId) || null;
      const pm = store.proPaymentMethods.find((m) => m.id === reqPayload.paymentMethodId) || null;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const newReq: ProUpgradeRequest = {
        id: `proreq_${crypto.randomBytes(6).toString('hex')}`,
        schoolId,
        schoolName: school.schoolName,
        npsn: school.npsn,
        requesterUsername: reqPayload.requesterUsername || school.adminUsername,
        requesterName: reqPayload.requesterName || school.contactPerson,
        packageId: pkg?.id || reqPayload.packageId,
        packageName: pkg?.name || reqPayload.packageName || 'Paket Mode Pro',
        amountIdr: pkg ? pkg.priceIdr : Math.max(0, Number(reqPayload.amountIdr || 0)),
        durationDays: pkg ? pkg.durationDays : Math.max(1, Number(reqPayload.durationDays || 30)),
        paymentMethodId: pm?.id || reqPayload.paymentMethodId,
        paymentMethodLabel: pm
          ? `${pm.providerName} (${pm.accountNumber})`
          : reqPayload.paymentMethodLabel || 'Transfer',
        senderName: reqPayload.senderName.trim(),
        paymentProofUrl: proof,
        notes: reqPayload.notes?.trim() || undefined,
        status: 'pending',
        notifiedSchool: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.proRequests = [newReq, ...store.proRequests];
      hybridDeltaMeta.proRequestsUpdatedAt.set(newReq.id, nowMs);
      persistStore(store);
      res.json({ ok: true, syncTimestamp: syncTimestamp(), request: newReq });
      return;
    }

    if (action === 'REVIEW_PRO_REQUEST') {
      const masterEmail = typeof body.masterEmail === 'string' ? body.masterEmail : '';
      if (!isMasterAdminEmail(masterEmail)) {
        res.status(403).json({
          ok: false,
          error: 'Hanya Master Admin yang dapat memverifikasi pembayaran Mode Pro.',
        });
        return;
      }
      const requestId = typeof body.requestId === 'string' ? body.requestId : '';
      const decision =
        body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : '';
      if (!requestId || !decision) {
        res.status(400).json({ ok: false, error: 'Parameter verifikasi Mode Pro tidak valid.' });
        return;
      }
      const idx = store.proRequests.findIndex((r) => r.id === requestId);
      if (idx === -1) {
        res.status(404).json({ ok: false, error: 'Permohonan Mode Pro tidak ditemukan.' });
        return;
      }
      const existingReq = store.proRequests[idx];
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      let updatedSchool: SchoolAccount | undefined;
      let receiptCode = existingReq.receiptCode;
      let proExpiresAt = existingReq.proExpiresAt;

      if (decision === 'approved') {
        const targetSchool = store.schools[existingReq.schoolId];
        if (targetSchool) {
          receiptCode = `PRO-${new Date(nowMs).getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
          updatedSchool = activatePaidProInSchool(
            targetSchool,
            {
              packageId: existingReq.packageId,
              packageName: existingReq.packageName,
              durationDays: existingReq.durationDays,
              receiptCode,
            },
            nowMs
          );
          proExpiresAt = updatedSchool.proExpiresAt;
          store.schools[updatedSchool.id] = updatedSchool;
          hybridDeltaMeta.schoolUpdatedAt.set(updatedSchool.id, nowMs);
        }
      }

      const updatedReq: ProUpgradeRequest = {
        ...existingReq,
        status: decision,
        rejectionReason:
          decision === 'rejected'
            ? typeof body.rejectionReason === 'string'
              ? body.rejectionReason.trim()
              : 'Bukti pembayaran belum sesuai.'
            : undefined,
        receiptCode,
        verifiedBy: masterEmail.trim().toLowerCase(),
        verifiedAt: nowIso,
        proExpiresAt,
        notifiedSchool: false,
        updatedAt: nowIso,
      };
      store.proRequests = store.proRequests.map((r, i) => (i === idx ? updatedReq : r));
      hybridDeltaMeta.proRequestsUpdatedAt.set(updatedReq.id, nowMs);
      persistStore(store);
      res.json({
        ok: true,
        syncTimestamp: syncTimestamp(),
        request: updatedReq,
        school: updatedSchool ? sanitizeSchoolForPublic(updatedSchool) : undefined,
      });
      return;
    }

    if (action === 'MARK_PRO_NOTIFICATIONS_READ') {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      store.proRequests = store.proRequests.map((r) => {
        if (r.schoolId === schoolId && r.status !== 'pending' && !r.notifiedSchool) {
          hybridDeltaMeta.proRequestsUpdatedAt.set(r.id, nowMs);
          return { ...r, notifiedSchool: true, updatedAt: nowIso };
        }
        return r;
      });
      persistStore(store);
      res.json({ ok: true, syncTimestamp: syncTimestamp() });
      return;
    }

    if (action === 'UPSERT_PRO_CONFIG') {
      const masterEmail = typeof body.masterEmail === 'string' ? body.masterEmail : '';
      if (!isMasterAdminEmail(masterEmail)) {
        res.status(403).json({ ok: false, error: 'Akses ditolak: hanya Master Admin.' });
        return;
      }
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      if (Array.isArray(body.proPackages)) {
        const nextPackages = (body.proPackages as ProPackage[]).map((p, idx) => ({
          ...p,
          priceIdr: Math.max(0, Math.round(Number(p.priceIdr || 0))),
          durationDays: Math.max(1, Math.round(Number(p.durationDays || 30))),
          isActive: p.isActive !== false,
          sortOrder: Number.isFinite(p.sortOrder) ? p.sortOrder : idx + 1,
          updatedAt: nowIso,
        }));
        const nextIds = new Set(nextPackages.map((p) => p.id));
        for (const prev of store.proPackages) {
          if (!nextIds.has(prev.id)) {
            hybridDeltaMeta.deletedProPackageIds.set(prev.id, nowMs);
          }
        }
        for (const p of nextPackages) {
          hybridDeltaMeta.deletedProPackageIds.delete(p.id);
          hybridDeltaMeta.proPackagesUpdatedAt.set(p.id, nowMs);
        }
        store.proPackages = nextPackages;
      }
      if (Array.isArray(body.proPaymentMethods)) {
        const nextMethods = (body.proPaymentMethods as ProPaymentMethod[]).map((m) => ({
          ...m,
          isActive: m.isActive !== false,
          updatedAt: nowIso,
        }));
        const nextIds = new Set(nextMethods.map((m) => m.id));
        for (const prev of store.proPaymentMethods) {
          if (!nextIds.has(prev.id)) {
            hybridDeltaMeta.deletedProPaymentMethodIds.set(prev.id, nowMs);
          }
        }
        for (const m of nextMethods) {
          hybridDeltaMeta.deletedProPaymentMethodIds.delete(m.id);
          hybridDeltaMeta.proPaymentMethodsUpdatedAt.set(m.id, nowMs);
        }
        store.proPaymentMethods = nextMethods;
      }
      persistStore(store);
      res.json({
        ok: true,
        syncTimestamp: syncTimestamp(),
        proPackages: store.proPackages,
        proPaymentMethods: store.proPaymentMethods,
      });
      return;
    }

    if (action === 'SET_SCHOOL_PLAN') {
      const masterEmail = typeof body.masterEmail === 'string' ? body.masterEmail : '';
      if (!isMasterAdminEmail(masterEmail)) {
        res.status(403).json({
          ok: false,
          error: 'Hanya Master Admin yang dapat mengubah paket sekolah.',
        });
        return;
      }
      const targetSid = typeof body.schoolId === 'string' ? body.schoolId : schoolId;
      const existing = store.schools[targetSid];
      if (!existing) {
        res.status(404).json({ ok: false, error: 'Akun sekolah tidak ditemukan.' });
        return;
      }
      const targetTier: SchoolPlanTier = body.planTier === 'PRO' ? 'PRO' : 'REGULER';
      const durationDays = Math.max(1, Math.round(Number(body.durationDays || 30)));
      const nowMs = Date.now();
      let nextSchool: SchoolAccount;
      if (targetTier === 'PRO') {
        nextSchool = activatePaidProInSchool(
          existing,
          {
            packageId: typeof body.packageId === 'string' ? body.packageId : 'manual_master_pro',
            packageName:
              typeof body.packageName === 'string'
                ? body.packageName
                : `Mode Pro (${durationDays} Hari)`,
            durationDays,
            receiptCode: `MSTR-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
          },
          nowMs
        );
        store.schools[targetSid] = nextSchool;
      } else {
        const currentDb = getWorkspaceDb(targetSid);
        const defaults = getDefaultAppIdentity(store.masterSettings);
        const revertedSettings: ElectionSettings = {
          ...currentDb.settings,
          schoolName: defaults.appName,
          logoUrl: defaults.appLogoUrl,
          voterLoginMode: 'NISN',
          theme: { ...DEFAULT_THEME },
        };
        nextSchool = {
          ...existing,
          planTier: 'REGULER',
          proExpiresAt: undefined,
          activePackageId: undefined,
          activePackageName: undefined,
          proUpdatedAt: new Date(nowMs).toISOString(),
          updatedAt: new Date(nowMs).toISOString(),
        };
        store.schools[targetSid] = nextSchool;
        commitWorkspaceDb(targetSid, { ...currentDb, settings: revertedSettings });
      }
      hybridDeltaMeta.schoolUpdatedAt.set(targetSid, nowMs);
      persistStore(store);
      res.json({
        ok: true,
        syncTimestamp: syncTimestamp(),
        school: sanitizeSchoolForPublic(nextSchool),
      });
      return;
    }

    if (action === 'SEND_CHAT_MESSAGE') {
      const text = typeof body.message === 'string' ? body.message.trim() : '';
      const senderRole: ChatSenderRole =
        body.senderRole === 'MASTER_ADMIN' ? 'MASTER_ADMIN' : 'SCHOOL_ADMIN';
      const senderName =
        typeof body.senderName === 'string' && body.senderName.trim()
          ? body.senderName.trim()
          : senderRole === 'MASTER_ADMIN'
            ? 'Master Admin'
            : 'Admin Sekolah';
      if (!text) {
        res.status(400).json({ ok: false, error: 'Pesan tidak boleh kosong.' });
        return;
      }
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const schoolName =
        store.schools[schoolId]?.schoolName ||
        (typeof body.schoolName === 'string' ? body.schoolName : 'Sekolah');
      const savedMsg: SupportChatMessage = {
        id: `msg_${crypto.randomBytes(6).toString('hex')}`,
        schoolId,
        schoolName,
        senderRole,
        senderName,
        message: text,
        readBySchool: senderRole === 'SCHOOL_ADMIN',
        readByMaster: senderRole === 'MASTER_ADMIN',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.supportMessages = [...store.supportMessages, savedMsg];
      hybridDeltaMeta.supportMessagesUpdatedAt.set(savedMsg.id, nowMs);
      persistStore(store);
      res.json({ ok: true, syncTimestamp: syncTimestamp(), message: savedMsg });
      return;
    }

    if (action === 'MARK_CHAT_READ') {
      const readerRole: ChatSenderRole =
        body.readerRole === 'MASTER_ADMIN' ? 'MASTER_ADMIN' : 'SCHOOL_ADMIN';
      const nowMs = Date.now();
      store.supportMessages = store.supportMessages.map((m) => {
        if (m.schoolId !== schoolId) return m;
        if (readerRole === 'MASTER_ADMIN' && !m.readByMaster) {
          hybridDeltaMeta.supportMessagesUpdatedAt.set(m.id, nowMs);
          return { ...m, readByMaster: true };
        }
        if (readerRole === 'SCHOOL_ADMIN' && !m.readBySchool) {
          hybridDeltaMeta.supportMessagesUpdatedAt.set(m.id, nowMs);
          return { ...m, readBySchool: true };
        }
        return m;
      });
      persistStore(store);
      res.json({ ok: true, syncTimestamp: syncTimestamp() });
      return;
    }

    res.status(400).json({ ok: false, error: 'Aksi sinkronisasi tidak dikenal.' });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`E-Voting OSIS server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
