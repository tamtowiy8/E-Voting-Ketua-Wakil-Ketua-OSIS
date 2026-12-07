import crypto from 'crypto';
import { Pool, type PoolClient } from 'pg';
import { SEED_DATABASE } from '../../../src/data/seedData.ts';
import type {
  AdminRole,
  AdminUser,
  AuditLogEntry,
  Candidate,
  ChatSenderRole,
  DatabaseState,
  ElectionSettings,
  GradeLevel,
  MasterPlatformSettings,
  PaymentMethodType,
  ProPackage,
  ProPaymentMethod,
  ProRequestStatus,
  ProUpgradeRequest,
  SchoolAccount,
  SchoolPlanTier,
  SchoolStatus,
  SupportChatMessage,
  ThemeConfig,
  VoteReceipt,
  Voter,
} from '../../../src/types/evoting.ts';
import {
  addAuditLog,
  applyVoterEditInState,
  castVoteInState,
  ensureAdminQrTokens,
  generateId,
  generateSixDigitToken,
  isAdditionalVoter,
  maskWhatsappNumber,
  normalizeWhatsappNumber,
  resetElectionData,
  validateAdminQrLogin,
} from '../../../src/utils/electionLogic.ts';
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
} from '../../../src/utils/schoolRegistry.ts';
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
} from '../../../src/utils/subscriptionLogic.ts';
import { DEFAULT_THEME, resolveTheme } from '../../../src/utils/theme.ts';

let pool: Pool | null = null;
let schemaReadyPromise: Promise<void> | null = null;

export function isCloudSqlConfigured(): boolean {
  return Boolean(
    process.env.DB_HOST?.trim() &&
      process.env.DB_USER?.trim() &&
      process.env.DB_NAME?.trim()
  );
}

function getPool(): Pool {
  if (!isCloudSqlConfigured()) {
    throw new Error('Konfigurasi database Cloud SQL PostgreSQL belum tersedia pada environment server.');
  }
  if (!pool) {
    pool = new Pool({
      host: process.env.DB_HOST!.trim(),
      port: Number(process.env.DB_PORT || 5432),
      user: process.env.DB_USER!.trim(),
      password: process.env.DB_PASSWORD ?? '',
      database: process.env.DB_NAME!.trim(),
      ssl: { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 15000,
      connectionTimeoutMillis: 8000,
    });
  }
  return pool;
}

function sanitizeSchoolForPublic(school: SchoolAccount): SchoolAccount {
  const { adminPasswordHash: _omitted, ...publicRecord } = school;
  return publicRecord;
}

function normalizeGrade(raw: unknown): GradeLevel {
  return raw === 'XII' ? 'XII' : raw === 'XI' ? 'XI' : 'X';
}

function mapSchoolRow(row: Record<string, unknown>, includePasswordHash = false): SchoolAccount {
  const statusRaw = String(row.status || 'pending');
  const status: SchoolStatus =
    statusRaw === 'verified' || statusRaw === 'rejected' || statusRaw === 'suspended'
      ? statusRaw
      : 'pending';
  const rawPlan = String(row.plan_tier || 'REGULER');
  const planTier: SchoolPlanTier =
    rawPlan === 'PRO' || rawPlan === 'PRO_DEMO' ? rawPlan : 'REGULER';
  const base: SchoolAccount = {
    id: String(row.id),
    schoolName: String(row.school_name || ''),
    npsn: String(row.npsn || ''),
    city: String(row.city || ''),
    academicYear: String(row.academic_year || '2026/2027'),
    electionTitle: String(row.election_title || 'Pemilihan Ketua & Wakil Ketua OSIS'),
    logoUrl: String(row.logo_url || DEFAULT_SCHOOL_LOGO),
    contactPerson: String(row.contact_person || ''),
    adminUsername: String(row.admin_username || ''),
    whatsappNumber: row.whatsapp_number ? String(row.whatsapp_number) : undefined,
    status,
    rejectionReason: row.rejection_reason ? String(row.rejection_reason) : undefined,
    verifiedBy: row.verified_by ? String(row.verified_by) : undefined,
    verifiedAt: row.verified_at ? String(row.verified_at) : undefined,
    planTier,
    proDemoClaimed: Boolean(row.pro_demo_claimed),
    proDemoPromptDismissed: Boolean(row.pro_demo_prompt_dismissed),
    proStartedAt: row.pro_started_at ? String(row.pro_started_at) : undefined,
    proExpiresAt: row.pro_expires_at ? String(row.pro_expires_at) : undefined,
    activePackageId: row.active_package_id ? String(row.active_package_id) : undefined,
    activePackageName: row.active_package_name ? String(row.active_package_name) : undefined,
    lastProReceiptCode: row.last_pro_receipt_code ? String(row.last_pro_receipt_code) : undefined,
    proUpdatedAt:
      row.pro_updated_at instanceof Date
        ? row.pro_updated_at.toISOString()
        : row.pro_updated_at
          ? String(row.pro_updated_at)
          : undefined,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at || new Date().toISOString()),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at || new Date().toISOString()),
  };
  if (includePasswordHash && row.admin_password_hash) {
    base.adminPasswordHash = String(row.admin_password_hash);
  }
  return base;
}

function mapMasterSettingsRow(row: Record<string, unknown> | undefined): MasterPlatformSettings {
  if (!row) return DEFAULT_MASTER_SETTINGS;
  const rawTheme =
    row.theme_json && typeof row.theme_json === 'object'
      ? (row.theme_json as ThemeConfig)
      : undefined;
  return {
    platformTitle: String(row.platform_title || DEFAULT_MASTER_SETTINGS.platformTitle),
    platformLogoUrl: typeof row.platform_logo_url === 'string' ? row.platform_logo_url : '',
    masterSignatureUrl:
      typeof row.master_signature_url === 'string' ? row.master_signature_url : '',
    allowSelfRegistration:
      typeof row.allow_self_registration === 'boolean'
        ? row.allow_self_registration
        : DEFAULT_MASTER_SETTINGS.allowSelfRegistration,
    defaultAcademicYear: String(
      row.default_academic_year || DEFAULT_MASTER_SETTINGS.defaultAcademicYear
    ),
    theme: resolveTheme(rawTheme),
    updatedBy: String(row.updated_by || DEFAULT_MASTER_SETTINGS.updatedBy),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at || DEFAULT_MASTER_SETTINGS.updatedAt),
  };
}

function mapProPackageRow(row: Record<string, unknown>): ProPackage {
  return {
    id: String(row.id),
    name: String(row.name || 'Paket Pro'),
    priceIdr: Math.max(0, Number(row.price_idr || 0)),
    durationDays: Math.max(1, Number(row.duration_days || 30)),
    description: String(row.description || ''),
    badgeText: row.badge_text ? String(row.badge_text) : undefined,
    isActive: typeof row.is_active === 'boolean' ? row.is_active : true,
    sortOrder: Number(row.sort_order || 0),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at || new Date().toISOString()),
  };
}

function mapProPaymentMethodRow(row: Record<string, unknown>): ProPaymentMethod {
  const rawType = String(row.type || 'BANK');
  const type: PaymentMethodType =
    rawType === 'QRIS' || rawType === 'EWALLET' ? rawType : 'BANK';
  return {
    id: String(row.id),
    type,
    providerName: String(row.provider_name || ''),
    accountNumber: String(row.account_number || ''),
    accountHolder: String(row.account_holder || ''),
    qrisImageUrl: row.qris_image_url ? String(row.qris_image_url) : undefined,
    instructions: row.instructions ? String(row.instructions) : undefined,
    isActive: typeof row.is_active === 'boolean' ? row.is_active : true,
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at || new Date().toISOString()),
  };
}

function mapProRequestRow(row: Record<string, unknown>): ProUpgradeRequest {
  const rawStatus = String(row.status || 'pending');
  const status: ProRequestStatus =
    rawStatus === 'approved' || rawStatus === 'rejected' ? rawStatus : 'pending';
  return {
    id: String(row.id),
    schoolId: String(row.school_id),
    schoolName: String(row.school_name || ''),
    npsn: String(row.npsn || ''),
    requesterUsername: String(row.requester_username || ''),
    requesterName: String(row.requester_name || ''),
    packageId: String(row.package_id || ''),
    packageName: String(row.package_name || ''),
    amountIdr: Math.max(0, Number(row.amount_idr || 0)),
    durationDays: Math.max(1, Number(row.duration_days || 30)),
    paymentMethodId: String(row.payment_method_id || ''),
    paymentMethodLabel: String(row.payment_method_label || ''),
    senderName: String(row.sender_name || ''),
    paymentProofUrl: String(row.payment_proof_url || ''),
    notes: row.notes ? String(row.notes) : undefined,
    status,
    rejectionReason: row.rejection_reason ? String(row.rejection_reason) : undefined,
    receiptCode: row.receipt_code ? String(row.receipt_code) : undefined,
    verifiedBy: row.verified_by ? String(row.verified_by) : undefined,
    verifiedAt: row.verified_at ? String(row.verified_at) : undefined,
    proExpiresAt: row.pro_expires_at ? String(row.pro_expires_at) : undefined,
    notifiedSchool: Boolean(row.notified_school),
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at || new Date().toISOString()),
  };
}

function mapSupportMessageRow(row: Record<string, unknown>): SupportChatMessage {
  const senderRole: ChatSenderRole =
    String(row.sender_role) === 'MASTER_ADMIN' ? 'MASTER_ADMIN' : 'SCHOOL_ADMIN';
  return {
    id: String(row.id),
    schoolId: String(row.school_id),
    schoolName: String(row.school_name || ''),
    senderRole,
    senderName: String(row.sender_name || ''),
    message: String(row.message || ''),
    readBySchool: Boolean(row.read_by_school),
    readByMaster: Boolean(row.read_by_master),
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at || new Date().toISOString()),
  };
}

function mapAdminRow(row: Record<string, unknown>): AdminUser {
  return {
    id: String(row.id),
    username: String(row.username),
    password: String(row.password_hash || ''),
    fullName: String(row.full_name || 'Panitia OSIS'),
    role: row.role === 'SUPERADMIN' ? 'SUPERADMIN' : 'ADMIN',
    schoolId: String(row.school_id),
    whatsappNumber: row.whatsapp_number ? String(row.whatsapp_number) : '',
    qrToken: row.qr_token ? String(row.qr_token) : undefined,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at || new Date().toISOString()),
  };
}

function mapCandidateRow(row: Record<string, unknown>): Candidate {
  const rawMissions = Array.isArray(row.missions) ? row.missions : [];
  const rawPrograms = Array.isArray(row.programs) ? row.programs : undefined;
  return {
    id: String(row.id),
    nomorUrut: Number(row.nomor_urut || 1),
    ketuaName: String(row.ketua_name || ''),
    ketuaClass: String(row.ketua_class || ''),
    wakilName: String(row.wakil_name || ''),
    wakilClass: String(row.wakil_class || ''),
    photoUrl: String(row.photo_url || ''),
    vision: String(row.vision || ''),
    missions: rawMissions.map(String),
    programs: rawPrograms as Candidate['programs'],
    votes: Math.max(0, Number(row.votes || 0)),
    accentColor: String(row.accent_color || '#1E3A5F'),
  };
}

function mapVoterRow(row: Record<string, unknown>): Voter {
  return {
    id: String(row.id),
    nis: String(row.nis || ''),
    name: String(row.name || ''),
    kelas: String(row.kelas || ''),
    grade: normalizeGrade(row.grade),
    token: String(row.token || '000000'),
    hasVoted: Boolean(row.has_voted),
    votedAt: row.voted_at ? String(row.voted_at) : undefined,
    votedCandidateId: row.voted_candidate_id ? String(row.voted_candidate_id) : undefined,
  };
}

function mapAuditRow(row: Record<string, unknown>): AuditLogEntry {
  const roleRaw = String(row.actor_role || 'SYSTEM');
  const actorRole: AuditLogEntry['actorRole'] =
    roleRaw === 'MASTER_ADMIN' ||
    roleRaw === 'SUPERADMIN' ||
    roleRaw === 'ADMIN'
      ? roleRaw
      : 'SYSTEM';
  return {
    id: String(row.id),
    timestamp: String(row.timestamp || new Date().toISOString()),
    actorName: String(row.actor_name || 'Sistem'),
    actorRole,
    action: String(row.action || 'SYSTEM_EVENT'),
    detail: String(row.detail || ''),
  };
}

function parseSettingsFromSchoolRow(row: Record<string, unknown>): ElectionSettings {
  const rawJson = (row.settings_json && typeof row.settings_json === 'object'
    ? row.settings_json
    : {}) as Partial<ElectionSettings>;
  const rawMode = rawJson.voterLoginMode;
  return {
    schoolName: String(rawJson.schoolName || row.school_name || DEFAULT_SCHOOL_RECORD.schoolName),
    academicYear: String(rawJson.academicYear || row.academic_year || '2026/2027'),
    electionTitle: String(
      rawJson.electionTitle || row.election_title || 'Pemilihan Ketua & Wakil Ketua OSIS'
    ),
    logoUrl: String(rawJson.logoUrl || row.logo_url || DEFAULT_SCHOOL_LOGO),
    isBoothOpen: typeof rawJson.isBoothOpen === 'boolean' ? rawJson.isBoothOpen : true,
    startTime: String(rawJson.startTime || '2026-01-01T07:00'),
    endTime: String(rawJson.endTime || '2027-12-31T17:00'),
    hideLiveResults: Boolean(rawJson.hideLiveResults),
    voterLoginMode:
      rawMode === 'QR_CODE' || rawMode === 'BOTH' || rawMode === 'NISN'
        ? rawMode
        : 'QR_CODE',
    theme: {
      ...DEFAULT_THEME,
      ...(rawJson.theme || {}),
    },
  };
}

