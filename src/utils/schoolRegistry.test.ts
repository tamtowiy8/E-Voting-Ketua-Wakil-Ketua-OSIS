import assert from 'node:assert/strict';
import test from 'node:test';
import type { AdminUser, SchoolAccount } from '../types/evoting.ts';
import { encodeAdminQrPayload, getAllowedAdminTabs, resetElectionData } from './electionLogic.ts';
import {
  CANONICAL_DEFAULT_SCHOOL_ID,
  canSchoolLogin,
  createInitialSchoolDatabase,
  createMasterAdminSessionUser,
  createPasswordHash,
  DEFAULT_SCHOOL_RECORD,
  filterPanitiaForSchoolAdmin,
  formatAdminRoleLabel,
  MASTER_ADMIN_EMAIL,
  MAX_PLATFORM_LOGO_LENGTH,
  mergeSchoolRegistries,
  resolvePlatformLogoUrl,
  resolveSchoolLoginAcrossWorkspaces,
  resolveSchoolQrLoginAcrossWorkspaces,
  transitionSchoolStatus,
  validateAndBuildSchoolRegistration,
  verifyPasswordCredential,
  verifySchoolPanelPassword,
} from './schoolRegistry.ts';

test('createPasswordHash dan verifyPasswordCredential memverifikasi hash sha256$ & menolak sandi salah', () => {
  const hash = createPasswordHash('RahasiaSekolah99!', 'saltfixed');
  assert.ok(hash.startsWith('sha256$saltfixed$'));
  assert.equal(verifyPasswordCredential('RahasiaSekolah99!', hash), true);
  assert.equal(verifyPasswordCredential('SandiSalah!', hash), false);
  assert.equal(verifyPasswordCredential('Smansakabun123!', DEFAULT_SCHOOL_RECORD.adminPasswordHash || ''), true);
  // Legacy plaintext fallback compatibility
  assert.equal(verifyPasswordCredential('legacy123', 'legacy123'), true);
  assert.equal(verifyPasswordCredential('wrong', 'legacy123'), false);
});

test('validateAndBuildSchoolRegistration membuat akun berstatus pending & menolak duplikat', () => {
  const res = validateAndBuildSchoolRegistration(
    {
      schoolName: 'SMA Negeri 2 Pekanbaru',
      npsn: '10404002',
      city: 'Kota Pekanbaru',
      contactPerson: 'Budi Santoso, S.Pd.',
      adminUsername: 'sman2pku',
      password: 'Password2026!',
      confirmPassword: 'Password2026!',
      whatsappNumber: '081234567890',
    },
    [DEFAULT_SCHOOL_RECORD]
  );

  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.equal(res.school.status, 'pending');
  assert.equal(res.school.adminUsername, 'sman2pku');
  assert.ok(res.school.adminPasswordHash?.startsWith('sha256$'));
  assert.equal(verifyPasswordCredential('Password2026!', res.school.adminPasswordHash || ''), true);
  assert.equal(res.initialAdmin.role, 'SUPERADMIN');
  assert.equal(res.initialAdmin.schoolId, res.school.id);

  // Mismatch confirmPassword
  const mismatch = validateAndBuildSchoolRegistration(
    {
      schoolName: 'SMA Negeri 3 Pekanbaru',
      npsn: '10404003',
      city: 'Kota Pekanbaru',
      contactPerson: 'Siti',
      adminUsername: 'sman3pku',
      password: 'Password2026!',
      confirmPassword: 'DifferentPassword!',
    },
    [DEFAULT_SCHOOL_RECORD, res.school]
  );
  assert.equal(mismatch.ok, false);

  // Duplicate NPSN guard
  const dupNpsn = validateAndBuildSchoolRegistration(
    {
      schoolName: 'SMA Lain',
      npsn: '10404002',
      city: 'Kota Pekanbaru',
      contactPerson: 'Siti',
      adminUsername: 'smalain',
      password: 'Password2026!',
      confirmPassword: 'Password2026!',
    },
    [DEFAULT_SCHOOL_RECORD, res.school]
  );
  assert.equal(dupNpsn.ok, false);

  // Duplicate adminUsername guard (case-insensitive)
  const dupUsername = validateAndBuildSchoolRegistration(
    {
      schoolName: 'SMA Berbeda',
      npsn: '10409876',
      city: 'Kota Pekanbaru',
      contactPerson: 'Siti',
      adminUsername: 'SMAN2PKU',
      password: 'Password2026!',
      confirmPassword: 'Password2026!',
    },
    [DEFAULT_SCHOOL_RECORD, res.school]
  );
  assert.equal(dupUsername.ok, false);
});

