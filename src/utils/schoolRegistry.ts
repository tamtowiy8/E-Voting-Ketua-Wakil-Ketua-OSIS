import type {
  AdminRole,
  AdminUser,
  DatabaseState,
  MasterPlatformSettings,
  SchoolAccount,
  SchoolStatus,
} from '../types/evoting.ts';
import { SEED_DATABASE, SEED_TIMESTAMP } from '../data/seedData.ts';
import { generateAdminQrToken, validateAdminQrLogin } from './electionLogic.ts';
import { DEFAULT_THEME } from './theme.ts';

export const CANONICAL_DEFAULT_SCHOOL_ID = 'osis_main';
export const MASTER_ADMIN_EMAIL = 'tamtowiy8@gmail.com';
export const DEFAULT_SCHOOL_LOGO = '/assets/aistudio/LOGO_SMANSA_3D_d5e941c9.png';

export const MAX_PLATFORM_LOGO_LENGTH = 250000;

export const DEFAULT_MASTER_SETTINGS: MasterPlatformSettings = {
  platformTitle: 'E-Voting OSIS Multi-Sekolah',
  platformLogoUrl: '',
  masterSignatureUrl: '',
  allowSelfRegistration: true,
  defaultAcademicYear: '2026/2027',
  theme: { ...DEFAULT_THEME },
  updatedBy: MASTER_ADMIN_EMAIL,
  updatedAt: '2026-11-16T07:00:00.000Z',
};

export function resolvePlatformLogoUrl(
  settings?: Pick<MasterPlatformSettings, 'platformLogoUrl'> | null
): string | undefined {
  const raw = typeof settings?.platformLogoUrl === 'string' ? settings.platformLogoUrl.trim() : '';
  if (!raw || raw.length > MAX_PLATFORM_LOGO_LENGTH) return undefined;
  return raw;
}

// Pure synchronous SHA-256 implementation for browser & Node.js credential hashing
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export function createPasswordHash(password: string, explicitSalt?: string): string {
  const salt =
    explicitSalt ||
    (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function'
      ? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), (b) =>
          b.toString(16).padStart(2, '0')
        ).join('')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
  const digest = sha256HexSync(`${salt}:${password}`);
  return `sha256$${salt}$${digest}`;
}

export function verifyPasswordCredential(
  inputPassword: string,
  storedPasswordOrHash: string
): boolean {
  if (!inputPassword || !storedPasswordOrHash) return false;
  if (storedPasswordOrHash.startsWith('sha256$')) {
    const parts = storedPasswordOrHash.split('$');
    if (parts.length !== 3) return false;
    const [, salt, expectedDigest] = parts;
    const actualDigest = sha256HexSync(`${salt}:${inputPassword}`);
    if (actualDigest.length !== expectedDigest.length) return false;
    let diff = 0;
    for (let i = 0; i < actualDigest.length; i++) {
      diff |= actualDigest.charCodeAt(i) ^ expectedDigest.charCodeAt(i);
    }
    return diff === 0;
  }
  return storedPasswordOrHash === inputPassword;
}

export const DEFAULT_SCHOOL_RECORD: SchoolAccount = {
  id: CANONICAL_DEFAULT_SCHOOL_ID,
  schoolName: SEED_DATABASE.settings.schoolName,
  npsn: '10402911',
  city: 'Kabupaten Rokan Hulu',
  academicYear: SEED_DATABASE.settings.academicYear,
  electionTitle: SEED_DATABASE.settings.electionTitle,
  logoUrl: SEED_DATABASE.settings.logoUrl || DEFAULT_SCHOOL_LOGO,
  contactPerson: 'Tamtowi Yahya, S.Pd.',
  adminUsername: 'smansakabun',
  adminPasswordHash: createPasswordHash('Smansakabun123!', 'kabun2026'),
  whatsappNumber: '082288418531',
  status: 'verified',
  verifiedBy: MASTER_ADMIN_EMAIL,
  verifiedAt: '2026-10-01T08:00:00.000Z',
  planTier: 'PRO',
  proDemoClaimed: true,
  proDemoPromptDismissed: true,
  createdAt: '2026-10-01T08:00:00.000Z',
  updatedAt: '2026-11-16T07:00:00.000Z',
};

export function isValidSchoolId(schoolId: string): boolean {
  return (
    typeof schoolId === 'string' &&
    schoolId.length >= 1 &&
    schoolId.length <= 128 &&
    /^[a-zA-Z0-9_-]+$/.test(schoolId)
  );
}