async function seedDefaultSchoolIfEmpty(client: PoolClient): Promise<void> {
  await client.query(
    `INSERT INTO master_settings (
      id, platform_title, platform_logo_url, master_signature_url, allow_self_registration, default_academic_year, theme_json, updated_by, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, NOW())
    ON CONFLICT (id) DO NOTHING`,
    [
      'global',
      DEFAULT_MASTER_SETTINGS.platformTitle,
      DEFAULT_MASTER_SETTINGS.platformLogoUrl || '',
      '',
      DEFAULT_MASTER_SETTINGS.allowSelfRegistration,
      DEFAULT_MASTER_SETTINGS.defaultAcademicYear,
      JSON.stringify(DEFAULT_MASTER_SETTINGS.theme || DEFAULT_THEME),
      DEFAULT_MASTER_SETTINGS.updatedBy,
    ]
  );

  const pkgCountRes = await client.query<{ total: string }>('SELECT COUNT(*)::text AS total FROM pro_packages');
  if (Number(pkgCountRes.rows[0]?.total || 0) === 0) {
    for (const pkg of DEFAULT_PRO_PACKAGES) {
      await client.query(
        `INSERT INTO pro_packages (
          id, name, price_idr, duration_days, description, badge_text, is_active, sort_order, deleted, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, NOW())
        ON CONFLICT (id) DO NOTHING`,
        [
          pkg.id,
          pkg.name,
          pkg.priceIdr,
          pkg.durationDays,
          pkg.description,
          pkg.badgeText || null,
          pkg.isActive,
          pkg.sortOrder,
        ]
      );
    }
  }

  const pmCountRes = await client.query<{ total: string }>(
    'SELECT COUNT(*)::text AS total FROM pro_payment_methods'
  );
  if (Number(pmCountRes.rows[0]?.total || 0) === 0) {
    for (const pm of DEFAULT_PAYMENT_METHODS) {
      await client.query(
        `INSERT INTO pro_payment_methods (
          id, type, provider_name, account_number, account_holder, qris_image_url, instructions, is_active, deleted, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, NOW())
        ON CONFLICT (id) DO NOTHING`,
        [
          pm.id,
          pm.type,
          pm.providerName,
          pm.accountNumber,
          pm.accountHolder,
          pm.qrisImageUrl || null,
          pm.instructions || null,
          pm.isActive,
        ]
      );
    }
  }

  const countRes = await client.query<{ total: string }>('SELECT COUNT(*)::text AS total FROM schools');
  if (Number(countRes.rows[0]?.total || 0) > 0) {
    return;
  }

  const defaultDb = createInitialSchoolDatabase(DEFAULT_SCHOOL_RECORD);
  await client.query(
    `INSERT INTO schools (
      id, school_name, npsn, city, academic_year, election_title, logo_url,
      contact_person, admin_username, admin_password_hash, whatsapp_number,
      status, verified_by, verified_at, plan_tier, pro_demo_claimed, pro_demo_prompt_dismissed,
      settings_json, created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7,
      $8, $9, $10, $11,
      $12, $13, $14, 'PRO', TRUE, TRUE,
      $15::jsonb, NOW(), NOW()
    ) ON CONFLICT (id) DO NOTHING`,
    [
      DEFAULT_SCHOOL_RECORD.id,
      DEFAULT_SCHOOL_RECORD.schoolName,
      DEFAULT_SCHOOL_RECORD.npsn,
      DEFAULT_SCHOOL_RECORD.city,
      DEFAULT_SCHOOL_RECORD.academicYear,
      DEFAULT_SCHOOL_RECORD.electionTitle,
      DEFAULT_SCHOOL_RECORD.logoUrl,
      DEFAULT_SCHOOL_RECORD.contactPerson,
      DEFAULT_SCHOOL_RECORD.adminUsername,
      DEFAULT_SCHOOL_RECORD.adminPasswordHash || '',
      DEFAULT_SCHOOL_RECORD.whatsappNumber || '',
      DEFAULT_SCHOOL_RECORD.status,
      DEFAULT_SCHOOL_RECORD.verifiedBy || null,
      DEFAULT_SCHOOL_RECORD.verifiedAt || null,
      JSON.stringify(defaultDb.settings),
    ]
  );

  const { admins: adminsWithQr } = ensureAdminQrTokens(
    filterPanitiaForSchoolAdmin(defaultDb.admins)
  );
  for (const a of adminsWithQr) {
    await client.query(
      `INSERT INTO admins (
        id, school_id, username, password_hash, full_name, role, whatsapp_number, qr_token, deleted, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, NOW(), NOW())
      ON CONFLICT (id) DO NOTHING`,
      [
        a.id,
        CANONICAL_DEFAULT_SCHOOL_ID,
        a.username.toLowerCase(),
        a.password.startsWith('sha256$') ? a.password : createPasswordHash(a.password),
        a.fullName,
        a.role === 'SUPERADMIN' ? 'SUPERADMIN' : 'ADMIN',
        a.whatsappNumber || '',
        a.qrToken || null,
      ]
    );
  }

  for (const c of defaultDb.candidates) {
    await client.query(
      `INSERT INTO candidates (
        id, school_id, nomor_urut, ketua_name, ketua_class, wakil_name, wakil_class,
        photo_url, vision, missions, programs, votes, accent_color, deleted, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13, FALSE, NOW())
      ON CONFLICT (id) DO NOTHING`,
      [
        c.id,
        CANONICAL_DEFAULT_SCHOOL_ID,
        c.nomorUrut,
        c.ketuaName,
        c.ketuaClass,
        c.wakilName,
        c.wakilClass,
        c.photoUrl,
        c.vision,
        JSON.stringify(c.missions || []),
        JSON.stringify(c.programs || []),
        c.votes || 0,
        c.accentColor || '#1E3A5F',
      ]
    );
  }

  for (const v of defaultDb.voters) {
    await client.query(
      `INSERT INTO voters (
        id, school_id, nis, name, kelas, grade, token, has_voted, voted_at, voted_candidate_id, deleted, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, FALSE, NOW())
      ON CONFLICT (id) DO NOTHING`,
      [
        v.id,
        CANONICAL_DEFAULT_SCHOOL_ID,
        v.nis,
        v.name,
        v.kelas,
        normalizeGrade(v.grade),
        v.token || '000000',
        Boolean(v.hasVoted),
        v.votedAt || null,
        v.votedCandidateId || null,
      ]
    );
  }

  for (const log of SEED_DATABASE.auditLogs.slice(0, 50)) {
    await client.query(
      `INSERT INTO audit_logs (
        id, school_id, timestamp, actor_name, actor_role, action, detail, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
      ON CONFLICT (id) DO NOTHING`,
      [
        log.id,
        CANONICAL_DEFAULT_SCHOOL_ID,
        log.timestamp,
        log.actorName,
        log.actorRole,
        log.action,
        log.detail,
      ]
    );
  }
}

export async function ensureCloudSqlSchema(): Promise<void> {
  if (schemaReadyPromise) {
    return schemaReadyPromise;
  }

  schemaReadyPromise = (async () => {
    const dbPool = getPool();
    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');

      await client.query(`
        CREATE TABLE IF NOT EXISTS master_settings (
          id TEXT PRIMARY KEY DEFAULT 'global',
          platform_title TEXT NOT NULL,
          platform_logo_url TEXT NOT NULL DEFAULT '',
          master_signature_url TEXT NOT NULL DEFAULT '',
          allow_self_registration BOOLEAN NOT NULL DEFAULT TRUE,
          default_academic_year TEXT NOT NULL DEFAULT '2026/2027',
          theme_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          updated_by TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        ALTER TABLE master_settings ADD COLUMN IF NOT EXISTS master_signature_url TEXT NOT NULL DEFAULT '';
        ALTER TABLE master_settings ADD COLUMN IF NOT EXISTS theme_json JSONB NOT NULL DEFAULT '{}'::jsonb;

        CREATE TABLE IF NOT EXISTS schools (
          id TEXT PRIMARY KEY,
          school_name TEXT NOT NULL,
          npsn TEXT NOT NULL,
          city TEXT NOT NULL,
          academic_year TEXT NOT NULL,
          election_title TEXT NOT NULL,
          logo_url TEXT NOT NULL,
          contact_person TEXT NOT NULL,
          admin_username TEXT NOT NULL,
          admin_password_hash TEXT,
          whatsapp_number TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          rejection_reason TEXT,
          verified_by TEXT,
          verified_at TEXT,
          plan_tier TEXT NOT NULL DEFAULT 'REGULER',
          pro_demo_claimed BOOLEAN NOT NULL DEFAULT FALSE,
          pro_demo_prompt_dismissed BOOLEAN NOT NULL DEFAULT FALSE,
          pro_started_at TEXT,
          pro_expires_at TEXT,
          active_package_id TEXT,
          active_package_name TEXT,
          last_pro_receipt_code TEXT,
          pro_updated_at TIMESTAMPTZ,
          settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          last_reset_at TIMESTAMPTZ,
          deleted BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        ALTER TABLE schools ADD COLUMN IF NOT EXISTS plan_tier TEXT NOT NULL DEFAULT 'REGULER';
        ALTER TABLE schools ADD COLUMN IF NOT EXISTS pro_demo_claimed BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE schools ADD COLUMN IF NOT EXISTS pro_demo_prompt_dismissed BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE schools ADD COLUMN IF NOT EXISTS pro_started_at TEXT;
        ALTER TABLE schools ADD COLUMN IF NOT EXISTS pro_expires_at TEXT;
        ALTER TABLE schools ADD COLUMN IF NOT EXISTS active_package_id TEXT;
        ALTER TABLE schools ADD COLUMN IF NOT EXISTS active_package_name TEXT;
        ALTER TABLE schools ADD COLUMN IF NOT EXISTS last_pro_receipt_code TEXT;
        ALTER TABLE schools ADD COLUMN IF NOT EXISTS pro_updated_at TIMESTAMPTZ;

        UPDATE schools
        SET plan_tier = 'PRO', pro_demo_claimed = TRUE, pro_demo_prompt_dismissed = TRUE
        WHERE id = 'osis_main' AND (plan_tier IS NULL OR (plan_tier = 'REGULER' AND pro_demo_claimed = FALSE));

        CREATE TABLE IF NOT EXISTS admins (
          id TEXT PRIMARY KEY,
          school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
          username TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          full_name TEXT NOT NULL,
          role TEXT NOT NULL,
          whatsapp_number TEXT,
          qr_token TEXT,
          deleted BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS candidates (
          id TEXT PRIMARY KEY,
          school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
          nomor_urut INTEGER NOT NULL,
          ketua_name TEXT NOT NULL,
          ketua_class TEXT NOT NULL,
          wakil_name TEXT NOT NULL,
          wakil_class TEXT NOT NULL,
          photo_url TEXT NOT NULL,
          vision TEXT NOT NULL,
          missions JSONB NOT NULL DEFAULT '[]'::jsonb,
          programs JSONB NOT NULL DEFAULT '[]'::jsonb,
          votes INTEGER NOT NULL DEFAULT 0,
          accent_color TEXT NOT NULL DEFAULT '#1E3A5F',
          deleted BOOLEAN NOT NULL DEFAULT FALSE,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS voters (
          id TEXT PRIMARY KEY,
          school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
          nis TEXT NOT NULL,
          name TEXT NOT NULL,
          kelas TEXT NOT NULL,
          grade TEXT NOT NULL,
          token TEXT NOT NULL DEFAULT '000000',
          has_voted BOOLEAN NOT NULL DEFAULT FALSE,
          voted_at TEXT,
          voted_candidate_id TEXT,
          deleted BOOLEAN NOT NULL DEFAULT FALSE,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
          id TEXT PRIMARY KEY,
          school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
          timestamp TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          actor_role TEXT NOT NULL,
          action TEXT NOT NULL,
          detail TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS password_resets (
          reset_key TEXT PRIMARY KEY,
          otp TEXT NOT NULL,
          admin_id TEXT NOT NULL,
          school_id TEXT NOT NULL,
          expires_at BIGINT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS pro_packages (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          price_idr INTEGER NOT NULL,
          duration_days INTEGER NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          badge_text TEXT,
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          deleted BOOLEAN NOT NULL DEFAULT FALSE,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS pro_payment_methods (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          provider_name TEXT NOT NULL,
          account_number TEXT NOT NULL,
          account_holder TEXT NOT NULL,
          qris_image_url TEXT,
          instructions TEXT,
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          deleted BOOLEAN NOT NULL DEFAULT FALSE,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS pro_requests (
          id TEXT PRIMARY KEY,
          school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
          school_name TEXT NOT NULL,
          npsn TEXT NOT NULL,
          requester_username TEXT NOT NULL,
          requester_name TEXT NOT NULL,
          package_id TEXT NOT NULL,
          package_name TEXT NOT NULL,
          amount_idr INTEGER NOT NULL,
          duration_days INTEGER NOT NULL,
          payment_method_id TEXT NOT NULL,
          payment_method_label TEXT NOT NULL,
          sender_name TEXT NOT NULL,
          payment_proof_url TEXT NOT NULL,
          notes TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          rejection_reason TEXT,
          receipt_code TEXT,
          verified_by TEXT,
          verified_at TEXT,
          pro_expires_at TEXT,
          notified_school BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS support_messages (
          id TEXT PRIMARY KEY,
          school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
          school_name TEXT NOT NULL,
          sender_role TEXT NOT NULL,
          sender_name TEXT NOT NULL,
          message TEXT NOT NULL,
          read_by_school BOOLEAN NOT NULL DEFAULT FALSE,
          read_by_master BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS idx_schools_updated_at ON schools(updated_at);
        CREATE INDEX IF NOT EXISTS idx_admins_school_updated ON admins(school_id, updated_at);
        CREATE INDEX IF NOT EXISTS idx_candidates_school_updated ON candidates(school_id, updated_at);
        CREATE INDEX IF NOT EXISTS idx_voters_school_updated ON voters(school_id, updated_at);
        CREATE INDEX IF NOT EXISTS idx_voters_school_nis ON voters(school_id, nis);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_school_updated ON audit_logs(school_id, updated_at);
        CREATE INDEX IF NOT EXISTS idx_pro_requests_updated ON pro_requests(updated_at);
        CREATE INDEX IF NOT EXISTS idx_support_messages_school_updated ON support_messages(school_id, updated_at);
      `);

      await seedDefaultSchoolIfEmpty(client);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      schemaReadyPromise = null;
      throw err;
    } finally {
      client.release();
    }
  })();

  return schemaReadyPromise;
}