test('canSchoolLogin menolak pending/rejected/suspended dan hanya mengizinkan verified', () => {
  const reg = validateAndBuildSchoolRegistration(
    {
      schoolName: 'MAN 1 Model',
      npsn: '10409999',
      city: 'Pekanbaru',
      contactPerson: 'Ahmad',
      adminUsername: 'man1pku',
      password: 'Password2026!',
      confirmPassword: 'Password2026!',
    },
    [DEFAULT_SCHOOL_RECORD]
  );
  assert.equal(reg.ok, true);
  if (!reg.ok) return;

  assert.equal(canSchoolLogin(reg.school).ok, false);

  const rejected = transitionSchoolStatus(reg.school, 'rejected', MASTER_ADMIN_EMAIL, 'Data NPSN tidak valid');
  const rejCheck = canSchoolLogin(rejected);
  assert.equal(rejCheck.ok, false);
  assert.match(rejCheck.reason || '', /ditolak/i);

  const suspended = transitionSchoolStatus(reg.school, 'suspended', MASTER_ADMIN_EMAIL, 'Evaluasi');
  assert.equal(canSchoolLogin(suspended).ok, false);

  const verified = transitionSchoolStatus(reg.school, 'verified', MASTER_ADMIN_EMAIL);
  assert.equal(canSchoolLogin(verified).ok, true);
});

test('filterPanitiaForSchoolAdmin selalu mengecualikan akun Master Admin', () => {
  const schoolAdmin: AdminUser = {
    id: 'adm_school',
    username: 'panitia1',
    password: 'hash',
    fullName: 'Panitia Sekolah',
    role: 'ADMIN',
    schoolId: 'sch_test',
    createdAt: new Date().toISOString(),
  };
  const masterSession = createMasterAdminSessionUser(MASTER_ADMIN_EMAIL, 'Master');
  const stealthMasterByEmail: AdminUser = {
    id: 'adm_stealth',
    username: 'stealth',
    password: 'hash',
    fullName: 'Stealth',
    role: 'SUPERADMIN',
    email: MASTER_ADMIN_EMAIL,
    createdAt: new Date().toISOString(),
  };

  const filtered = filterPanitiaForSchoolAdmin([
    schoolAdmin,
    masterSession,
    stealthMasterByEmail,
  ]);
  assert.deepEqual(
    filtered.map((a) => a.id),
    ['adm_school']
  );
});

test('Isolasi data antar-sekolah & reset pemilihan tidak memengaruhi sekolah lain', () => {
  const kabunDb = createInitialSchoolDatabase(DEFAULT_SCHOOL_RECORD);
  assert.equal(kabunDb.schoolId, CANONICAL_DEFAULT_SCHOOL_ID);
  assert.ok(kabunDb.candidates.length > 0);

  const reg = validateAndBuildSchoolRegistration(
    {
      schoolName: 'SMK Negeri 5 Dumai',
      npsn: '10405005',
      city: 'Kota Dumai',
      contactPerson: 'Hendra',
      adminUsername: 'smkn5dumai',
      password: 'Password2026!',
      confirmPassword: 'Password2026!',
    },
    [DEFAULT_SCHOOL_RECORD]
  );
  assert.equal(reg.ok, true);
  if (!reg.ok) return;

  const verifiedSchoolB: SchoolAccount = transitionSchoolStatus(
    reg.school,
    'verified',
    MASTER_ADMIN_EMAIL
  );
  const schoolBDb = createInitialSchoolDatabase(verifiedSchoolB, reg.initialAdmin);
  assert.equal(schoolBDb.schoolId, verifiedSchoolB.id);
  assert.equal(schoolBDb.voters.length, 0);
  assert.equal(schoolBDb.candidates.length, 0);

  const populatedB = {
    ...schoolBDb,
    candidates: [
      {
        id: 'cand_b_1',
        nomorUrut: 1,
        ketuaName: 'Calon B',
        ketuaClass: 'XI-1',
        wakilName: 'Wakil B',
        wakilClass: 'X-2',
        vision: 'Visi',
        missions: ['Misi'],
        photoUrl: '',
        accentColor: '#2563eb',
        votes: 12,
      },
    ],
    voters: [
      {
        id: 'vot_b_1',
        nis: '998877',
        token: '998877',
        name: 'Siswa B',
        kelas: 'XI-1',
        grade: 'XI' as const,
        hasVoted: true,
        votedAt: new Date().toISOString(),
        votedCandidateId: 'cand_b_1',
      },
    ],
  };

  const resetB = resetElectionData(populatedB, reg.initialAdmin);
  assert.equal(resetB.schoolId, verifiedSchoolB.id);
  assert.equal(resetB.candidates[0].votes, 0);
  assert.equal(resetB.voters[0].hasVoted, false);

  // Kabun remains completely untouched
  assert.equal(kabunDb.schoolId, CANONICAL_DEFAULT_SCHOOL_ID);
  assert.notEqual(kabunDb.settings.schoolName, resetB.settings.schoolName);
  assert.equal(kabunDb.candidates.length > 1, true);
});

