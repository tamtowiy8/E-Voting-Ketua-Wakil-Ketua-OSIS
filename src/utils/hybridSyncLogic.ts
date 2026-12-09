import type {
  AdminUser,
  AuditLogEntry,
  Candidate,
  DatabaseState,
  ElectionSettings,
  ProPackage,
  ProPaymentMethod,
  ProUpgradeRequest,
  SchoolAccount,
  SupportChatMessage,
  Voter,
} from '../types/evoting.ts';
import { ensureAdminQrTokens } from './electionLogic.ts';
import {
  createPasswordHash,
  filterPanitiaForSchoolAdmin,
  mergeSchoolRegistries,
} from './schoolRegistry.ts';
import { resolveTheme } from './theme.ts';

export function computeOverlapSinceTimestamp(
  sinceIso: string | null | undefined,
  overlapMs = 2000
): string | undefined {
  if (!sinceIso || typeof sinceIso !== 'string') return undefined;
  const trimmed = sinceIso.trim();
  if (!trimmed) return undefined;
  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs) || parsedMs <= 0) {
    return trimmed;
  }
  const safeMs = Math.max(0, parsedMs - Math.max(0, overlapMs));
  return new Date(safeMs).toISOString();
}

export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return value;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function sanitizeAdminsForRelay(admins: AdminUser[]): AdminUser[] {
  const filtered = filterPanitiaForSchoolAdmin(Array.isArray(admins) ? admins : []);
  const { admins: withQr } = ensureAdminQrTokens(filtered);
  return withQr.map((admin) => {
    const pwd = typeof admin.password === 'string' ? admin.password : '';
    const safePassword =
      !pwd || pwd.startsWith('sha256$') ? pwd : createPasswordHash(pwd);
    return stripUndefinedDeep({
      ...admin,
      password: safePassword,
    });
  });
}

export function sanitizeSchoolsForRelay(schools: SchoolAccount[]): SchoolAccount[] {
  return (Array.isArray(schools) ? schools : []).map((school) => {
    const { adminPasswordHash: _omitted, ...rest } = school;
    return stripUndefinedDeep(rest);
  });
}

export function isHybridServerFallback(payload: unknown, httpStatus?: number): boolean {
  if (httpStatus === 503) {
    return true;
  }
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const obj = payload as {
    ok?: unknown;
    fallback?: unknown;
    cloudSqlConfigured?: unknown;
    code?: unknown;
    error?: unknown;
  };
  if (obj.ok === true) {
    return false;
  }
  if (obj.fallback === true || obj.cloudSqlConfigured === false) {
    return true;
  }
  if (obj.code === 'CLOUD_SQL_UNCONFIGURED') {
    return true;
  }
  if (
    typeof obj.error === 'string' &&
    /DB_HOST|DB_USER|DB_NAME|CLOUD_SQL_UNCONFIGURED|belum dikonfigurasi pada server/i.test(obj.error)
  ) {
    return true;
  }
  return false;
}

export interface HybridDeltaPayload {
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
  auditLogs?: AuditLogEntry[];
  workspaceUpdatedAt?: number;
}

export function shouldPullFromSignal(params: {
  incomingUpdatedBy: string;
  localSessionId: string;
  incomingLastUpdatedMs: number;
  lastPulledSignalMs: number;
  hasPendingWrites: boolean;
}): boolean {
  const {
    incomingUpdatedBy,
    localSessionId,
    incomingLastUpdatedMs,
    lastPulledSignalMs,
    hasPendingWrites,
  } = params;

  if (hasPendingWrites) {
    return false;
  }

  const remoteBy = incomingUpdatedBy.trim();
  const localBy = localSessionId.trim();
  if (!remoteBy || remoteBy === localBy) {
    return false;
  }

  if (!Number.isFinite(incomingLastUpdatedMs) || incomingLastUpdatedMs <= 0) {
    return false;
  }

  if (incomingLastUpdatedMs <= lastPulledSignalMs) {
    return false;
  }

  return true;
}

export function mergeSchoolsDelta(
  existing: SchoolAccount[],
  changedSchools: SchoolAccount[] = [],
  deletedSchoolIds: string[] = []
): SchoolAccount[] {
  const deletedSet = new Set(deletedSchoolIds.filter(Boolean));
  const filteredExisting = existing.filter((s) => !deletedSet.has(s.id));
  const filteredChanged = changedSchools.filter((s) => !deletedSet.has(s.id));
  return mergeSchoolRegistries(filteredExisting, filteredChanged);
}