export function generateSchoolId(
  schoolName: string,
  existingIds: Iterable<string> = []
): string {
  const existing = new Set(existingIds);
  const slug =
    schoolName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32) || 'sekolah';

  for (let i = 0; i < 20; i++) {
    const suffix = Math.random().toString(36).slice(2, 6);
    const candidate = `sch_${slug}_${suffix}`;
    if (!existing.has(candidate) && isValidSchoolId(candidate)) {
      return candidate;
    }
  }
  return `sch_${slug}_${Date.now().toString(36)}`;
}

export function isMasterAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return email.trim().toLowerCase() === MASTER_ADMIN_EMAIL.toLowerCase();
}

export function isMasterAdminUser(admin: Pick<AdminUser, 'role' | 'isMasterAdmin' | 'email'>): boolean {
  if (admin.role === 'MASTER_ADMIN') return true;
  if (admin.isMasterAdmin) return true;
  if (admin.email && isMasterAdminEmail(admin.email)) return true;
  return false;
}

export function filterPanitiaForSchoolAdmin(admins: AdminUser[]): AdminUser[] {
  return admins.filter((admin) => !isMasterAdminUser(admin));
}

export function formatAdminRoleLabel(role: AdminRole | string | undefined | null): string {
  if (role === 'SUPERADMIN') return 'Admin Sekolah';
  if (role === 'MASTER_ADMIN') return 'Master Admin';
  return 'Panitia';
}

export function verifySchoolPanelPassword(
  inputPassword: string,
  activeAdmin: AdminUser | null | undefined,
  schoolAdmins: AdminUser[],
  school?: Pick<SchoolAccount, 'id' | 'schoolName' | 'contactPerson' | 'adminUsername' | 'adminPasswordHash' | 'whatsappNumber' | 'createdAt'> | null
): { ok: true; matchedAdmin: AdminUser } | { ok: false; error: string } {
  if (!inputPassword) {
    return { ok: false, error: 'Masukkan kata sandi terlebih dahulu.' };
  }

  if (
    activeAdmin &&
    !isMasterAdminUser(activeAdmin) &&
    verifyPasswordCredential(inputPassword, activeAdmin.password)
  ) {
    return { ok: true, matchedAdmin: activeAdmin };
  }

  const panitia = filterPanitiaForSchoolAdmin(schoolAdmins);
  const matchedStaff = panitia.find((a) => verifyPasswordCredential(inputPassword, a.password));
  if (matchedStaff) {
    return { ok: true, matchedAdmin: matchedStaff };
  }

  if (school?.adminPasswordHash && verifyPasswordCredential(inputPassword, school.adminPasswordHash)) {
    const fallbackAdmin: AdminUser =
      activeAdmin && !isMasterAdminUser(activeAdmin)
        ? activeAdmin
        : {
            id: `adm_${school.id}_super`,
            username: school.adminUsername,
            password: school.adminPasswordHash,
            fullName: school.contactPerson || school.schoolName,
            role: 'SUPERADMIN',
            schoolId: school.id,
            whatsappNumber: school.whatsappNumber,
            createdAt: school.createdAt,
          };
    return { ok: true, matchedAdmin: fallbackAdmin };
  }

  return { ok: false, error: 'Kata sandi tidak cocok.' };
}

export function canSchoolLogin(school: Pick<SchoolAccount, 'status' | 'schoolName' | 'rejectionReason'> | null | undefined): {
  ok: boolean;
  reason?: string;
} {
  if (!school) {
    return {
      ok: false,
      reason: 'Akun sekolah tidak ditemukan dalam daftar sekolah terdaftar.',
    };
  }
  if (school.status === 'verified') {
    return { ok: true };
  }
  if (school.status === 'pending') {
    return {
      ok: false,
      reason: `Akun sekolah "${school.schoolName}" masih menunggu verifikasi oleh Master Admin.`,
    };
  }
  if (school.status === 'rejected') {
    const extra = school.rejectionReason ? ` Alasan: ${school.rejectionReason}` : '';
    return {
      ok: false,
      reason: `Pendaftaran akun sekolah "${school.schoolName}" ditolak oleh Master Admin.${extra}`,
    };
  }
  return {
    ok: false,
    reason: `Akun sekolah "${school.schoolName}" sedang dinonaktifkan sementara oleh Master Admin.`,
  };
}