test('Pemisahan tab Admin Sekolah vs Panitia vs Master Admin sesuai spesifikasi RBAC', () => {
  assert.deepEqual(getAllowedAdminTabs('SUPERADMIN'), [
    'overview',
    'dpt',
    'candidates',
    'staff',
    'settings',
    'school_pro',
    'school_chat',
  ]);
  assert.deepEqual(getAllowedAdminTabs('ADMIN'), ['overview', 'dpt']);
  assert.deepEqual(getAllowedAdminTabs('MASTER_ADMIN'), [
    'master_dashboard',
    'master_schools',
    'master_pro',
    'master_complaints',
    'master_settings',
    'sheets',
    'gas',
    'audit',
  ]);
});

test('resolveSchoolLoginAcrossWorkspaces dan resolveSchoolQrLoginAcrossWorkspaces menyelesaikan sekolah otomatis tanpa dropdown', () => {
  const regVerified = validateAndBuildSchoolRegistration(
    {
      schoolName: 'SMA Negeri 7 Pekanbaru',
      npsn: '10407777',
      city: 'Pekanbaru',
      contactPerson: 'Rudi',
      adminUsername: 'sman7pku',
      password: 'SecretSchool7!',
      confirmPassword: 'SecretSchool7!',
    },
    [DEFAULT_SCHOOL_RECORD]
  );
  assert.equal(regVerified.ok, true);
  if (!regVerified.ok) return;
  const schoolB = transitionSchoolStatus(regVerified.school, 'verified', MASTER_ADMIN_EMAIL);

  const regPending = validateAndBuildSchoolRegistration(
    {
      schoolName: 'SMA Pending Baru',
      npsn: '10408888',
      city: 'Pekanbaru',
      contactPerson: 'Dina',
      adminUsername: 'smapending',
      password: 'PendingPassword!',
      confirmPassword: 'PendingPassword!',
    },
    [DEFAULT_SCHOOL_RECORD, schoolB]
  );
  assert.equal(regPending.ok, true);
  if (!regPending.ok) return;

  const kabunDb = createInitialSchoolDatabase(DEFAULT_SCHOOL_RECORD);
  const schoolBDb = createInitialSchoolDatabase(schoolB, regVerified.initialAdmin);
  const pendingDb = createInitialSchoolDatabase(regPending.school, regPending.initialAdmin);

  const dbMap = new Map<string, AdminUser[]>([
    [DEFAULT_SCHOOL_RECORD.id, kabunDb.admins],
    [schoolB.id, schoolBDb.admins],
    [regPending.school.id, pendingDb.admins],
  ]);

  const loginB = resolveSchoolLoginAcrossWorkspaces(
    'sman7pku',
    'SecretSchool7!',
    [DEFAULT_SCHOOL_RECORD, schoolB, regPending.school],
    (sid) => dbMap.get(sid) || []
  );
  assert.equal(loginB.ok, true);
  if (loginB.ok) {
    assert.equal(loginB.school.id, schoolB.id);
    assert.equal(loginB.admin.username, 'sman7pku');
  }

  // Pending school matching exact credentials gets blockedStatus feedback
  const loginPending = resolveSchoolLoginAcrossWorkspaces(
    'smapending',
    'PendingPassword!',
    [DEFAULT_SCHOOL_RECORD, schoolB, regPending.school],
    (sid) => dbMap.get(sid) || []
  );
  assert.equal(loginPending.ok, false);
  if (!loginPending.ok) {
    assert.equal(loginPending.blockedStatus, 'pending');
  }

  // Unknown or wrong password returns neutral error without naming any school
  const loginWrong = resolveSchoolLoginAcrossWorkspaces(
    'smapending',
    'WrongPass',
    [DEFAULT_SCHOOL_RECORD, schoolB, regPending.school],
    (sid) => dbMap.get(sid) || []
  );
  assert.equal(loginWrong.ok, false);
  if (!loginWrong.ok) {
    assert.equal(loginWrong.blockedStatus, undefined);
    assert.equal(loginWrong.error, 'Username atau kata sandi tidak cocok.');
  }

  // QR cross-school resolution
  const qrPayloadB = encodeAdminQrPayload(regVerified.initialAdmin);
  const qrRes = resolveSchoolQrLoginAcrossWorkspaces(
    qrPayloadB,
    [DEFAULT_SCHOOL_RECORD, schoolB, regPending.school],
    (sid) => dbMap.get(sid) || []
  );
  assert.equal(qrRes.ok, true);
  if (qrRes.ok) {
    assert.equal(qrRes.school.id, schoolB.id);
  }
});