function parseSinceDate(sinceRaw?: string | null): Date | null {
  if (!sinceRaw) return null;
  const trimmed = sinceRaw.trim();
  if (!trimmed) return null;
  if (/^\d{10,16}$/.test(trimmed)) {
    const ms = Number(trimmed);
    return Number.isFinite(ms) && ms > 0 ? new Date(ms) : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? new Date(parsed) : null;
}

async function getServerNowIso(clientOrPool: Pool | PoolClient = getPool()): Promise<string> {
  const res = await clientOrPool.query<{ now_iso: Date }>('SELECT NOW() AS now_iso');
  const d = res.rows[0]?.now_iso;
  return d instanceof Date ? d.toISOString() : new Date().toISOString();
}

export async function loadFullWorkspaceFromCloudSql(
  schoolId: string,
  clientOrPool: Pool | PoolClient = getPool()
): Promise<DatabaseState | null> {
  const cleanSchoolId = isValidSchoolId(schoolId) ? schoolId : CANONICAL_DEFAULT_SCHOOL_ID;
  const schoolRes = await clientOrPool.query(
    'SELECT * FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1',
    [cleanSchoolId]
  );
  if (schoolRes.rowCount === 0) {
    return null;
  }
  const schoolRow = schoolRes.rows[0] as Record<string, unknown>;
  const settings = parseSettingsFromSchoolRow(schoolRow);

  const [candsRes, votersRes, adminsRes, logsRes] = await Promise.all([
    clientOrPool.query(
      'SELECT * FROM candidates WHERE school_id = $1 AND deleted = FALSE ORDER BY nomor_urut ASC, id ASC',
      [cleanSchoolId]
    ),
    clientOrPool.query(
      'SELECT * FROM voters WHERE school_id = $1 AND deleted = FALSE ORDER BY id ASC',
      [cleanSchoolId]
    ),
    clientOrPool.query(
      'SELECT * FROM admins WHERE school_id = $1 AND deleted = FALSE ORDER BY created_at ASC, id ASC',
      [cleanSchoolId]
    ),
    clientOrPool.query(
      'SELECT * FROM audit_logs WHERE school_id = $1 ORDER BY timestamp DESC, updated_at DESC LIMIT 200',
      [cleanSchoolId]
    ),
  ]);

  const schoolUpdatedMs =
    schoolRow.updated_at instanceof Date ? schoolRow.updated_at.getTime() : Date.now();

  return {
    schoolId: cleanSchoolId,
    settings,
    candidates: candsRes.rows.map((r) => mapCandidateRow(r as Record<string, unknown>)),
    voters: votersRes.rows.map((r) => mapVoterRow(r as Record<string, unknown>)),
    admins: ensureAdminQrTokens(
      filterPanitiaForSchoolAdmin(
        adminsRes.rows.map((r) => mapAdminRow(r as Record<string, unknown>))
      )
    ).admins,
    auditLogs: logsRes.rows.map((r) => mapAuditRow(r as Record<string, unknown>)),
    lastUpdated: schoolUpdatedMs,
  };
}

export async function getHybridSyncPayload(params: {
  schoolId?: string;
  since?: string | null;
}) {
  await ensureCloudSqlSchema();
  const dbPool = getPool();
  const schoolId =
    params.schoolId && isValidSchoolId(params.schoolId)
      ? params.schoolId
      : CANONICAL_DEFAULT_SCHOOL_ID;
  const sinceDate = parseSinceDate(params.since);
  const syncTimestamp = await getServerNowIso(dbPool);

  if (!sinceDate) {
    const [
      masterRes,
      schoolsRes,
      workspace,
      pkgRes,
      pmRes,
      reqRes,
      msgRes,
    ] = await Promise.all([
      dbPool.query('SELECT * FROM master_settings WHERE id = $1 LIMIT 1', ['global']),
      dbPool.query(
        'SELECT * FROM schools WHERE deleted = FALSE ORDER BY created_at DESC, id ASC'
      ),
      loadFullWorkspaceFromCloudSql(schoolId, dbPool),
      dbPool.query(
        'SELECT * FROM pro_packages WHERE deleted = FALSE ORDER BY sort_order ASC, price_idr ASC'
      ),
      dbPool.query('SELECT * FROM pro_payment_methods WHERE deleted = FALSE ORDER BY provider_name ASC'),
      dbPool.query('SELECT * FROM pro_requests ORDER BY created_at DESC LIMIT 300'),
      dbPool.query('SELECT * FROM support_messages ORDER BY created_at ASC LIMIT 500'),
    ]);

    return {
      ok: true,
      fullSync: true,
      syncTimestamp,
      schoolId,
      masterSettings: mapMasterSettingsRow(
        masterRes.rows[0] as Record<string, unknown> | undefined
      ),
      schools: schoolsRes.rows.map((r: Record<string, unknown>) =>
        sanitizeSchoolForPublic(mapSchoolRow(r))
      ),
      deletedSchoolIds: [] as string[],
      proPackages: pkgRes.rows.map((r: Record<string, unknown>) => mapProPackageRow(r)),
      deletedProPackageIds: [] as string[],
      proPaymentMethods: pmRes.rows.map((r: Record<string, unknown>) => mapProPaymentMethodRow(r)),
      deletedProPaymentMethodIds: [] as string[],
      proRequests: reqRes.rows.map((r: Record<string, unknown>) => mapProRequestRow(r)),
      supportMessages: msgRes.rows.map((r: Record<string, unknown>) => mapSupportMessageRow(r)),
      db: workspace,
    };
  }

  // Incremental delta sync using ?since=<timestamp>
  const [
    masterDeltaRes,
    schoolsDeltaRes,
    schoolRowRes,
    candsDeltaRes,
    votersDeltaRes,
    adminsDeltaRes,
    logsDeltaRes,
    pkgDeltaRes,
    pmDeltaRes,
    reqDeltaRes,
    msgDeltaRes,
  ] = await Promise.all([
    dbPool.query(
      'SELECT * FROM master_settings WHERE id = $1 AND updated_at > $2 LIMIT 1',
      ['global', sinceDate]
    ),
    dbPool.query(
      'SELECT * FROM schools WHERE updated_at > $1 ORDER BY updated_at ASC',
      [sinceDate]
    ),
    dbPool.query(
      'SELECT * FROM schools WHERE id = $1 AND deleted = FALSE AND updated_at > $2 LIMIT 1',
      [schoolId, sinceDate]
    ),
    dbPool.query(
      'SELECT * FROM candidates WHERE school_id = $1 AND updated_at > $2 ORDER BY nomor_urut ASC',
      [schoolId, sinceDate]
    ),
    dbPool.query(
      'SELECT * FROM voters WHERE school_id = $1 AND updated_at > $2 ORDER BY id ASC',
      [schoolId, sinceDate]
    ),
    dbPool.query(
      'SELECT * FROM admins WHERE school_id = $1 AND updated_at > $2 ORDER BY created_at ASC',
      [schoolId, sinceDate]
    ),
    dbPool.query(
      'SELECT * FROM audit_logs WHERE school_id = $1 AND updated_at > $2 ORDER BY timestamp DESC LIMIT 100',
      [schoolId, sinceDate]
    ),
    dbPool.query('SELECT * FROM pro_packages WHERE updated_at > $1 ORDER BY sort_order ASC', [
      sinceDate,
    ]),
    dbPool.query('SELECT * FROM pro_payment_methods WHERE updated_at > $1', [sinceDate]),
    dbPool.query('SELECT * FROM pro_requests WHERE updated_at > $1 ORDER BY updated_at DESC', [
      sinceDate,
    ]),
    dbPool.query('SELECT * FROM support_messages WHERE updated_at > $1 ORDER BY created_at ASC', [
      sinceDate,
    ]),
  ]);

  const changedSchools: SchoolAccount[] = [];
  const deletedSchoolIds: string[] = [];
  for (const raw of schoolsDeltaRes.rows as Record<string, unknown>[]) {
    if (raw.deleted) {
      deletedSchoolIds.push(String(raw.id));
    } else {
      changedSchools.push(sanitizeSchoolForPublic(mapSchoolRow(raw)));
    }
  }

  const changedPackages: ProPackage[] = [];
  const deletedProPackageIds: string[] = [];
  for (const raw of pkgDeltaRes.rows as Record<string, unknown>[]) {
    if (raw.deleted) {
      deletedProPackageIds.push(String(raw.id));
    } else {
      changedPackages.push(mapProPackageRow(raw));
    }
  }

  const changedPaymentMethods: ProPaymentMethod[] = [];
  const deletedProPaymentMethodIds: string[] = [];
  for (const raw of pmDeltaRes.rows as Record<string, unknown>[]) {
    if (raw.deleted) {
      deletedProPaymentMethodIds.push(String(raw.id));
    } else {
      changedPaymentMethods.push(mapProPaymentMethodRow(raw));
    }
  }

  const changedCandidates: Candidate[] = [];
  const deletedCandidateIds: string[] = [];
  for (const raw of candsDeltaRes.rows as Record<string, unknown>[]) {
    if (raw.deleted) {
      deletedCandidateIds.push(String(raw.id));
    } else {
      changedCandidates.push(mapCandidateRow(raw));
    }
  }

  const changedVoters: Voter[] = [];
  const deletedVoterIds: string[] = [];
  for (const raw of votersDeltaRes.rows as Record<string, unknown>[]) {
    if (raw.deleted) {
      deletedVoterIds.push(String(raw.id));
    } else {
      changedVoters.push(mapVoterRow(raw));
    }
  }

  const changedAdmins: AdminUser[] = [];
  const deletedAdminIds: string[] = [];
  for (const raw of adminsDeltaRes.rows as Record<string, unknown>[]) {
    if (raw.deleted) {
      deletedAdminIds.push(String(raw.id));
    } else {
      changedAdmins.push(mapAdminRow(raw));
    }
  }

  const targetSchoolRow = schoolRowRes.rows[0] as Record<string, unknown> | undefined;
  const schoolResetAt =
    targetSchoolRow?.last_reset_at instanceof Date
      ? targetSchoolRow.last_reset_at.getTime()
      : undefined;

  return {
    ok: true,
    fullSync: false,
    syncTimestamp,
    schoolId,
    masterSettings:
      masterDeltaRes.rowCount && masterDeltaRes.rowCount > 0
        ? mapMasterSettingsRow(masterDeltaRes.rows[0] as Record<string, unknown>)
        : undefined,
    schools: changedSchools,
    deletedSchoolIds,
    proPackages: changedPackages,
    deletedProPackageIds,
    proPaymentMethods: changedPaymentMethods,
    deletedProPaymentMethodIds,
    proRequests: reqDeltaRes.rows.map((r: Record<string, unknown>) => mapProRequestRow(r)),
    supportMessages: msgDeltaRes.rows.map((r: Record<string, unknown>) => mapSupportMessageRow(r)),
    delta: {
      schoolId,
      syncTimestamp,
      settings: targetSchoolRow ? parseSettingsFromSchoolRow(targetSchoolRow) : undefined,
      schoolResetAt:
        schoolResetAt && schoolResetAt > sinceDate.getTime() ? schoolResetAt : undefined,
      candidates: changedCandidates,
      deletedCandidateIds,
      voters: changedVoters,
      deletedVoterIds,
      admins: changedAdmins,
      deletedAdminIds,
      auditLogs: logsDeltaRes.rows.map((r) => mapAuditRow(r as Record<string, unknown>)),
      workspaceUpdatedAt:
        targetSchoolRow?.updated_at instanceof Date
          ? targetSchoolRow.updated_at.getTime()
          : undefined,
    },
  };
}

export async function lookupVoterInCloudSql(schoolId: string, nisInput: string) {
  await ensureCloudSqlSchema();
  const cleanSchoolId = isValidSchoolId(schoolId) ? schoolId : CANONICAL_DEFAULT_SCHOOL_ID;
  const cleanNis = nisInput.trim();
  const res = await getPool().query(
    'SELECT * FROM voters WHERE school_id = $1 AND deleted = FALSE AND LOWER(nis) = LOWER($2) LIMIT 1',
    [cleanSchoolId, cleanNis]
  );
  if (res.rowCount === 0) {
    return { ok: true, found: false };
  }
  const voter = mapVoterRow(res.rows[0] as Record<string, unknown>);
  return {
    ok: true,
    found: true,
    voter,
    alreadyVoted: Boolean(voter.hasVoted),
  };
}

async function insertAuditEntries(
  client: PoolClient,
  schoolId: string,
  entries: AuditLogEntry[]
): Promise<void> {
  for (const log of entries.slice(0, 200)) {
    await client.query(
      `INSERT INTO audit_logs (
        id, school_id, timestamp, actor_name, actor_role, action, detail, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
      ON CONFLICT (id) DO NOTHING`,
      [log.id, schoolId, log.timestamp, log.actorName, log.actorRole, log.action, log.detail]
    );
  }
}

export async function registerSchoolInCloudSql(
  school: SchoolAccount,
  initialAdmin?: AdminUser
) {
  await ensureCloudSqlSchema();
  if (!school || !school.id || !isValidSchoolId(school.id) || !school.schoolName) {
    return { status: 400, body: { ok: false, error: 'Data pendaftaran sekolah tidak valid.' } };
  }
  const dbPool = getPool();
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const masterRes = await client.query(
      'SELECT allow_self_registration FROM master_settings WHERE id = $1 LIMIT 1',
      ['global']
    );
    const allowSelfReg =
      masterRes.rowCount === 0 ? true : Boolean(masterRes.rows[0].allow_self_registration);
    if (!allowSelfReg) {
      await client.query('ROLLBACK');
      return {
        status: 403,
        body: {
          ok: false,
          error: 'Pendaftaran sekolah mandiri sedang ditutup sementara oleh Master Admin.',
        },
      };
    }

    const dupId = await client.query(
      'SELECT id FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1',
      [school.id]
    );
    if ((dupId.rowCount || 0) > 0) {
      await client.query('ROLLBACK');
      return { status: 409, body: { ok: false, error: 'ID Sekolah sudah terdaftar.' } };
    }

    const cleanUsername = (school.adminUsername || '').trim().toLowerCase();
    const dupUsername = await client.query(
      `SELECT id FROM schools
       WHERE deleted = FALSE AND status <> 'rejected' AND LOWER(admin_username) = $1
       LIMIT 1`,
      [cleanUsername]
    );
    if ((dupUsername.rowCount || 0) > 0) {
      await client.query('ROLLBACK');
      return {
        status: 409,
        body: {
          ok: false,
          error: `Username "@${cleanUsername}" sudah digunakan. Gunakan username admin sekolah yang lain.`,
        },
      };
    }

    const nowIso = new Date().toISOString();
    const pendingSchool: SchoolAccount = {
      ...school,
      adminUsername: cleanUsername,
      status: 'pending',
      createdAt: school.createdAt || nowIso,
      updatedAt: nowIso,
    };
    const safeInitialAdmin: AdminUser = initialAdmin
      ? {
          ...initialAdmin,
          username: initialAdmin.username.trim().toLowerCase(),
          role: 'SUPERADMIN',
          schoolId: pendingSchool.id,
          password: initialAdmin.password.startsWith('sha256$')
            ? initialAdmin.password
            : createPasswordHash(initialAdmin.password),
        }
      : {
          id: `adm_${pendingSchool.id}_super`,
          username: cleanUsername,
          password: pendingSchool.adminPasswordHash || createPasswordHash('Sekolah123!'),
          fullName: pendingSchool.contactPerson,
          role: 'SUPERADMIN',
          schoolId: pendingSchool.id,
          whatsappNumber: pendingSchool.whatsappNumber,
          createdAt: nowIso,
        };

    const initDb = createInitialSchoolDatabase(pendingSchool, safeInitialAdmin);
    await client.query(
      `INSERT INTO schools (
        id, school_name, npsn, city, academic_year, election_title, logo_url,
        contact_person, admin_username, admin_password_hash, whatsapp_number,
        status, settings_json, deleted, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11,
        'pending', $12::jsonb, FALSE, NOW(), NOW()
      )`,
      [
        pendingSchool.id,
        pendingSchool.schoolName,
        pendingSchool.npsn,
        pendingSchool.city,
        pendingSchool.academicYear,
        pendingSchool.electionTitle,
        pendingSchool.logoUrl,
        pendingSchool.contactPerson,
        cleanUsername,
        safeInitialAdmin.password,
        pendingSchool.whatsappNumber || '',
        JSON.stringify(initDb.settings),
      ]
    );

    const { admins: withQr } = ensureAdminQrTokens([safeInitialAdmin]);
    for (const a of withQr) {
      await client.query(
        `INSERT INTO admins (
          id, school_id, username, password_hash, full_name, role, whatsapp_number, qr_token, deleted, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, NOW(), NOW())
        ON CONFLICT (id) DO UPDATE SET
          username = EXCLUDED.username,
          password_hash = EXCLUDED.password_hash,
          full_name = EXCLUDED.full_name,
          whatsapp_number = EXCLUDED.whatsapp_number,
          qr_token = EXCLUDED.qr_token,
          deleted = FALSE,
          updated_at = NOW()`,
        [
          a.id,
          pendingSchool.id,
          a.username,
          a.password,
          a.fullName,
          'SUPERADMIN',
          a.whatsappNumber || '',
          a.qrToken || null,
        ]
      );
    }

    await insertAuditEntries(client, pendingSchool.id, initDb.auditLogs);
    const syncTimestamp = await getServerNowIso(client);
    await client.query('COMMIT');
    return {
      status: 200,
      body: {
        ok: true,
        syncTimestamp,
        school: sanitizeSchoolForPublic(pendingSchool),
      },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function updateSchoolStatusInCloudSql(params: {
  schoolId?: string;
  status?: SchoolStatus;
  masterEmail?: string;
  rejectionReason?: string;
}) {
  await ensureCloudSqlSchema();
  const { schoolId, status, masterEmail, rejectionReason } = params;
  if (!isMasterAdminEmail(masterEmail)) {
    return {
      status: 403,
      body: { ok: false, error: 'Hanya Master Admin yang dapat memverifikasi akun sekolah.' },
    };
  }
  if (!schoolId || !isValidSchoolId(schoolId)) {
    return { status: 404, body: { ok: false, error: 'Akun sekolah tidak ditemukan.' } };
  }
  if (!status || !['pending', 'verified', 'rejected', 'suspended'].includes(status)) {
    return { status: 400, body: { ok: false, error: 'Status verifikasi tidak valid.' } };
  }

  const dbPool = getPool();
  const existingRes = await dbPool.query(
    'SELECT * FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1',
    [schoolId]
  );
  if ((existingRes.rowCount || 0) === 0) {
    return { status: 404, body: { ok: false, error: 'Akun sekolah tidak ditemukan.' } };
  }
  const existingSchool = mapSchoolRow(existingRes.rows[0] as Record<string, unknown>, true);
  const updated = transitionSchoolStatus(existingSchool, status, masterEmail!, rejectionReason);

  await dbPool.query(
    `UPDATE schools
     SET status = $2,
         rejection_reason = $3,
         verified_by = $4,
         verified_at = $5,
         updated_at = NOW()
     WHERE id = $1`,
    [
      schoolId,
      updated.status,
      updated.rejectionReason || null,
      updated.verifiedBy || null,
      updated.verifiedAt || null,
    ]
  );
  const syncTimestamp = await getServerNowIso(dbPool);
  return {
    status: 200,
    body: {
      ok: true,
      syncTimestamp,
      school: sanitizeSchoolForPublic(updated),
    },
  };
}

export async function deleteSchoolInCloudSql(schoolId?: string, masterEmail?: string) {
  await ensureCloudSqlSchema();
  if (!isMasterAdminEmail(masterEmail)) {
    return {
      status: 403,
      body: { ok: false, error: 'Hanya Master Admin yang dapat menghapus akun sekolah.' },
    };
  }
  if (!schoolId || !isValidSchoolId(schoolId)) {
    return {
      status: 400,
      body: { ok: false, error: 'ID sekolah tidak valid.' },
    };
  }
  const dbPool = getPool();
  await dbPool.query('UPDATE schools SET deleted = TRUE, updated_at = NOW() WHERE id = $1', [
    schoolId,
  ]);
  await dbPool.query('DELETE FROM pro_requests WHERE school_id = $1', [schoolId]);
  await dbPool.query('DELETE FROM support_messages WHERE school_id = $1', [schoolId]);
  const syncTimestamp = await getServerNowIso(dbPool);
  return { status: 200, body: { ok: true, syncTimestamp } };
}

export async function schoolLoginInCloudSql(params: {
  schoolId?: string;
  username?: string;
  password?: string;
}) {
  await ensureCloudSqlSchema();
  const dbPool = getPool();
  const u = (params.username || '').trim().toLowerCase();
  const pw = params.password || '';

  const schoolRows =
    params.schoolId && isValidSchoolId(params.schoolId)
      ? await dbPool.query('SELECT * FROM schools WHERE id = $1 AND deleted = FALSE', [
          params.schoolId,
        ])
      : await dbPool.query('SELECT * FROM schools WHERE deleted = FALSE');

  if ((schoolRows.rowCount || 0) === 0) {
    return { status: 401, body: { ok: false, error: 'Username atau kata sandi tidak cocok.' } };
  }

  const schoolsList = schoolRows.rows.map((r: Record<string, unknown>) =>
    mapSchoolRow(r, true)
  );
  const adminsBySchool = new Map<string, AdminUser[]>();
  const adminsRes = await dbPool.query(
    'SELECT * FROM admins WHERE deleted = FALSE ORDER BY created_at ASC'
  );
  for (const row of adminsRes.rows as Record<string, unknown>[]) {
    const adm = mapAdminRow(row);
    const sid = adm.schoolId || CANONICAL_DEFAULT_SCHOOL_ID;
    const list = adminsBySchool.get(sid) || [];
    list.push(adm);
    adminsBySchool.set(sid, list);
  }

  const resolution = resolveSchoolLoginAcrossWorkspaces(
    u,
    pw,
    schoolsList,
    (sid: string) => adminsBySchool.get(sid) || []
  );

  if (!resolution.ok) {
    return {
      status: resolution.blockedStatus ? 403 : 401,
      body: { ok: false, error: resolution.error },
    };
  }

  const ws = await loadFullWorkspaceFromCloudSql(resolution.school.id, dbPool);
  const syncTimestamp = await getServerNowIso(dbPool);
  return {
    status: 200,
    body: {
      ok: true,
      syncTimestamp,
      admin: resolution.admin,
      school: sanitizeSchoolForPublic(resolution.school),
      db: ws,
    },
  };
}

export async function adminQrLoginInCloudSql(params: {
  qrPayload?: string;
  schoolId?: string;
}) {
  await ensureCloudSqlSchema();
  const qrPayload = params.qrPayload || '';
  if (!qrPayload || typeof qrPayload !== 'string') {
    return { status: 400, body: { ok: false, error: 'Payload QR Code Panitia tidak valid.' } };
  }

  const dbPool = getPool();
  const schoolRows =
    params.schoolId && isValidSchoolId(params.schoolId)
      ? await dbPool.query('SELECT * FROM schools WHERE id = $1 AND deleted = FALSE', [
          params.schoolId,
        ])
      : await dbPool.query('SELECT * FROM schools WHERE deleted = FALSE');

  const schoolsList = schoolRows.rows.map((r: Record<string, unknown>) =>
    mapSchoolRow(r, true)
  );

  if (params.schoolId && isValidSchoolId(params.schoolId)) {
    const targetSchool = schoolsList[0];
    const loginCheck = canSchoolLogin(targetSchool);
    if (!loginCheck.ok) {
      return { status: 403, body: { ok: false, error: loginCheck.reason } };
    }
    const ws = await loadFullWorkspaceFromCloudSql(params.schoolId, dbPool);
    if (!ws) {
      return { status: 404, body: { ok: false, error: 'Sekolah tidak ditemukan.' } };
    }
    const check = validateAdminQrLogin(filterPanitiaForSchoolAdmin(ws.admins), qrPayload);
    if (!check.ok) {
      return { status: 401, body: { ok: false, error: check.error } };
    }
    const syncTimestamp = await getServerNowIso(dbPool);
    return {
      status: 200,
      body: {
        ok: true,
        syncTimestamp,
        schoolId: params.schoolId,
        school: sanitizeSchoolForPublic(targetSchool),
        admin: check.admin,
        db: ws,
      },
    };
  }

  const adminsRes = await dbPool.query('SELECT * FROM admins WHERE deleted = FALSE');
  const adminsBySchool = new Map<string, AdminUser[]>();
  for (const row of adminsRes.rows as Record<string, unknown>[]) {
    const adm = mapAdminRow(row);
    const sid = adm.schoolId || CANONICAL_DEFAULT_SCHOOL_ID;
    const list = adminsBySchool.get(sid) || [];
    list.push(adm);
    adminsBySchool.set(sid, list);
  }

  const resolution = resolveSchoolQrLoginAcrossWorkspaces(
    qrPayload,
    schoolsList,
    (sid: string) => adminsBySchool.get(sid) || []
  );
  if (!resolution.ok) {
    return {
      status: resolution.blockedStatus ? 403 : 401,
      body: { ok: false, error: resolution.error },
    };
  }
  const ws = await loadFullWorkspaceFromCloudSql(resolution.school.id, dbPool);
  const syncTimestamp = await getServerNowIso(dbPool);
  return {
    status: 200,
    body: {
      ok: true,
      syncTimestamp,
      schoolId: resolution.school.id,
      school: sanitizeSchoolForPublic(resolution.school),
      admin: resolution.admin,
      db: ws,
    },
  };
}

export async function updateMasterSettingsInCloudSql(
  settings: MasterPlatformSettings | undefined,
  masterEmail?: string
) {
  await ensureCloudSqlSchema();
  if (!isMasterAdminEmail(masterEmail)) {
    return { status: 403, body: { ok: false, error: 'Akses ditolak: hanya Master Admin.' } };
  }
  if (!settings) {
    return { status: 400, body: { ok: false, error: 'Pengaturan platform tidak valid.' } };
  }
  const dbPool = getPool();
  const rawLogo =
    typeof settings.platformLogoUrl === 'string' ? settings.platformLogoUrl.trim() : '';
  const safeLogoUrl = rawLogo.length <= 250000 ? rawLogo : '';
  const rawSig =
    typeof settings.masterSignatureUrl === 'string' ? settings.masterSignatureUrl.trim() : '';
  const safeSignatureUrl = rawSig.length <= 250000 ? rawSig : '';
  const safeTheme = resolveTheme(settings.theme);

  const res = await dbPool.query(
    `INSERT INTO master_settings (
      id, platform_title, platform_logo_url, master_signature_url, allow_self_registration, default_academic_year, theme_json, updated_by, updated_at
    ) VALUES ('global', $1, $2, $3, $4, $5, $6::jsonb, $7, NOW())
    ON CONFLICT (id) DO UPDATE SET
      platform_title = EXCLUDED.platform_title,
      platform_logo_url = EXCLUDED.platform_logo_url,
      master_signature_url = EXCLUDED.master_signature_url,
      allow_self_registration = EXCLUDED.allow_self_registration,
      default_academic_year = EXCLUDED.default_academic_year,
      theme_json = EXCLUDED.theme_json,
      updated_by = EXCLUDED.updated_by,
      updated_at = NOW()
    RETURNING *`,
    [
      settings.platformTitle || DEFAULT_MASTER_SETTINGS.platformTitle,
      safeLogoUrl,
      safeSignatureUrl,
      Boolean(settings.allowSelfRegistration),
      settings.defaultAcademicYear || DEFAULT_MASTER_SETTINGS.defaultAcademicYear,
      JSON.stringify(safeTheme),
      masterEmail!.trim().toLowerCase(),
    ]
  );

  const mapped = mapMasterSettingsRow(res.rows[0] as Record<string, unknown>);
  return {
    status: 200,
    body: {
      ok: true,
      syncTimestamp: mapped.updatedAt,
      settings: mapped,
    },
  };
}

export async function castVoteInCloudSql(
  schoolId: string,
  voterId: string,
  candidateId: string
) {
  await ensureCloudSqlSchema();
  const cleanSchoolId = isValidSchoolId(schoolId) ? schoolId : CANONICAL_DEFAULT_SCHOOL_ID;
  const dbPool = getPool();
  const client = await dbPool.connect();

  try {
    await client.query('BEGIN');
    const voterRes = await client.query(
      'SELECT * FROM voters WHERE school_id = $1 AND id = $2 AND deleted = FALSE FOR UPDATE',
      [cleanSchoolId, voterId]
    );
    if ((voterRes.rowCount || 0) === 0) {
      await client.query('ROLLBACK');
      return { status: 404, body: { ok: false, error: 'Data pemilih tidak ditemukan.' } };
    }
    const voter = mapVoterRow(voterRes.rows[0] as Record<string, unknown>);
    if (voter.hasVoted) {
      await client.query('ROLLBACK');
      return {
        status: 409,
        body: {
          ok: false,
          error: 'Anda sudah menggunakan hak suara. Setiap pemilih hanya dapat memilih satu kali.',
        },
      };
    }

    const candRes = await client.query(
      'SELECT * FROM candidates WHERE school_id = $1 AND id = $2 AND deleted = FALSE FOR UPDATE',
      [cleanSchoolId, candidateId]
    );
    if ((candRes.rowCount || 0) === 0) {
      await client.query('ROLLBACK');
      return { status: 404, body: { ok: false, error: 'Kandidat pilihan tidak ditemukan.' } };
    }
    const cand = mapCandidateRow(candRes.rows[0] as Record<string, unknown>);
    const nowIso = new Date().toISOString();

    await client.query(
      `UPDATE voters
       SET has_voted = TRUE, voted_at = $3, voted_candidate_id = $4, updated_at = NOW()
       WHERE school_id = $1 AND id = $2`,
      [cleanSchoolId, voterId, nowIso, candidateId]
    );

    await client.query(
      `UPDATE candidates
       SET votes = votes + 1, updated_at = NOW()
       WHERE school_id = $1 AND id = $2`,
      [cleanSchoolId, candidateId]
    );

    await client.query('UPDATE schools SET updated_at = NOW() WHERE id = $1', [cleanSchoolId]);

    const receipt: VoteReceipt = {
      receiptCode: `VOT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      timestamp: nowIso,
      voterName: voter.name,
      voterNis: voter.nis,
      voterClass: voter.kelas,
    };

    const auditEntry: AuditLogEntry = {
      id: generateId('log'),
      timestamp: nowIso,
      actorName: 'Bilik Suara Digital',
      actorRole: 'SYSTEM',
      action: 'VOTE_CAST',
      detail: `Suara sah diterima dari ${voter.name} (${voter.kelas}) untuk Paslon No. ${cand.nomorUrut}.`,
    };
    await insertAuditEntries(client, cleanSchoolId, [auditEntry]);

    const syncTimestamp = await getServerNowIso(client);
    const updatedDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, client);
    await client.query('COMMIT');
    return {
      status: 200,
      body: {
        ok: true,
        syncTimestamp,
        schoolId: cleanSchoolId,
        db: updatedDb,
        receipt,
      },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function replaceVotersInCloudSql(params: {
  schoolId: string;
  voters: Voter[];
  actorName?: string;
  actorRole?: AdminRole | 'SYSTEM';
  action?: string;
  detail?: string;
}) {
  await ensureCloudSqlSchema();
  const cleanSchoolId = isValidSchoolId(params.schoolId)
    ? params.schoolId
    : CANONICAL_DEFAULT_SCHOOL_ID;
  const dbPool = getPool();
  const client = await dbPool.connect();

  try {
    await client.query('BEGIN');
    const schoolRes = await client.query(
      'SELECT * FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1',
      [cleanSchoolId]
    );
    const schoolRecord =
      (schoolRes.rowCount || 0) > 0
        ? mapSchoolRow(schoolRes.rows[0] as Record<string, unknown>)
        : null;
    const entCheck = validateVoterUpdateEntitlement(params.voters, schoolRecord, isAdditionalVoter);
    if (!entCheck.ok) {
      await client.query('ROLLBACK');
      return { status: 403, body: { ok: false, error: entCheck.error } };
    }

    const keepIds = params.voters.map((v) => v.id);
    if (keepIds.length === 0) {
      await client.query(
        'UPDATE voters SET deleted = TRUE, updated_at = NOW() WHERE school_id = $1 AND deleted = FALSE',
        [cleanSchoolId]
      );
    } else {
      await client.query(
        'UPDATE voters SET deleted = TRUE, updated_at = NOW() WHERE school_id = $1 AND deleted = FALSE AND NOT (id = ANY($2::text[]))',
        [cleanSchoolId, keepIds]
      );
    }

    for (const v of params.voters) {
      await client.query(
        `INSERT INTO voters (
          id, school_id, nis, name, kelas, grade, token, has_voted, voted_at, voted_candidate_id, deleted, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, FALSE, NOW())
        ON CONFLICT (id) DO UPDATE SET
          nis = EXCLUDED.nis,
          name = EXCLUDED.name,
          kelas = EXCLUDED.kelas,
          grade = EXCLUDED.grade,
          token = EXCLUDED.token,
          has_voted = EXCLUDED.has_voted,
          voted_at = EXCLUDED.voted_at,
          voted_candidate_id = EXCLUDED.voted_candidate_id,
          deleted = FALSE,
          updated_at = NOW()
        WHERE voters.nis IS DISTINCT FROM EXCLUDED.nis
           OR voters.name IS DISTINCT FROM EXCLUDED.name
           OR voters.kelas IS DISTINCT FROM EXCLUDED.kelas
           OR voters.grade IS DISTINCT FROM EXCLUDED.grade
           OR voters.token IS DISTINCT FROM EXCLUDED.token
           OR voters.has_voted IS DISTINCT FROM EXCLUDED.has_voted
           OR voters.voted_at IS DISTINCT FROM EXCLUDED.voted_at
           OR voters.voted_candidate_id IS DISTINCT FROM EXCLUDED.voted_candidate_id
           OR voters.deleted IS DISTINCT FROM FALSE`,
        [
          v.id,
          cleanSchoolId,
          v.nis,
          v.name,
          v.kelas,
          normalizeGrade(v.grade),
          v.token || '000000',
          Boolean(v.hasVoted),
          v.votedAt || null,
          v.votedCandidateId || null,
        ]
      );
    }

    if (params.actorName && params.action && params.detail) {
      const logList = addAuditLog(
        [],
        params.actorName,
        params.actorRole || 'ADMIN',
        params.action,
        params.detail
      );
      await insertAuditEntries(client, cleanSchoolId, logList);
    }

    await client.query('UPDATE schools SET updated_at = NOW() WHERE id = $1', [cleanSchoolId]);
    const syncTimestamp = await getServerNowIso(client);
    const updatedDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, client);
    await client.query('COMMIT');
    return {
      status: 200,
      body: { ok: true, syncTimestamp, schoolId: cleanSchoolId, db: updatedDb },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function editVoterInCloudSql(params: {
  schoolId: string;
  voterId: string;
  nis: string;
  name: string;
  kelas: string;
  hasVoted: boolean;
  votedCandidateId?: string;
  actorName?: string;
  actorRole?: AdminRole;
}) {
  await ensureCloudSqlSchema();
  const cleanSchoolId = isValidSchoolId(params.schoolId)
    ? params.schoolId
    : CANONICAL_DEFAULT_SCHOOL_ID;
  const dbPool = getPool();
  const client = await dbPool.connect();

  try {
    await client.query('BEGIN');
    const currentDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, client);
    if (!currentDb) {
      await client.query('ROLLBACK');
      return { status: 404, body: { ok: false, error: 'Sekolah tidak ditemukan.' } };
    }

    const { nextState } = applyVoterEditInState(
      currentDb,
      params.voterId,
      {
        nis: params.nis,
        name: params.name,
        kelas: params.kelas,
        hasVoted: Boolean(params.hasVoted),
        votedCandidateId: params.votedCandidateId,
      },
      {
        fullName: params.actorName || 'Panitia OSIS',
        role: params.actorRole === 'SUPERADMIN' ? 'SUPERADMIN' : 'ADMIN',
      }
    );

    const editedVoter = nextState.voters.find((v) => v.id === params.voterId);
    if (editedVoter) {
      await client.query(
        `UPDATE voters
         SET nis = $3, name = $4, kelas = $5, grade = $6, has_voted = $7, voted_at = $8, voted_candidate_id = $9, updated_at = NOW()
         WHERE school_id = $1 AND id = $2`,
        [
          cleanSchoolId,
          editedVoter.id,
          editedVoter.nis,
          editedVoter.name,
          editedVoter.kelas,
          normalizeGrade(editedVoter.grade),
          Boolean(editedVoter.hasVoted),
          editedVoter.votedAt || null,
          editedVoter.votedCandidateId || null,
        ]
      );
    }

    for (const nextCand of nextState.candidates) {
      const prevCand = currentDb.candidates.find((item) => item.id === nextCand.id);
      if (!prevCand || prevCand.votes !== nextCand.votes) {
        await client.query(
          'UPDATE candidates SET votes = $3, updated_at = NOW() WHERE school_id = $1 AND id = $2',
          [cleanSchoolId, nextCand.id, nextCand.votes]
        );
      }
    }

    if (nextState.auditLogs[0]) {
      await insertAuditEntries(client, cleanSchoolId, [nextState.auditLogs[0]]);
    }

    await client.query('UPDATE schools SET updated_at = NOW() WHERE id = $1', [cleanSchoolId]);
    const syncTimestamp = await getServerNowIso(client);
    const updatedDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, client);
    await client.query('COMMIT');
    return {
      status: 200,
      body: { ok: true, syncTimestamp, schoolId: cleanSchoolId, db: updatedDb },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    const msg = err instanceof Error ? err.message : 'Gagal memperbarui pemilih.';
    return { status: 400, body: { ok: false, schoolId: cleanSchoolId, error: msg } };
  } finally {
    client.release();
  }
}

export async function replaceCandidatesInCloudSql(params: {
  schoolId: string;
  candidates: Candidate[];
  actorName?: string;
  actorRole?: AdminRole | 'SYSTEM';
  action?: string;
  detail?: string;
}) {
  await ensureCloudSqlSchema();
  const cleanSchoolId = isValidSchoolId(params.schoolId)
    ? params.schoolId
    : CANONICAL_DEFAULT_SCHOOL_ID;
  const dbPool = getPool();
  const client = await dbPool.connect();

  try {
    await client.query('BEGIN');
    const schoolRes = await client.query(
      'SELECT * FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1',
      [cleanSchoolId]
    );
    const schoolRecord =
      (schoolRes.rowCount || 0) > 0
        ? mapSchoolRow(schoolRes.rows[0] as Record<string, unknown>)
        : null;
    const entCheck = validateCandidateUpdateEntitlement(params.candidates, schoolRecord);
    if (!entCheck.ok) {
      await client.query('ROLLBACK');
      return { status: 403, body: { ok: false, error: entCheck.error } };
    }

    const keepIds = params.candidates.map((c) => c.id);
    if (keepIds.length === 0) {
      await client.query(
        'UPDATE candidates SET deleted = TRUE, updated_at = NOW() WHERE school_id = $1 AND deleted = FALSE',
        [cleanSchoolId]
      );
    } else {
      await client.query(
        'UPDATE candidates SET deleted = TRUE, updated_at = NOW() WHERE school_id = $1 AND deleted = FALSE AND NOT (id = ANY($2::text[]))',
        [cleanSchoolId, keepIds]
      );
    }

    for (const c of params.candidates) {
      await client.query(
        `INSERT INTO candidates (
          id, school_id, nomor_urut, ketua_name, ketua_class, wakil_name, wakil_class,
          photo_url, vision, missions, programs, votes, accent_color, deleted, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13, FALSE, NOW())
        ON CONFLICT (id) DO UPDATE SET
          nomor_urut = EXCLUDED.nomor_urut,
          ketua_name = EXCLUDED.ketua_name,
          ketua_class = EXCLUDED.ketua_class,
          wakil_name = EXCLUDED.wakil_name,
          wakil_class = EXCLUDED.wakil_class,
          photo_url = EXCLUDED.photo_url,
          vision = EXCLUDED.vision,
          missions = EXCLUDED.missions,
          programs = EXCLUDED.programs,
          votes = EXCLUDED.votes,
          accent_color = EXCLUDED.accent_color,
          deleted = FALSE,
          updated_at = NOW()`,
        [
          c.id,
          cleanSchoolId,
          c.nomorUrut,
          c.ketuaName,
          c.ketuaClass,
          c.wakilName,
          c.wakilClass,
          c.photoUrl,
          c.vision,
          JSON.stringify(c.missions || []),
          JSON.stringify(c.programs || []),
          c.votes || 0,
          c.accentColor || '#1E3A5F',
        ]
      );
    }

    if (params.actorName && params.action && params.detail) {
      const logList = addAuditLog(
        [],
        params.actorName,
        params.actorRole || 'SUPERADMIN',
        params.action,
        params.detail
      );
      await insertAuditEntries(client, cleanSchoolId, logList);
    }

    await client.query('UPDATE schools SET updated_at = NOW() WHERE id = $1', [cleanSchoolId]);
    const syncTimestamp = await getServerNowIso(client);
    const updatedDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, client);
    await client.query('COMMIT');
    return {
      status: 200,
      body: { ok: true, syncTimestamp, schoolId: cleanSchoolId, db: updatedDb },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function replaceAdminsInCloudSql(params: {
  schoolId: string;
  admins: AdminUser[];
  actorName?: string;
  actorRole?: AdminRole | 'SYSTEM';
  action?: string;
  detail?: string;
}) {
  await ensureCloudSqlSchema();
  const cleanSchoolId = isValidSchoolId(params.schoolId)
    ? params.schoolId
    : CANONICAL_DEFAULT_SCHOOL_ID;
  const { admins: sanitizedAdmins } = ensureAdminQrTokens(
    filterPanitiaForSchoolAdmin(params.admins).map((a) => ({ ...a, schoolId: cleanSchoolId }))
  );

  const dbPool = getPool();
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const keepIds = sanitizedAdmins.map((a) => a.id);
    if (keepIds.length > 0) {
      await client.query(
        'UPDATE admins SET deleted = TRUE, updated_at = NOW() WHERE school_id = $1 AND deleted = FALSE AND NOT (id = ANY($2::text[]))',
        [cleanSchoolId, keepIds]
      );
    }

    for (const a of sanitizedAdmins) {
      const storedPass = a.password.startsWith('sha256$')
        ? a.password
        : createPasswordHash(a.password);
      await client.query(
        `INSERT INTO admins (
          id, school_id, username, password_hash, full_name, role, whatsapp_number, qr_token, deleted, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, NOW(), NOW())
        ON CONFLICT (id) DO UPDATE SET
          username = EXCLUDED.username,
          password_hash = EXCLUDED.password_hash,
          full_name = EXCLUDED.full_name,
          role = EXCLUDED.role,
          whatsapp_number = EXCLUDED.whatsapp_number,
          qr_token = EXCLUDED.qr_token,
          deleted = FALSE,
          updated_at = NOW()`,
        [
          a.id,
          cleanSchoolId,
          a.username.trim().toLowerCase(),
          storedPass,
          a.fullName,
          a.role === 'SUPERADMIN' ? 'SUPERADMIN' : 'ADMIN',
          a.whatsappNumber || '',
          a.qrToken || null,
        ]
      );
    }

    if (params.actorName && params.action && params.detail) {
      const logList = addAuditLog(
        [],
        params.actorName,
        params.actorRole || 'SUPERADMIN',
        params.action,
        params.detail
      );
      await insertAuditEntries(client, cleanSchoolId, logList);
    }

    await client.query('UPDATE schools SET updated_at = NOW() WHERE id = $1', [cleanSchoolId]);
    const syncTimestamp = await getServerNowIso(client);
    const updatedDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, client);
    await client.query('COMMIT');
    return {
      status: 200,
      body: { ok: true, syncTimestamp, schoolId: cleanSchoolId, db: updatedDb },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function updateSchoolSettingsInCloudSql(params: {
  schoolId: string;
  settings: ElectionSettings;
  actorName?: string;
  actorRole?: AdminRole | 'SYSTEM';
  action?: string;
  detail?: string;
}) {
  await ensureCloudSqlSchema();
  const cleanSchoolId = isValidSchoolId(params.schoolId)
    ? params.schoolId
    : CANONICAL_DEFAULT_SCHOOL_ID;
  const dbPool = getPool();
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const [schoolRes, masterRes] = await Promise.all([
      client.query('SELECT * FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1', [cleanSchoolId]),
      client.query('SELECT * FROM master_settings WHERE id = $1 LIMIT 1', ['global']),
    ]);
    const schoolRecord =
      (schoolRes.rowCount || 0) > 0
        ? mapSchoolRow(schoolRes.rows[0] as Record<string, unknown>)
        : null;
    const masterSettings = mapMasterSettingsRow(
      masterRes.rows[0] as Record<string, unknown> | undefined
    );
    const entitlements = getSchoolEntitlements(schoolRecord);
    const effectiveSettings = enforceRegulerElectionSettings(
      params.settings,
      entitlements,
      masterSettings
    );

    if (entitlements.canEditSchoolIdentity) {
      await client.query(
        `UPDATE schools
         SET school_name = $2,
             academic_year = $3,
             election_title = $4,
             logo_url = $5,
             settings_json = $6::jsonb,
             updated_at = NOW()
         WHERE id = $1`,
        [
          cleanSchoolId,
          effectiveSettings.schoolName,
          effectiveSettings.academicYear,
          effectiveSettings.electionTitle,
          effectiveSettings.logoUrl,
          JSON.stringify(effectiveSettings),
        ]
      );
    } else {
      await client.query(
        `UPDATE schools
         SET academic_year = $2,
             election_title = $3,
             settings_json = $4::jsonb,
             updated_at = NOW()
         WHERE id = $1`,
        [
          cleanSchoolId,
          effectiveSettings.academicYear,
          effectiveSettings.electionTitle,
          JSON.stringify(effectiveSettings),
        ]
      );
    }

    if (params.actorName && params.action && params.detail) {
      const logList = addAuditLog(
        [],
        params.actorName,
        params.actorRole || 'SUPERADMIN',
        params.action,
        params.detail
      );
      await insertAuditEntries(client, cleanSchoolId, logList);
    }

    const syncTimestamp = await getServerNowIso(client);
    const updatedDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, client);
    await client.query('COMMIT');
    return {
      status: 200,
      body: { ok: true, syncTimestamp, schoolId: cleanSchoolId, db: updatedDb },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function toggleSecretModeInCloudSql(params: {
  schoolId: string;
  hideLiveResults?: boolean;
  actorName?: string;
  actorRole?: AdminRole | 'SYSTEM';
}) {
  await ensureCloudSqlSchema();
  const cleanSchoolId = isValidSchoolId(params.schoolId)
    ? params.schoolId
    : CANONICAL_DEFAULT_SCHOOL_ID;
  const dbPool = getPool();
  const currentDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, dbPool);
  if (!currentDb) {
    return { status: 404, body: { ok: false, error: 'Sekolah tidak ditemukan.' } };
  }
  const nextHide =
    typeof params.hideLiveResults === 'boolean'
      ? params.hideLiveResults
      : !currentDb.settings.hideLiveResults;
  return updateSchoolSettingsInCloudSql({
    schoolId: cleanSchoolId,
    settings: { ...currentDb.settings, hideLiveResults: nextHide },
    actorName: params.actorName || 'Operator Live Monitor',
    actorRole: params.actorRole || 'SYSTEM',
    action: 'TOGGLE_SECRET_MODE',
    detail: nextHide
      ? 'Menyembunyikan angka hasil pada Live Monitor.'
      : 'Menampilkan angka hasil pada Live Monitor.',
  });
}

export async function resetElectionInCloudSql(schoolId: string, actor: AdminUser) {
  await ensureCloudSqlSchema();
  const cleanSchoolId = isValidSchoolId(schoolId) ? schoolId : CANONICAL_DEFAULT_SCHOOL_ID;
  const dbPool = getPool();
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const currentDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, client);
    if (!currentDb) {
      await client.query('ROLLBACK');
      return { status: 404, body: { ok: false, error: 'Sekolah tidak ditemukan.' } };
    }
    const resetState = resetElectionData(currentDb, actor);
    await client.query(
      `UPDATE voters
       SET has_voted = FALSE, voted_at = NULL, voted_candidate_id = NULL, updated_at = NOW()
       WHERE school_id = $1 AND deleted = FALSE`,
      [cleanSchoolId]
    );
    await client.query(
      'UPDATE candidates SET votes = 0, updated_at = NOW() WHERE school_id = $1 AND deleted = FALSE',
      [cleanSchoolId]
    );
    await client.query(
      'UPDATE schools SET last_reset_at = NOW(), updated_at = NOW() WHERE id = $1',
      [cleanSchoolId]
    );
    if (resetState.auditLogs[0]) {
      await insertAuditEntries(client, cleanSchoolId, [resetState.auditLogs[0]]);
    }
    const syncTimestamp = await getServerNowIso(client);
    const updatedDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, client);
    await client.query('COMMIT');
    return {
      status: 200,
      body: { ok: true, syncTimestamp, schoolId: cleanSchoolId, db: updatedDb },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function restoreDatabaseInCloudSql(
  schoolId: string,
  incomingDb: Partial<DatabaseState>
) {
  await ensureCloudSqlSchema();
  const cleanSchoolId = isValidSchoolId(schoolId) ? schoolId : CANONICAL_DEFAULT_SCHOOL_ID;
  if (!Array.isArray(incomingDb.voters) || !Array.isArray(incomingDb.candidates)) {
    return { status: 400, body: { ok: false, error: 'Snapshot database tidak valid.' } };
  }
  const dbPool = getPool();
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const [schoolRes, masterRes] = await Promise.all([
      client.query('SELECT * FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1', [cleanSchoolId]),
      client.query('SELECT * FROM master_settings WHERE id = $1 LIMIT 1', ['global']),
    ]);
    const schoolRecord =
      (schoolRes.rowCount || 0) > 0
        ? mapSchoolRow(schoolRes.rows[0] as Record<string, unknown>)
        : null;
    const masterSettings = mapMasterSettingsRow(
      masterRes.rows[0] as Record<string, unknown> | undefined
    );
    const voterCheck = validateVoterUpdateEntitlement(
      incomingDb.voters,
      schoolRecord,
      isAdditionalVoter
    );
    if (!voterCheck.ok) {
      await client.query('ROLLBACK');
      return { status: 403, body: { ok: false, error: voterCheck.error } };
    }
    const candCheck = validateCandidateUpdateEntitlement(incomingDb.candidates, schoolRecord);
    if (!candCheck.ok) {
      await client.query('ROLLBACK');
      return { status: 403, body: { ok: false, error: candCheck.error } };
    }
    if (incomingDb.settings) {
      const entitlements = getSchoolEntitlements(schoolRecord);
      const safeSettings = enforceRegulerElectionSettings(
        incomingDb.settings,
        entitlements,
        masterSettings
      );
      if (entitlements.canEditSchoolIdentity) {
        await client.query(
          `UPDATE schools
           SET school_name = $2,
               academic_year = $3,
               election_title = $4,
               logo_url = $5,
               settings_json = $6::jsonb,
               updated_at = NOW()
           WHERE id = $1`,
          [
            cleanSchoolId,
            safeSettings.schoolName,
            safeSettings.academicYear,
            safeSettings.electionTitle,
            safeSettings.logoUrl,
            JSON.stringify(safeSettings),
          ]
        );
      } else {
        await client.query(
          `UPDATE schools
           SET academic_year = $2,
               election_title = $3,
               settings_json = $4::jsonb,
               updated_at = NOW()
           WHERE id = $1`,
          [
            cleanSchoolId,
            safeSettings.academicYear,
            safeSettings.electionTitle,
            JSON.stringify(safeSettings),
          ]
        );
      }
    }

    const candKeep = incomingDb.candidates.map((c) => c.id);
    await client.query(
      candKeep.length > 0
        ? 'UPDATE candidates SET deleted = TRUE, updated_at = NOW() WHERE school_id = $1 AND NOT (id = ANY($2::text[]))'
        : 'UPDATE candidates SET deleted = TRUE, updated_at = NOW() WHERE school_id = $1',
      candKeep.length > 0 ? [cleanSchoolId, candKeep] : [cleanSchoolId]
    );
    for (const c of incomingDb.candidates) {
      await client.query(
        `INSERT INTO candidates (
          id, school_id, nomor_urut, ketua_name, ketua_class, wakil_name, wakil_class,
          photo_url, vision, missions, programs, votes, accent_color, deleted, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13, FALSE, NOW())
        ON CONFLICT (id) DO UPDATE SET
          nomor_urut = EXCLUDED.nomor_urut,
          ketua_name = EXCLUDED.ketua_name,
          ketua_class = EXCLUDED.ketua_class,
          wakil_name = EXCLUDED.wakil_name,
          wakil_class = EXCLUDED.wakil_class,
          photo_url = EXCLUDED.photo_url,
          vision = EXCLUDED.vision,
          missions = EXCLUDED.missions,
          programs = EXCLUDED.programs,
          votes = EXCLUDED.votes,
          accent_color = EXCLUDED.accent_color,
          deleted = FALSE,
          updated_at = NOW()`,
        [
          c.id,
          cleanSchoolId,
          c.nomorUrut,
          c.ketuaName,
          c.ketuaClass,
          c.wakilName,
          c.wakilClass,
          c.photoUrl,
          c.vision,
          JSON.stringify(c.missions || []),
          JSON.stringify(c.programs || []),
          c.votes || 0,
          c.accentColor || '#1E3A5F',
        ]
      );
    }

    const voterKeep = incomingDb.voters.map((v) => v.id);
    await client.query(
      voterKeep.length > 0
        ? 'UPDATE voters SET deleted = TRUE, updated_at = NOW() WHERE school_id = $1 AND NOT (id = ANY($2::text[]))'
        : 'UPDATE voters SET deleted = TRUE, updated_at = NOW() WHERE school_id = $1',
      voterKeep.length > 0 ? [cleanSchoolId, voterKeep] : [cleanSchoolId]
    );
    for (const v of incomingDb.voters) {
      await client.query(
        `INSERT INTO voters (
          id, school_id, nis, name, kelas, grade, token, has_voted, voted_at, voted_candidate_id, deleted, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, FALSE, NOW())
        ON CONFLICT (id) DO UPDATE SET
          nis = EXCLUDED.nis,
          name = EXCLUDED.name,
          kelas = EXCLUDED.kelas,
          grade = EXCLUDED.grade,
          token = EXCLUDED.token,
          has_voted = EXCLUDED.has_voted,
          voted_at = EXCLUDED.voted_at,
          voted_candidate_id = EXCLUDED.voted_candidate_id,
          deleted = FALSE,
          updated_at = NOW()`,
        [
          v.id,
          cleanSchoolId,
          v.nis,
          v.name,
          v.kelas,
          normalizeGrade(v.grade),
          v.token || '000000',
          Boolean(v.hasVoted),
          v.votedAt || null,
          v.votedCandidateId || null,
        ]
      );
    }

    if (Array.isArray(incomingDb.admins) && incomingDb.admins.length > 0) {
      const sanitizedAdmins = ensureAdminQrTokens(
        filterPanitiaForSchoolAdmin(incomingDb.admins).map((a) => ({
          ...a,
          schoolId: cleanSchoolId,
        }))
      ).admins;
      for (const a of sanitizedAdmins) {
        const storedPass = a.password.startsWith('sha256$')
          ? a.password
          : createPasswordHash(a.password);
        await client.query(
          `INSERT INTO admins (
            id, school_id, username, password_hash, full_name, role, whatsapp_number, qr_token, deleted, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, NOW(), NOW())
          ON CONFLICT (id) DO UPDATE SET
            username = EXCLUDED.username,
            password_hash = EXCLUDED.password_hash,
            full_name = EXCLUDED.full_name,
            role = EXCLUDED.role,
            whatsapp_number = EXCLUDED.whatsapp_number,
            qr_token = EXCLUDED.qr_token,
            deleted = FALSE,
            updated_at = NOW()`,
          [
            a.id,
            cleanSchoolId,
            a.username.trim().toLowerCase(),
            storedPass,
            a.fullName,
            a.role === 'SUPERADMIN' ? 'SUPERADMIN' : 'ADMIN',
            a.whatsappNumber || '',
            a.qrToken || null,
          ]
        );
      }
    }

    if (Array.isArray(incomingDb.auditLogs)) {
      await insertAuditEntries(client, cleanSchoolId, incomingDb.auditLogs.slice(0, 100));
    }

    await client.query('UPDATE schools SET updated_at = NOW() WHERE id = $1', [cleanSchoolId]);
    const syncTimestamp = await getServerNowIso(client);
    const updatedDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, client);
    await client.query('COMMIT');
    return {
      status: 200,
      body: { ok: true, syncTimestamp, schoolId: cleanSchoolId, db: updatedDb },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function logAdminLoginInCloudSql(params: {
  schoolId: string;
  actorName: string;
  actorRole: AdminRole;
  detail?: string;
}) {
  await ensureCloudSqlSchema();
  const cleanSchoolId = isValidSchoolId(params.schoolId)
    ? params.schoolId
    : CANONICAL_DEFAULT_SCHOOL_ID;
  const dbPool = getPool();
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const logs = addAuditLog(
      [],
      params.actorName,
      params.actorRole,
      'ADMIN_LOGIN',
      params.detail || `Login ke Panel Pengelola sebagai ${params.actorRole}.`
    );
    await insertAuditEntries(client, cleanSchoolId, logs);
    await client.query('UPDATE schools SET updated_at = NOW() WHERE id = $1', [cleanSchoolId]);
    const syncTimestamp = await getServerNowIso(client);
    const updatedDb = await loadFullWorkspaceFromCloudSql(cleanSchoolId, client);
    await client.query('COMMIT');
    return {
      status: 200,
      body: { ok: true, syncTimestamp, schoolId: cleanSchoolId, db: updatedDb },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function requestForgotPasswordInCloudSql(params: {
  schoolId?: string;
  username?: string;
  whatsappNumber?: string;
}) {
  await ensureCloudSqlSchema();
  const u = (params.username || '').trim().toLowerCase();
  const waNorm = normalizeWhatsappNumber(params.whatsappNumber || '');
  if (!u || !waNorm) {
    return {
      status: 400,
      body: {
        ok: false,
        error: 'Masukkan username dan nomor WhatsApp pengelola yang terdaftar.',
      },
    };
  }

  const dbPool = getPool();
  const schoolsRes =
    params.schoolId && isValidSchoolId(params.schoolId)
      ? await dbPool.query(
          "SELECT id, school_name FROM schools WHERE id = $1 AND status = 'verified' AND deleted = FALSE",
          [params.schoolId]
        )
      : await dbPool.query(
          "SELECT id, school_name FROM schools WHERE status = 'verified' AND deleted = FALSE"
        );

  const verifiedIds = schoolsRes.rows.map((r) => String(r.id));
  if (verifiedIds.length === 0) {
    return { status: 404, body: { ok: false, error: 'Username pengelola tidak ditemukan.' } };
  }

  const adminsRes = await dbPool.query(
    'SELECT * FROM admins WHERE school_id = ANY($1::text[]) AND deleted = FALSE AND LOWER(username) = $2',
    [verifiedIds, u]
  );
  if ((adminsRes.rowCount || 0) === 0) {
    return { status: 404, body: { ok: false, error: 'Username pengelola tidak ditemukan.' } };
  }

  let matchedAdmin: AdminUser | null = null;
  let matchedStoredWa = '';
  for (const row of adminsRes.rows as Record<string, unknown>[]) {
    const adm = mapAdminRow(row);
    const storedWa = normalizeWhatsappNumber(adm.whatsappNumber || '');
    if (storedWa && storedWa === waNorm) {
      matchedAdmin = adm;
      matchedStoredWa = storedWa;
      break;
    }
  }

  if (!matchedAdmin) {
    return {
      status: 400,
      body: {
        ok: false,
        error:
          'Nomor WhatsApp tidak sesuai dengan nomor yang terdaftar pada Manajemen Akun Panitia.',
      },
    };
  }

  const matchedSchoolId = matchedAdmin.schoolId || CANONICAL_DEFAULT_SCHOOL_ID;
  const schoolName =
    String(
      schoolsRes.rows.find((r) => String(r.id) === matchedSchoolId)?.school_name ||
        'E-Voting OSIS'
    );
  const otp = generateSixDigitToken();
  const resetKey = `${matchedSchoolId}:${matchedAdmin.username.toLowerCase()}`;
  const expiresAt = Date.now() + 10 * 60 * 1000;

  await dbPool.query(
    `INSERT INTO password_resets (reset_key, otp, admin_id, school_id, expires_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (reset_key) DO UPDATE SET
       otp = EXCLUDED.otp,
       admin_id = EXCLUDED.admin_id,
       school_id = EXCLUDED.school_id,
       expires_at = EXCLUDED.expires_at,
       updated_at = NOW()`,
    [resetKey, otp, matchedAdmin.id, matchedSchoolId, expiresAt]
  );

  const msg = `Konfirmasi Reset Kata Sandi ${matchedAdmin.role} (${matchedAdmin.fullName}) pada E-VOTING PENGURUS OSIS ${schoolName}. Kode konfirmasi Anda: ${otp}`;
  const waUrl = `https://wa.me/${matchedStoredWa}?text=${encodeURIComponent(msg)}`;
  const logs = addAuditLog(
    [],
    matchedAdmin.fullName,
    matchedAdmin.role,
    'FORGOT_PASSWORD_REQUEST',
    `Mengirim kode konfirmasi lupa kata sandi ke WhatsApp ${maskWhatsappNumber(
      matchedAdmin.whatsappNumber || matchedStoredWa
    )}.`
  );
  const client = await dbPool.connect();
  try {
    await insertAuditEntries(client, matchedSchoolId, logs);
  } finally {
    client.release();
  }
  await dbPool.query('UPDATE schools SET updated_at = NOW() WHERE id = $1', [matchedSchoolId]);
  const updatedDb = await loadFullWorkspaceFromCloudSql(matchedSchoolId, dbPool);
  const syncTimestamp = await getServerNowIso(dbPool);

  return {
    status: 200,
    body: {
      ok: true,
      syncTimestamp,
      schoolId: matchedSchoolId,
      db: updatedDb,
      maskedWhatsapp: maskWhatsappNumber(matchedAdmin.whatsappNumber || matchedStoredWa),
      waUrl,
      otpPreview: otp,
      adminFullName: matchedAdmin.fullName,
      role: matchedAdmin.role,
    },
  };
}

export async function resetForgotPasswordInCloudSql(params: {
  schoolId?: string;
  username?: string;
  otp?: string;
  newPassword?: string;
}) {
  await ensureCloudSqlSchema();
  const u = (params.username || '').trim().toLowerCase();
  const dbPool = getPool();

  const recRes =
    params.schoolId && isValidSchoolId(params.schoolId)
      ? await dbPool.query('SELECT * FROM password_resets WHERE reset_key = $1 LIMIT 1', [
          `${params.schoolId}:${u}`,
        ])
      : await dbPool.query(
          'SELECT * FROM password_resets WHERE reset_key LIKE $1 AND expires_at >= $2 ORDER BY expires_at DESC LIMIT 1',
          [`%:${u}`, Date.now()]
        );

  const rec = recRes.rows[0] as
    | { reset_key: string; otp: string; admin_id: string; school_id: string; expires_at: string | number }
    | undefined;
  if (!rec || Number(rec.expires_at) < Date.now()) {
    return {
      status: 400,
      body: {
        ok: false,
        error: 'Sesi konfirmasi telah kedaluwarsa. Silakan ajukan konfirmasi WhatsApp ulang.',
      },
    };
  }
  if ((params.otp || '').trim() !== String(rec.otp)) {
    return { status: 400, body: { ok: false, error: 'Kode konfirmasi WhatsApp tidak cocok.' } };
  }
  if (!params.newPassword || params.newPassword.length < 4) {
    return { status: 400, body: { ok: false, error: 'Kata sandi baru minimal 4 karakter.' } };
  }

  const adminRes = await dbPool.query(
    'SELECT * FROM admins WHERE id = $1 AND school_id = $2 AND deleted = FALSE LIMIT 1',
    [rec.admin_id, rec.school_id]
  );
  if ((adminRes.rowCount || 0) === 0) {
    return { status: 404, body: { ok: false, error: 'Akun pengelola tidak ditemukan.' } };
  }
  const targetAdmin = mapAdminRow(adminRes.rows[0] as Record<string, unknown>);
  const hashedPassword = createPasswordHash(params.newPassword);

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'UPDATE admins SET password_hash = $3, updated_at = NOW() WHERE id = $1 AND school_id = $2',
      [targetAdmin.id, rec.school_id, hashedPassword]
    );
    await client.query(
      `UPDATE schools
       SET admin_password_hash = CASE WHEN LOWER(admin_username) = LOWER($2) THEN $3 ELSE admin_password_hash END,
           updated_at = NOW()
       WHERE id = $1`,
      [rec.school_id, targetAdmin.username, hashedPassword]
    );
    await client.query('DELETE FROM password_resets WHERE reset_key = $1', [rec.reset_key]);
    const logs = addAuditLog(
      [],
      targetAdmin.fullName,
      targetAdmin.role,
      'RESET_ADMIN_PASSWORD',
      `Mengatur ulang kata sandi akun @${targetAdmin.username} setelah konfirmasi WhatsApp.`
    );
    await insertAuditEntries(client, rec.school_id, logs);
    const syncTimestamp = await getServerNowIso(client);
    const updatedDb = await loadFullWorkspaceFromCloudSql(rec.school_id, client);
    await client.query('COMMIT');
    return {
      status: 200,
      body: { ok: true, syncTimestamp, schoolId: rec.school_id, db: updatedDb },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function handleHybridActionRequest(params: {
  method: string;
  body: Record<string, unknown>;
  schoolIdFromQuery?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { body, method } = params;
  const action = String(body.action || '').trim().toUpperCase();
  const schoolId =
    (typeof body.schoolId === 'string' && isValidSchoolId(body.schoolId.trim())
      ? body.schoolId.trim()
      : undefined) ||
    (params.schoolIdFromQuery && isValidSchoolId(params.schoolIdFromQuery)
      ? params.schoolIdFromQuery
      : CANONICAL_DEFAULT_SCHOOL_ID);

  if (action === 'REGISTER_SCHOOL') {
    return registerSchoolInCloudSql(
      body.school as SchoolAccount,
      body.initialAdmin as AdminUser | undefined
    );
  }
  if (action === 'UPDATE_SCHOOL_STATUS') {
    return updateSchoolStatusInCloudSql({
      schoolId: typeof body.schoolId === 'string' ? body.schoolId : undefined,
      status: body.status as SchoolStatus | undefined,
      masterEmail: typeof body.masterEmail === 'string' ? body.masterEmail : undefined,
      rejectionReason: typeof body.rejectionReason === 'string' ? body.rejectionReason : undefined,
    });
  }
  if (action === 'DELETE_SCHOOL' || (method === 'DELETE' && action === 'SCHOOL')) {
    return deleteSchoolInCloudSql(
      typeof body.schoolId === 'string' ? body.schoolId : undefined,
      typeof body.masterEmail === 'string' ? body.masterEmail : undefined
    );
  }
  if (action === 'SCHOOL_LOGIN') {
    return schoolLoginInCloudSql({
      schoolId: typeof body.schoolId === 'string' ? body.schoolId : undefined,
      username: typeof body.username === 'string' ? body.username : undefined,
      password: typeof body.password === 'string' ? body.password : undefined,
    });
  }
  if (action === 'ADMIN_QR_LOGIN') {
    return adminQrLoginInCloudSql({
      qrPayload: typeof body.qrPayload === 'string' ? body.qrPayload : undefined,
      schoolId: typeof body.schoolId === 'string' ? body.schoolId : undefined,
    });
  }
  if (action === 'FORGOT_PASSWORD_REQUEST') {
    return requestForgotPasswordInCloudSql({
      schoolId: typeof body.schoolId === 'string' ? body.schoolId : undefined,
      username: typeof body.username === 'string' ? body.username : undefined,
      whatsappNumber: typeof body.whatsappNumber === 'string' ? body.whatsappNumber : undefined,
    });
  }
  if (action === 'FORGOT_PASSWORD_RESET') {
    return resetForgotPasswordInCloudSql({
      schoolId: typeof body.schoolId === 'string' ? body.schoolId : undefined,
      username: typeof body.username === 'string' ? body.username : undefined,
      otp: typeof body.otp === 'string' ? body.otp : undefined,
      newPassword: typeof body.newPassword === 'string' ? body.newPassword : undefined,
    });
  }
  if (action === 'UPDATE_MASTER_SETTINGS') {
    return updateMasterSettingsInCloudSql(
      body.settings as MasterPlatformSettings | undefined,
      typeof body.masterEmail === 'string' ? body.masterEmail : undefined
    );
  }
  if (action === 'CAST_VOTE') {
    const voterId = typeof body.voterId === 'string' ? body.voterId : '';
    const candidateId = typeof body.candidateId === 'string' ? body.candidateId : '';
    if (!voterId || !candidateId) {
      return { status: 400, body: { ok: false, error: 'Parameter pemilih atau kandidat tidak lengkap.' } };
    }
    return castVoteInCloudSql(schoolId, voterId, candidateId);
  }
  if (action === 'UPDATE_VOTERS' || action === 'DELETE_VOTERS') {
    if (!Array.isArray(body.voters)) {
      return { status: 400, body: { ok: false, error: 'Daftar pemilih tidak valid.' } };
    }
    return replaceVotersInCloudSql({
      schoolId,
      voters: body.voters as Voter[],
      actorName: typeof body.actorName === 'string' ? body.actorName : undefined,
      actorRole: body.actorRole as AdminRole | 'SYSTEM' | undefined,
      action: typeof body.logAction === 'string' ? body.logAction : undefined,
      detail: typeof body.detail === 'string' ? body.detail : undefined,
    });
  }
  if (action === 'EDIT_VOTER') {
    if (
      typeof body.voterId !== 'string' ||
      typeof body.nis !== 'string' ||
      typeof body.name !== 'string' ||
      typeof body.kelas !== 'string'
    ) {
      return { status: 400, body: { ok: false, error: 'Data pemilih tidak lengkap.' } };
    }
    return editVoterInCloudSql({
      schoolId,
      voterId: body.voterId,
      nis: body.nis,
      name: body.name,
      kelas: body.kelas,
      hasVoted: Boolean(body.hasVoted),
      votedCandidateId: typeof body.votedCandidateId === 'string' ? body.votedCandidateId : undefined,
      actorName: typeof body.actorName === 'string' ? body.actorName : undefined,
      actorRole: body.actorRole as AdminRole | undefined,
    });
  }
  if (action === 'UPDATE_CANDIDATES' || action === 'DELETE_CANDIDATES') {
    if (!Array.isArray(body.candidates)) {
      return { status: 400, body: { ok: false, error: 'Daftar kandidat tidak valid.' } };
    }
    return replaceCandidatesInCloudSql({
      schoolId,
      candidates: body.candidates as Candidate[],
      actorName: typeof body.actorName === 'string' ? body.actorName : undefined,
      actorRole: body.actorRole as AdminRole | 'SYSTEM' | undefined,
      action: typeof body.logAction === 'string' ? body.logAction : undefined,
      detail: typeof body.detail === 'string' ? body.detail : undefined,
    });
  }
  if (action === 'UPDATE_ADMINS') {
    if (!Array.isArray(body.admins) || body.admins.length === 0) {
      return { status: 400, body: { ok: false, error: 'Minimal satu akun pengelola harus tersedia.' } };
    }
    return replaceAdminsInCloudSql({
      schoolId,
      admins: body.admins as AdminUser[],
      actorName: typeof body.actorName === 'string' ? body.actorName : undefined,
      actorRole: body.actorRole as AdminRole | 'SYSTEM' | undefined,
      action: typeof body.logAction === 'string' ? body.logAction : undefined,
      detail: typeof body.detail === 'string' ? body.detail : undefined,
    });
  }
  if (action === 'UPDATE_SETTINGS') {
    if (!body.settings || typeof body.settings !== 'object') {
      return { status: 400, body: { ok: false, error: 'Data pengaturan tidak valid.' } };
    }
    return updateSchoolSettingsInCloudSql({
      schoolId,
      settings: body.settings as ElectionSettings,
      actorName: typeof body.actorName === 'string' ? body.actorName : undefined,
      actorRole: body.actorRole as AdminRole | 'SYSTEM' | undefined,
      action: typeof body.logAction === 'string' ? body.logAction : undefined,
      detail: typeof body.detail === 'string' ? body.detail : undefined,
    });
  }
  if (action === 'TOGGLE_SECRET_MODE') {
    return toggleSecretModeInCloudSql({
      schoolId,
      hideLiveResults:
        typeof body.hideLiveResults === 'boolean' ? body.hideLiveResults : undefined,
      actorName: typeof body.actorName === 'string' ? body.actorName : undefined,
      actorRole: body.actorRole as AdminRole | 'SYSTEM' | undefined,
    });
  }
  if (action === 'RESET_ELECTION') {
    if (!body.actor || typeof body.actor !== 'object') {
      return { status: 400, body: { ok: false, error: 'Aktor reset tidak valid.' } };
    }
    return resetElectionInCloudSql(schoolId, body.actor as AdminUser);
  }
  if (action === 'RESTORE_DATABASE') {
    if (!body.db || typeof body.db !== 'object') {
      return { status: 400, body: { ok: false, error: 'Snapshot database tidak valid.' } };
    }
    return restoreDatabaseInCloudSql(schoolId, body.db as Partial<DatabaseState>);
  }
  if (action === 'LOG_ADMIN_LOGIN') {
    if (typeof body.actorName !== 'string' || typeof body.actorRole !== 'string') {
      return { status: 400, body: { ok: false, error: 'Parameter log tidak valid.' } };
    }
    return logAdminLoginInCloudSql({
      schoolId,
      actorName: body.actorName,
      actorRole: body.actorRole as AdminRole,
      detail: typeof body.detail === 'string' ? body.detail : undefined,
    });
  }

  if (action === 'CLAIM_PRO_DEMO' || action === 'DISMISS_PRO_DEMO') {
    await ensureCloudSqlSchema();
    const dbPool = getPool();
    const res = await dbPool.query(
      'SELECT * FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1',
      [schoolId]
    );
    if ((res.rowCount || 0) === 0) {
      return { status: 404, body: { ok: false, error: 'Akun sekolah tidak ditemukan.' } };
    }
    const existing = mapSchoolRow(res.rows[0] as Record<string, unknown>);
    if (action === 'CLAIM_PRO_DEMO' && existing.proDemoClaimed) {
      return {
        status: 409,
        body: { ok: false, error: 'Demo gratis 2 hari sudah pernah digunakan pada akun sekolah ini.' },
      };
    }
    const nextSchool =
      action === 'CLAIM_PRO_DEMO'
        ? activateProDemoInSchool(existing)
        : dismissProDemoInSchool(existing);
    await dbPool.query(
      `UPDATE schools
       SET plan_tier = $2,
           pro_demo_claimed = $3,
           pro_demo_prompt_dismissed = $4,
           pro_started_at = $5,
           pro_expires_at = $6,
           active_package_id = $7,
           active_package_name = $8,
           pro_updated_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [
        schoolId,
        nextSchool.planTier || 'REGULER',
        Boolean(nextSchool.proDemoClaimed),
        Boolean(nextSchool.proDemoPromptDismissed),
        nextSchool.proStartedAt || null,
        nextSchool.proExpiresAt || null,
        nextSchool.activePackageId || null,
        nextSchool.activePackageName || null,
      ]
    );
    const syncTimestamp = await getServerNowIso(dbPool);
    return {
      status: 200,
      body: { ok: true, syncTimestamp, schoolId, school: sanitizeSchoolForPublic(nextSchool) },
    };
  }

  if (action === 'EXPIRE_PRO_TO_REGULER') {
    await ensureCloudSqlSchema();
    const dbPool = getPool();
    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');
      const [schoolRes, masterRes] = await Promise.all([
        client.query('SELECT * FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1', [schoolId]),
        client.query('SELECT * FROM master_settings WHERE id = $1 LIMIT 1', ['global']),
      ]);
      if ((schoolRes.rowCount || 0) === 0) {
        await client.query('ROLLBACK');
        return { status: 404, body: { ok: false, error: 'Sekolah tidak ditemukan.' } };
      }
      const row = schoolRes.rows[0] as Record<string, unknown>;
      const existing = mapSchoolRow(row);
      const currentSettings = parseSettingsFromSchoolRow(row);
      const masterSettings = mapMasterSettingsRow(
        masterRes.rows[0] as Record<string, unknown> | undefined
      );
      const defaults = getDefaultAppIdentity(masterSettings);
      const revertedSettings: ElectionSettings = {
        ...currentSettings,
        schoolName: defaults.appName,
        logoUrl: defaults.appLogoUrl,
        voterLoginMode: 'NISN',
        theme: { ...DEFAULT_THEME },
      };

      await client.query(
        `UPDATE schools
         SET plan_tier = 'REGULER',
             pro_expires_at = NULL,
             active_package_id = NULL,
             active_package_name = NULL,
             settings_json = $2::jsonb,
             pro_updated_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [schoolId, JSON.stringify(revertedSettings)]
      );

      const updatedSchool: SchoolAccount = {
        ...existing,
        planTier: 'REGULER',
        proExpiresAt: undefined,
        activePackageId: undefined,
        activePackageName: undefined,
        updatedAt: new Date().toISOString(),
      };
      const syncTimestamp = await getServerNowIso(client);
      const updatedDb = await loadFullWorkspaceFromCloudSql(schoolId, client);
      await client.query('COMMIT');
      return {
        status: 200,
        body: {
          ok: true,
          syncTimestamp,
          schoolId,
          school: sanitizeSchoolForPublic(updatedSchool),
          db: updatedDb,
        },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  if (action === 'SUBMIT_PRO_REQUEST') {
    await ensureCloudSqlSchema();
    const dbPool = getPool();
    const reqPayload = body.request as Partial<ProUpgradeRequest> | undefined;
    if (
      !reqPayload ||
      !reqPayload.packageId ||
      !reqPayload.paymentMethodId ||
      !reqPayload.senderName?.trim() ||
      !reqPayload.paymentProofUrl?.trim()
    ) {
      return {
        status: 400,
        body: { ok: false, error: 'Lengkapi pilihan paket, metode pembayaran, nama pengirim, dan bukti transfer.' },
      };
    }
    const proof = reqPayload.paymentProofUrl.trim();
    if (proof.length > 350000) {
      return {
        status: 400,
        body: { ok: false, error: 'Ukuran gambar bukti pembayaran terlalu besar.' },
      };
    }
    const schoolRes = await dbPool.query(
      'SELECT * FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1',
      [schoolId]
    );
    if ((schoolRes.rowCount || 0) === 0) {
      return { status: 404, body: { ok: false, error: 'Akun sekolah tidak ditemukan.' } };
    }
    const school = mapSchoolRow(schoolRes.rows[0] as Record<string, unknown>);
    const pkgRes = await dbPool.query(
      'SELECT * FROM pro_packages WHERE id = $1 AND deleted = FALSE LIMIT 1',
      [reqPayload.packageId]
    );
    const pmRes = await dbPool.query(
      'SELECT * FROM pro_payment_methods WHERE id = $1 AND deleted = FALSE LIMIT 1',
      [reqPayload.paymentMethodId]
    );
    const pkg = pkgRes.rows[0] ? mapProPackageRow(pkgRes.rows[0] as Record<string, unknown>) : null;
    const pm = pmRes.rows[0] ? mapProPaymentMethodRow(pmRes.rows[0] as Record<string, unknown>) : null;

    const nowIso = new Date().toISOString();
    const newReq: ProUpgradeRequest = {
      id: generateId('proreq'),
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

    const insertRes = await dbPool.query(
      `INSERT INTO pro_requests (
        id, school_id, school_name, npsn, requester_username, requester_name,
        package_id, package_name, amount_idr, duration_days, payment_method_id,
        payment_method_label, sender_name, payment_proof_url, notes, status,
        notified_school, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11,
        $12, $13, $14, $15, 'pending',
        FALSE, $16, NOW()
      ) RETURNING *`,
      [
        newReq.id,
        newReq.schoolId,
        newReq.schoolName,
        newReq.npsn,
        newReq.requesterUsername,
        newReq.requesterName,
        newReq.packageId,
        newReq.packageName,
        newReq.amountIdr,
        newReq.durationDays,
        newReq.paymentMethodId,
        newReq.paymentMethodLabel,
        newReq.senderName,
        newReq.paymentProofUrl,
        newReq.notes || null,
        newReq.createdAt,
      ]
    );
    const savedReq = mapProRequestRow(insertRes.rows[0] as Record<string, unknown>);
    const syncTimestamp = await getServerNowIso(dbPool);
    return { status: 200, body: { ok: true, syncTimestamp, request: savedReq } };
  }

  if (action === 'REVIEW_PRO_REQUEST') {
    await ensureCloudSqlSchema();
    const masterEmail = typeof body.masterEmail === 'string' ? body.masterEmail : '';
    if (!isMasterAdminEmail(masterEmail)) {
      return { status: 403, body: { ok: false, error: 'Hanya Master Admin yang dapat memverifikasi pembayaran Mode Pro.' } };
    }
    const requestId = typeof body.requestId === 'string' ? body.requestId : '';
    const decision = body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : '';
    if (!requestId || !decision) {
      return { status: 400, body: { ok: false, error: 'Parameter verifikasi Mode Pro tidak valid.' } };
    }

    const dbPool = getPool();
    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');
      const reqRes = await client.query('SELECT * FROM pro_requests WHERE id = $1 LIMIT 1', [requestId]);
      if ((reqRes.rowCount || 0) === 0) {
        await client.query('ROLLBACK');
        return { status: 404, body: { ok: false, error: 'Permohonan Mode Pro tidak ditemukan.' } };
      }
      const existingReq = mapProRequestRow(reqRes.rows[0] as Record<string, unknown>);
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      let updatedSchool: SchoolAccount | null = null;
      let receiptCode = existingReq.receiptCode;
      let proExpiresAt = existingReq.proExpiresAt;

      if (decision === 'approved') {
        const sRes = await client.query(
          'SELECT * FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1',
          [existingReq.schoolId]
        );
        if ((sRes.rowCount || 0) > 0) {
          const targetSchool = mapSchoolRow(sRes.rows[0] as Record<string, unknown>);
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
          await client.query(
            `UPDATE schools
             SET plan_tier = 'PRO',
                 pro_demo_claimed = TRUE,
                 pro_demo_prompt_dismissed = TRUE,
                 pro_started_at = $2,
                 pro_expires_at = $3,
                 active_package_id = $4,
                 active_package_name = $5,
                 last_pro_receipt_code = $6,
                 pro_updated_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1`,
            [
              updatedSchool.id,
              updatedSchool.proStartedAt || nowIso,
              updatedSchool.proExpiresAt || null,
              updatedSchool.activePackageId || null,
              updatedSchool.activePackageName || null,
              receiptCode,
            ]
          );
        }
      }

      const updReqRes = await client.query(
        `UPDATE pro_requests
         SET status = $2,
             rejection_reason = $3,
             receipt_code = $4,
             verified_by = $5,
             verified_at = $6,
             pro_expires_at = $7,
             notified_school = FALSE,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          requestId,
          decision,
          decision === 'rejected'
            ? typeof body.rejectionReason === 'string'
              ? body.rejectionReason.trim()
              : 'Bukti pembayaran belum sesuai.'
            : null,
          receiptCode || null,
          masterEmail.trim().toLowerCase(),
          nowIso,
          proExpiresAt || null,
        ]
      );
      const updatedReq = mapProRequestRow(updReqRes.rows[0] as Record<string, unknown>);
      const syncTimestamp = await getServerNowIso(client);
      await client.query('COMMIT');
      return {
        status: 200,
        body: {
          ok: true,
          syncTimestamp,
          request: updatedReq,
          school: updatedSchool ? sanitizeSchoolForPublic(updatedSchool) : undefined,
        },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  if (action === 'MARK_PRO_NOTIFICATIONS_READ') {
    await ensureCloudSqlSchema();
    const dbPool = getPool();
    await dbPool.query(
      "UPDATE pro_requests SET notified_school = TRUE, updated_at = NOW() WHERE school_id = $1 AND status <> 'pending' AND notified_school = FALSE",
      [schoolId]
    );
    const syncTimestamp = await getServerNowIso(dbPool);
    return { status: 200, body: { ok: true, syncTimestamp } };
  }

  if (action === 'UPSERT_PRO_CONFIG') {
    await ensureCloudSqlSchema();
    const masterEmail = typeof body.masterEmail === 'string' ? body.masterEmail : '';
    if (!isMasterAdminEmail(masterEmail)) {
      return { status: 403, body: { ok: false, error: 'Akses ditolak: hanya Master Admin.' } };
    }
    const packages = Array.isArray(body.proPackages) ? (body.proPackages as ProPackage[]) : undefined;
    const methods = Array.isArray(body.proPaymentMethods)
      ? (body.proPaymentMethods as ProPaymentMethod[])
      : undefined;

    const dbPool = getPool();
    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');
      if (packages) {
        const keepPkg = packages.map((p) => p.id);
        await client.query(
          keepPkg.length > 0
            ? 'UPDATE pro_packages SET deleted = TRUE, updated_at = NOW() WHERE NOT (id = ANY($1::text[]))'
            : 'UPDATE pro_packages SET deleted = TRUE, updated_at = NOW()',
          keepPkg.length > 0 ? [keepPkg] : []
        );
        for (const p of packages) {
          await client.query(
            `INSERT INTO pro_packages (
              id, name, price_idr, duration_days, description, badge_text, is_active, sort_order, deleted, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, NOW())
            ON CONFLICT (id) DO UPDATE SET
              name = EXCLUDED.name,
              price_idr = EXCLUDED.price_idr,
              duration_days = EXCLUDED.duration_days,
              description = EXCLUDED.description,
              badge_text = EXCLUDED.badge_text,
              is_active = EXCLUDED.is_active,
              sort_order = EXCLUDED.sort_order,
              deleted = FALSE,
              updated_at = NOW()`,
            [
              p.id,
              p.name,
              Math.max(0, Math.round(Number(p.priceIdr || 0))),
              Math.max(1, Math.round(Number(p.durationDays || 30))),
              p.description || '',
              p.badgeText || null,
              p.isActive !== false,
              Number(p.sortOrder || 0),
            ]
          );
        }
      }
      if (methods) {
        const keepPm = methods.map((m) => m.id);
        await client.query(
          keepPm.length > 0
            ? 'UPDATE pro_payment_methods SET deleted = TRUE, updated_at = NOW() WHERE NOT (id = ANY($1::text[]))'
            : 'UPDATE pro_payment_methods SET deleted = TRUE, updated_at = NOW()',
          keepPm.length > 0 ? [keepPm] : []
        );
        for (const m of methods) {
          await client.query(
            `INSERT INTO pro_payment_methods (
              id, type, provider_name, account_number, account_holder, qris_image_url, instructions, is_active, deleted, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, NOW())
            ON CONFLICT (id) DO UPDATE SET
              type = EXCLUDED.type,
              provider_name = EXCLUDED.provider_name,
              account_number = EXCLUDED.account_number,
              account_holder = EXCLUDED.account_holder,
              qris_image_url = EXCLUDED.qris_image_url,
              instructions = EXCLUDED.instructions,
              is_active = EXCLUDED.is_active,
              deleted = FALSE,
              updated_at = NOW()`,
            [
              m.id,
              m.type,
              m.providerName,
              m.accountNumber,
              m.accountHolder,
              m.qrisImageUrl || null,
              m.instructions || null,
              m.isActive !== false,
            ]
          );
        }
      }
      const [pkgRes, pmRes] = await Promise.all([
        client.query('SELECT * FROM pro_packages WHERE deleted = FALSE ORDER BY sort_order ASC, price_idr ASC'),
        client.query('SELECT * FROM pro_payment_methods WHERE deleted = FALSE ORDER BY provider_name ASC'),
      ]);
      const syncTimestamp = await getServerNowIso(client);
      await client.query('COMMIT');
      return {
        status: 200,
        body: {
          ok: true,
          syncTimestamp,
          proPackages: pkgRes.rows.map((r: Record<string, unknown>) => mapProPackageRow(r)),
          proPaymentMethods: pmRes.rows.map((r: Record<string, unknown>) => mapProPaymentMethodRow(r)),
        },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  if (action === 'SET_SCHOOL_PLAN') {
    await ensureCloudSqlSchema();
    const masterEmail = typeof body.masterEmail === 'string' ? body.masterEmail : '';
    if (!isMasterAdminEmail(masterEmail)) {
      return { status: 403, body: { ok: false, error: 'Hanya Master Admin yang dapat mengubah paket sekolah.' } };
    }
    const targetSid = typeof body.schoolId === 'string' ? body.schoolId : schoolId;
    const targetTier: SchoolPlanTier = body.planTier === 'PRO' ? 'PRO' : 'REGULER';
    const durationDays = Math.max(1, Math.round(Number(body.durationDays || 30)));
    const dbPool = getPool();
    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');
      const [sRes, masterRes] = await Promise.all([
        client.query('SELECT * FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1', [targetSid]),
        client.query('SELECT * FROM master_settings WHERE id = $1 LIMIT 1', ['global']),
      ]);
      if ((sRes.rowCount || 0) === 0) {
        await client.query('ROLLBACK');
        return { status: 404, body: { ok: false, error: 'Akun sekolah tidak ditemukan.' } };
      }
      const row = sRes.rows[0] as Record<string, unknown>;
      const existing = mapSchoolRow(row);
      let nextSchool: SchoolAccount;
      if (targetTier === 'PRO') {
        nextSchool = activatePaidProInSchool(existing, {
          packageId: typeof body.packageId === 'string' ? body.packageId : 'manual_master_pro',
          packageName:
            typeof body.packageName === 'string' ? body.packageName : `Mode Pro (${durationDays} Hari)`,
          durationDays,
          receiptCode: `MSTR-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        });
        await client.query(
          `UPDATE schools
           SET plan_tier = 'PRO',
               pro_demo_claimed = TRUE,
               pro_demo_prompt_dismissed = TRUE,
               pro_started_at = $2,
               pro_expires_at = $3,
               active_package_id = $4,
               active_package_name = $5,
               last_pro_receipt_code = $6,
               pro_updated_at = NOW(),
               updated_at = NOW()
           WHERE id = $1`,
          [
            targetSid,
            nextSchool.proStartedAt || new Date().toISOString(),
            nextSchool.proExpiresAt || null,
            nextSchool.activePackageId || null,
            nextSchool.activePackageName || null,
            nextSchool.lastProReceiptCode || null,
          ]
        );
      } else {
        const masterSettings = mapMasterSettingsRow(
          masterRes.rows[0] as Record<string, unknown> | undefined
        );
        const defaults = getDefaultAppIdentity(masterSettings);
        const currentSettings = parseSettingsFromSchoolRow(row);
        const revertedSettings: ElectionSettings = {
          ...currentSettings,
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
          updatedAt: new Date().toISOString(),
        };
        await client.query(
          `UPDATE schools
           SET plan_tier = 'REGULER',
               pro_expires_at = NULL,
               active_package_id = NULL,
               active_package_name = NULL,
               settings_json = $2::jsonb,
               pro_updated_at = NOW(),
               updated_at = NOW()
           WHERE id = $1`,
          [targetSid, JSON.stringify(revertedSettings)]
        );
      }
      const syncTimestamp = await getServerNowIso(client);
      await client.query('COMMIT');
      return {
        status: 200,
        body: { ok: true, syncTimestamp, school: sanitizeSchoolForPublic(nextSchool) },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  if (action === 'SEND_CHAT_MESSAGE') {
    await ensureCloudSqlSchema();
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
      return { status: 400, body: { ok: false, error: 'Pesan tidak boleh kosong.' } };
    }
    const dbPool = getPool();
    const sRes = await dbPool.query(
      'SELECT school_name FROM schools WHERE id = $1 AND deleted = FALSE LIMIT 1',
      [schoolId]
    );
    const schoolName = String(sRes.rows[0]?.school_name || body.schoolName || 'Sekolah');
    const nowIso = new Date().toISOString();
    const msgId = generateId('msg');
    const ins = await dbPool.query(
      `INSERT INTO support_messages (
        id, school_id, school_name, sender_role, sender_name, message, read_by_school, read_by_master, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
      RETURNING *`,
      [
        msgId,
        schoolId,
        schoolName,
        senderRole,
        senderName,
        text,
        senderRole === 'SCHOOL_ADMIN',
        senderRole === 'MASTER_ADMIN',
        nowIso,
      ]
    );
    const savedMsg = mapSupportMessageRow(ins.rows[0] as Record<string, unknown>);
    const syncTimestamp = await getServerNowIso(dbPool);
    return { status: 200, body: { ok: true, syncTimestamp, message: savedMsg } };
  }

  if (action === 'MARK_CHAT_READ') {
    await ensureCloudSqlSchema();
    const readerRole: ChatSenderRole =
      body.readerRole === 'MASTER_ADMIN' ? 'MASTER_ADMIN' : 'SCHOOL_ADMIN';
    const dbPool = getPool();
    if (readerRole === 'MASTER_ADMIN') {
      await dbPool.query(
        'UPDATE support_messages SET read_by_master = TRUE, updated_at = NOW() WHERE school_id = $1 AND read_by_master = FALSE',
        [schoolId]
      );
    } else {
      await dbPool.query(
        'UPDATE support_messages SET read_by_school = TRUE, updated_at = NOW() WHERE school_id = $1 AND read_by_school = FALSE',
        [schoolId]
      );
    }
    const syncTimestamp = await getServerNowIso(dbPool);
    return { status: 200, body: { ok: true, syncTimestamp } };
  }

  return { status: 400, body: { ok: false, error: 'Aksi sinkronisasi tidak dikenal.' } };
}

export { castVoteInState };