export interface SchoolRegistrationInput {
  schoolName: string;
  npsn: string;
  city: string;
  academicYear?: string;
  electionTitle?: string;
  contactPerson: string;
  adminUsername: string;
  password: string;
  confirmPassword: string;
  whatsappNumber?: string;
  logoUrl?: string;
}

export type SchoolRegistrationValidationResult =
  | {
      ok: true;
      school: SchoolAccount;
      initialAdmin: AdminUser;
    }
  | { ok: false; error: string };

export function validateAndBuildSchoolRegistration(
  input: SchoolRegistrationInput,
  existingSchools: SchoolAccount[] = [],
  nowIso: string = new Date().toISOString()
): SchoolRegistrationValidationResult {
  const schoolName = input.schoolName.trim();
  const npsn = input.npsn.trim();
  const city = input.city.trim();
  const academicYear = (input.academicYear || DEFAULT_MASTER_SETTINGS.defaultAcademicYear).trim();
  const electionTitle = (input.electionTitle || 'Pemilihan Ketua & Wakil Ketua OSIS').trim();
  const contactPerson = input.contactPerson.trim();
  const adminUsername = input.adminUsername.trim().toLowerCase();
  const password = input.password;
  const confirmPassword = input.confirmPassword;
  const whatsappNumber = (input.whatsappNumber || '').trim();
  const logoUrl = (input.logoUrl || DEFAULT_SCHOOL_LOGO).trim() || DEFAULT_SCHOOL_LOGO;

  if (!schoolName || schoolName.length < 3) {
    return { ok: false, error: 'Nama sekolah wajib diisi minimal 3 karakter.' };
  }
  if (!npsn || !/^[a-zA-Z0-9_-]{4,30}$/.test(npsn)) {
    return { ok: false, error: 'NPSN / Kode Sekolah harus terdiri dari 4–30 karakter alfanumerik.' };
  }
  if (!city) {
    return { ok: false, error: 'Kota / Kabupaten asal sekolah wajib diisi.' };
  }
  if (!contactPerson) {
    return { ok: false, error: 'Nama Penanggung Jawab / Pembina OSIS wajib diisi.' };
  }
  if (!adminUsername || !/^[a-zA-Z0-9._-]{4,40}$/.test(adminUsername)) {
    return {
      ok: false,
      error: 'Username Admin Sekolah minimal 4 karakter (huruf, angka, titik, atau garis bawah).',
    };
  }
  if (!password || password.length < 6) {
    return { ok: false, error: 'Kata sandi Admin Sekolah minimal 6 karakter.' };
  }
  if (password !== confirmPassword) {
    return { ok: false, error: 'Konfirmasi kata sandi tidak cocok.' };
  }

  const duplicateNpsn = existingSchools.find(
    (s) => s.npsn.trim().toLowerCase() === npsn.toLowerCase() && s.status !== 'rejected'
  );
  if (duplicateNpsn) {
    return {
      ok: false,
      error: `Sekolah dengan NPSN "${npsn}" sudah terdaftar (${duplicateNpsn.schoolName}).`,
    };
  }

  const duplicateSchoolName = existingSchools.find(
    (s) => s.schoolName.trim().toLowerCase() === schoolName.toLowerCase() && s.status !== 'rejected'
  );
  if (duplicateSchoolName) {
    return {
      ok: false,
      error: `Sekolah "${duplicateSchoolName.schoolName}" sudah terdaftar di sistem.`,
    };
  }

  const duplicateAdminUsername = existingSchools.find(
    (s) => s.adminUsername.trim().toLowerCase() === adminUsername && s.status !== 'rejected'
  );
  if (duplicateAdminUsername) {
    return {
      ok: false,
      error: `Username "@${adminUsername}" sudah digunakan. Gunakan username admin sekolah yang lain.`,
    };
  }

  const schoolId = generateSchoolId(
    schoolName,
    existingSchools.map((s) => s.id)
  );
  const passwordHash = createPasswordHash(password);

  const school: SchoolAccount = {
    id: schoolId,
    schoolName,
    npsn,
    city,
    academicYear,
    electionTitle,
    logoUrl,
    contactPerson,
    adminUsername,
    adminPasswordHash: passwordHash,
    whatsappNumber: whatsappNumber || undefined,
    status: 'pending',
    planTier: 'REGULER',
    proDemoClaimed: false,
    proDemoPromptDismissed: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const initialAdmin: AdminUser = {
    id: `adm_${schoolId}_super`,
    username: adminUsername,
    password: passwordHash,
    fullName: contactPerson,
    role: 'SUPERADMIN',
    schoolId,
    whatsappNumber: whatsappNumber || undefined,
    qrToken: generateAdminQrToken(),
    createdAt: nowIso,
  };

  return { ok: true, school, initialAdmin };
}

export function createInitialSchoolDatabase(
  school: SchoolAccount,
  initialAdmin?: AdminUser | null,
  nowMs: number = Date.now()
): DatabaseState {
  if (school.id === CANONICAL_DEFAULT_SCHOOL_ID) {
    return {
      ...SEED_DATABASE,
      schoolId: CANONICAL_DEFAULT_SCHOOL_ID,
      candidates: SEED_DATABASE.candidates.map((c) => ({ ...c, missions: [...c.missions] })),
      voters: SEED_DATABASE.voters.map((v) => ({ ...v })),
      admins: SEED_DATABASE.admins.map((a) => ({ ...a, schoolId: CANONICAL_DEFAULT_SCHOOL_ID })),
      auditLogs: SEED_DATABASE.auditLogs.map((l) => ({ ...l })),
      settings: {
        ...SEED_DATABASE.settings,
        theme: SEED_DATABASE.settings.theme ? { ...SEED_DATABASE.settings.theme } : { ...DEFAULT_THEME },
      },
      lastUpdated: SEED_TIMESTAMP,
    };
  }

  const adminRecord: AdminUser = initialAdmin
    ? { ...initialAdmin, schoolId: school.id, role: 'SUPERADMIN' }
    : {
        id: `adm_${school.id}_super`,
        username: school.adminUsername,
        password: school.adminPasswordHash || createPasswordHash('Sekolah123!'),
        fullName: school.contactPerson,
        role: 'SUPERADMIN',
        schoolId: school.id,
        whatsappNumber: school.whatsappNumber,
        qrToken: generateAdminQrToken(),
        createdAt: school.createdAt,
      };

  return {
    schoolId: school.id,
    settings: {
      schoolName: school.schoolName,
      academicYear: school.academicYear || '2026/2027',
      electionTitle: school.electionTitle || 'Pemilihan Ketua & Wakil Ketua OSIS',
      logoUrl: school.logoUrl || DEFAULT_SCHOOL_LOGO,
      isBoothOpen: true,
      startTime: '2026-01-01T07:00',
      endTime: '2027-12-31T17:00',
      hideLiveResults: false,
      voterLoginMode: school.planTier === 'PRO' || school.planTier === 'PRO_DEMO' ? 'QR_CODE' : 'NISN',
      theme: { ...DEFAULT_THEME },
    },
    candidates: [],
    voters: [],
    admins: [adminRecord],
    auditLogs: [
      {
        id: `log_init_${school.id}`,
        timestamp: school.verifiedAt || school.createdAt || new Date(nowMs).toISOString(),
        actorName: school.verifiedBy || 'Master Admin',
        actorRole: 'MASTER_ADMIN',
        action: 'SCHOOL_VERIFIED',
        detail: `Ruang kerja e-voting terisolasi untuk ${school.schoolName} siap digunakan.`,
      },
    ],
    lastUpdated: nowMs,
  };
}

export function transitionSchoolStatus(
  school: SchoolAccount,
  nextStatus: SchoolStatus,
  masterEmail: string,
  rejectionReason?: string,
  nowIso: string = new Date().toISOString()
): SchoolAccount {
  return {
    ...school,
    status: nextStatus,
    rejectionReason: nextStatus === 'rejected' || nextStatus === 'suspended' ? rejectionReason?.trim() || undefined : undefined,
    verifiedBy: nextStatus === 'verified' ? masterEmail : school.verifiedBy,
    verifiedAt: nextStatus === 'verified' ? nowIso : school.verifiedAt,
    updatedAt: nowIso,
  };
}

export function mergeSchoolRegistries(
  baseSchools: SchoolAccount[],
  incomingSchools: SchoolAccount[]
): SchoolAccount[] {
  const map = new Map<string, SchoolAccount>();

  for (const s of [...baseSchools, ...incomingSchools]) {
    if (!s || !s.id || !isValidSchoolId(s.id)) continue;
    const prev = map.get(s.id);
    if (!prev) {
      map.set(s.id, s);
      continue;
    }
    const prevTs = Date.parse(prev.updatedAt || prev.createdAt || '') || 0;
    const nextTs = Date.parse(s.updatedAt || s.createdAt || '') || 0;
    if (nextTs >= prevTs) {
      map.set(s.id, {
        ...prev,
        ...s,
        adminPasswordHash: s.adminPasswordHash || prev.adminPasswordHash,
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.id === CANONICAL_DEFAULT_SCHOOL_ID) return -1;
    if (b.id === CANONICAL_DEFAULT_SCHOOL_ID) return 1;
    return (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
  });
}

export function createMasterAdminSessionUser(email: string, displayName?: string | null): AdminUser {
  return {
    id: 'master_admin_google',
    username: email.trim().toLowerCase(),
    password: '',
    fullName: (displayName || '').trim() || 'Master Admin',
    role: 'MASTER_ADMIN',
    email: email.trim().toLowerCase(),
    isMasterAdmin: true,
    createdAt: new Date().toISOString(),
  };
}

export type CrossSchoolLoginResolution =
  | { ok: true; school: SchoolAccount; admin: AdminUser }
  | { ok: false; error: string; blockedStatus?: SchoolStatus };

function matchSchoolCredential(
  school: SchoolAccount,
  admins: AdminUser[],
  cleanUsername: string,
  password: string
): AdminUser | null {
  const schoolPanitia = filterPanitiaForSchoolAdmin(admins);
  const directMatch = schoolPanitia.find(
    (a) =>
      a.username.trim().toLowerCase() === cleanUsername &&
      verifyPasswordCredential(password, a.password)
  );
  if (directMatch) return { ...directMatch, schoolId: school.id };

  if (
    school.adminUsername.trim().toLowerCase() === cleanUsername &&
    school.adminPasswordHash &&
    verifyPasswordCredential(password, school.adminPasswordHash)
  ) {
    return {
      id: `adm_${school.id}_super`,
      username: school.adminUsername.trim().toLowerCase(),
      password: school.adminPasswordHash,
      fullName: school.contactPerson || school.schoolName,
      role: 'SUPERADMIN',
      schoolId: school.id,
      whatsappNumber: school.whatsappNumber,
      createdAt: school.createdAt,
    };
  }

  return null;
}

export function resolveSchoolLoginAcrossWorkspaces(
  username: string,
  password: string,
  schools: SchoolAccount[],
  getAdminsForSchool: (schoolId: string) => AdminUser[]
): CrossSchoolLoginResolution {
  const cleanUsername = username.trim().toLowerCase();
  if (!cleanUsername || !password) {
    return { ok: false, error: 'Masukkan username dan kata sandi akun.' };
  }

  // 1. Check verified schools first
  for (const school of schools) {
    if (school.status !== 'verified') continue;
    const matched = matchSchoolCredential(
      school,
      getAdminsForSchool(school.id),
      cleanUsername,
      password
    );
    if (matched) {
      return { ok: true, school, admin: matched };
    }
  }

  // 2. Only reveal pending/rejected/suspended status when credentials match that school
  for (const school of schools) {
    if (school.status === 'verified') continue;
    const matched = matchSchoolCredential(
      school,
      getAdminsForSchool(school.id),
      cleanUsername,
      password
    );
    if (matched) {
      const check = canSchoolLogin(school);
      return {
        ok: false,
        blockedStatus: school.status,
        error: check.reason || 'Akun sekolah belum aktif.',
      };
    }
  }

  return {
    ok: false,
    error: 'Username atau kata sandi tidak cocok.',
  };
}

export function resolveSchoolQrLoginAcrossWorkspaces(
  rawQrPayload: string,
  schools: SchoolAccount[],
  getAdminsForSchool: (schoolId: string) => AdminUser[]
): CrossSchoolLoginResolution {
  const payload = rawQrPayload.trim();
  if (!payload) {
    return { ok: false, error: 'QR Code Panitia tidak valid.' };
  }

  for (const school of schools) {
    if (school.status !== 'verified') continue;
    const check = validateAdminQrLogin(filterPanitiaForSchoolAdmin(getAdminsForSchool(school.id)), payload);
    if (check.ok) {
      return {
        ok: true,
        school,
        admin: { ...check.admin, schoolId: school.id },
      };
    }
  }

  for (const school of schools) {
    if (school.status === 'verified') continue;
    const check = validateAdminQrLogin(filterPanitiaForSchoolAdmin(getAdminsForSchool(school.id)), payload);
    if (check.ok) {
      const loginCheck = canSchoolLogin(school);
      return {
        ok: false,
        blockedStatus: school.status,
        error: loginCheck.reason || 'Akun sekolah belum aktif.',
      };
    }
  }

  return {
    ok: false,
    error: 'QR Code Panitia tidak terdaftar atau belum aktif.',
  };
}