test('formatAdminRoleLabel memetakan SUPERADMIN -> Admin Sekolah dan ADMIN -> Panitia', () => {
  assert.equal(formatAdminRoleLabel('SUPERADMIN'), 'Admin Sekolah');
  assert.equal(formatAdminRoleLabel('ADMIN'), 'Panitia');
  assert.equal(formatAdminRoleLabel('MASTER_ADMIN'), 'Master Admin');
});

test('verifySchoolPanelPassword memverifikasi kata sandi Panel Admin untuk akun sekolah aktif maupun panitia', () => {
  const kabunDb = createInitialSchoolDatabase(DEFAULT_SCHOOL_RECORD);
  const superAdmin = kabunDb.admins.find((a) => a.role === 'SUPERADMIN')!;
  const panitiaAdmin = kabunDb.admins.find((a) => a.role === 'ADMIN');

  const okActive = verifySchoolPanelPassword(
    'Smansakabun123!',
    superAdmin,
    kabunDb.admins,
    DEFAULT_SCHOOL_RECORD
  );
  assert.equal(okActive.ok, true);
  if (okActive.ok) {
    assert.equal(okActive.matchedAdmin.id, superAdmin.id);
  }

  if (panitiaAdmin && !panitiaAdmin.password.startsWith('sha256$')) {
    const okPanitia = verifySchoolPanelPassword(
      panitiaAdmin.password,
      superAdmin,
      kabunDb.admins,
      DEFAULT_SCHOOL_RECORD
    );
    assert.equal(okPanitia.ok, true);
  }

  const wrongPass = verifySchoolPanelPassword(
    'SalahPassword123',
    superAdmin,
    kabunDb.admins,
    DEFAULT_SCHOOL_RECORD
  );
  assert.equal(wrongPass.ok, false);

  const emptyPass = verifySchoolPanelPassword(
    '',
    superAdmin,
    kabunDb.admins,
    DEFAULT_SCHOOL_RECORD
  );
  assert.equal(emptyPass.ok, false);
});

test('resolvePlatformLogoUrl memvalidasi logo aplikasi Master Admin & menjaga batas ukuran', () => {
  assert.equal(resolvePlatformLogoUrl(undefined), undefined);
  assert.equal(resolvePlatformLogoUrl({ platformLogoUrl: '' }), undefined);
  assert.equal(resolvePlatformLogoUrl({ platformLogoUrl: '   ' }), undefined);
  assert.equal(
    resolvePlatformLogoUrl({ platformLogoUrl: '  https://example.com/logo.png  ' }),
    'https://example.com/logo.png'
  );
  assert.equal(
    resolvePlatformLogoUrl({ platformLogoUrl: 'data:image/png;base64,abc123' }),
    'data:image/png;base64,abc123'
  );
  assert.equal(
    resolvePlatformLogoUrl({
      platformLogoUrl: `data:image/png;base64,${'a'.repeat(MAX_PLATFORM_LOGO_LENGTH + 1)}`,
    }),
    undefined
  );
});

test('Sekolah bawaan SMA Negeri 1 Kabun dapat dinonaktifkan dan tidak dimunculkan ulang oleh mergeSchoolRegistries', () => {
  const suspendedDefault = transitionSchoolStatus(
    DEFAULT_SCHOOL_RECORD,
    'suspended',
    MASTER_ADMIN_EMAIL,
    'Dinonaktifkan sementara oleh Master Admin.'
  );
  assert.equal(suspendedDefault.status, 'suspended');
  const loginCheck = canSchoolLogin(suspendedDefault);
  assert.equal(loginCheck.ok, false);
  assert.match(loginCheck.reason || '', /dinonaktifkan/i);

  const kabunDb = createInitialSchoolDatabase(DEFAULT_SCHOOL_RECORD);
  const crossLogin = resolveSchoolLoginAcrossWorkspaces(
    'smansakabun',
    'Smansakabun123!',
    [suspendedDefault],
    () => kabunDb.admins
  );
  assert.equal(crossLogin.ok, false);
  if (!crossLogin.ok) {
    assert.equal(crossLogin.blockedStatus, 'suspended');
  }

  // mergeSchoolRegistries preserves empty list without resurrecting osis_main
  assert.deepEqual(mergeSchoolRegistries([], []), []);
});