export function mergeByIdDelta<T extends { id: string; updatedAt?: string }>(
  existing: T[],
  incoming: T[] = [],
  deletedIds: string[] = []
): T[] {
  const deletedSet = new Set(deletedIds);
  const map = new Map<string, T>();
  for (const item of existing) {
    if (!item || !item.id || deletedSet.has(item.id)) continue;
    map.set(item.id, item);
  }
  for (const item of incoming) {
    if (!item || !item.id || deletedSet.has(item.id)) continue;
    const prev = map.get(item.id);
    if (!prev) {
      map.set(item.id, item);
      continue;
    }
    const prevTs = Date.parse(prev.updatedAt || '') || 0;
    const nextTs = Date.parse(item.updatedAt || '') || 0;
    if (nextTs >= prevTs) {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values());
}

export function mergeProPackagesDelta(
  existing: ProPackage[],
  incoming: ProPackage[] = [],
  deletedIds: string[] = []
): ProPackage[] {
  return mergeByIdDelta(existing, incoming, deletedIds).sort(
    (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.priceIdr - b.priceIdr
  );
}

export function mergeProPaymentMethodsDelta(
  existing: ProPaymentMethod[],
  incoming: ProPaymentMethod[] = [],
  deletedIds: string[] = []
): ProPaymentMethod[] {
  return mergeByIdDelta(existing, incoming, deletedIds);
}

export function mergeProRequestsDelta(
  existing: ProUpgradeRequest[],
  incoming: ProUpgradeRequest[] = []
): ProUpgradeRequest[] {
  return mergeByIdDelta(existing, incoming).sort(
    (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
  );
}

export function mergeSupportMessagesDelta(
  existing: SupportChatMessage[],
  incoming: SupportChatMessage[] = []
): SupportChatMessage[] {
  return mergeByIdDelta(existing, incoming).sort(
    (a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0)
  );
}

export function mergeHybridDeltaIntoDb(
  currentDb: DatabaseState,
  delta: HybridDeltaPayload | null | undefined
): DatabaseState {
  if (!delta) return currentDb;
  if (delta.schoolId && delta.schoolId !== currentDb.schoolId) {
    return currentDb;
  }

  const isResetTriggered =
    typeof delta.schoolResetAt === 'number' && Number.isFinite(delta.schoolResetAt) && delta.schoolResetAt > 0;

  // 1. Candidates
  const deletedCandSet = new Set(delta.deletedCandidateIds || []);
  const candidateMap = new Map<string, Candidate>();
  for (const c of currentDb.candidates) {
    if (deletedCandSet.has(c.id)) continue;
    candidateMap.set(c.id, isResetTriggered ? { ...c, votes: 0 } : c);
  }
  for (const c of delta.candidates || []) {
    if (!deletedCandSet.has(c.id)) {
      candidateMap.set(c.id, c);
    }
  }
  const nextCandidates = Array.from(candidateMap.values()).sort(
    (a, b) => a.nomorUrut - b.nomorUrut
  );

  // 2. Voters
  const deletedVoterSet = new Set(delta.deletedVoterIds || []);
  const voterMap = new Map<string, Voter>();
  for (const v of currentDb.voters) {
    if (deletedVoterSet.has(v.id)) continue;
    voterMap.set(
      v.id,
      isResetTriggered
        ? { ...v, hasVoted: false, votedAt: undefined, votedCandidateId: undefined }
        : v
    );
  }
  for (const v of delta.voters || []) {
    if (!deletedVoterSet.has(v.id)) {
      voterMap.set(v.id, v);
    }
  }
  const nextVoters = Array.from(voterMap.values());

  // 3. Admins (never expose MASTER_ADMIN into school admin lists)
  const deletedAdminSet = new Set(delta.deletedAdminIds || []);
  const adminMap = new Map<string, AdminUser>();
  for (const a of currentDb.admins) {
    if (!deletedAdminSet.has(a.id)) {
      adminMap.set(a.id, a);
    }
  }
  for (const a of delta.admins || []) {
    if (!deletedAdminSet.has(a.id)) {
      adminMap.set(a.id, a);
    }
  }
  const nextAdmins = filterPanitiaForSchoolAdmin(Array.from(adminMap.values()));

  // 4. Audit logs (deduplicated & capped at 200)
  const logMap = new Map<string, AuditLogEntry>();
  for (const l of currentDb.auditLogs) {
    logMap.set(l.id, l);
  }
  for (const l of delta.auditLogs || []) {
    logMap.set(l.id, l);
  }
  const nextAuditLogs = Array.from(logMap.values())
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 200);

  // 5. Settings
  const nextSettings: ElectionSettings = delta.settings
    ? {
        ...currentDb.settings,
        ...delta.settings,
        theme: resolveTheme(delta.settings.theme || currentDb.settings.theme),
      }
    : currentDb.settings;

  const syncMs = Date.parse(delta.syncTimestamp || '') || 0;
  const workspaceMs =
    typeof delta.workspaceUpdatedAt === 'number' && Number.isFinite(delta.workspaceUpdatedAt)
      ? delta.workspaceUpdatedAt
      : 0;
  const hasAnyDeltaContent = Boolean(
    delta.settings ||
      isResetTriggered ||
      (delta.candidates && delta.candidates.length > 0) ||
      (delta.deletedCandidateIds && delta.deletedCandidateIds.length > 0) ||
      (delta.voters && delta.voters.length > 0) ||
      (delta.deletedVoterIds && delta.deletedVoterIds.length > 0) ||
      (delta.admins && delta.admins.length > 0) ||
      (delta.deletedAdminIds && delta.deletedAdminIds.length > 0) ||
      (delta.auditLogs && delta.auditLogs.length > 0)
  );

  const nextLastUpdated = hasAnyDeltaContent
    ? Math.max(currentDb.lastUpdated, workspaceMs, syncMs || Date.now())
    : currentDb.lastUpdated;

  return {
    ...currentDb,
    settings: nextSettings,
    candidates: nextCandidates,
    voters: nextVoters,
    admins: nextAdmins,
    auditLogs: nextAuditLogs,
    lastUpdated: nextLastUpdated,
  };
}
