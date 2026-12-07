import assert from 'node:assert/strict';
import test from 'node:test';
import type { ElectionSettings, MasterPlatformSettings, SchoolAccount } from '../types/evoting.ts';
import { isAdditionalVoter } from './electionLogic.ts';
import { DEFAULT_SCHOOL_RECORD, MASTER_ADMIN_EMAIL } from './schoolRegistry.ts';
import {
  activatePaidProInSchool,
  activateProDemoInSchool,
  canAddCandidate,
  canAddStudentDpt,
  checkAndApplyProExpiration,
  DEFAULT_APP_NAME,
  dismissProDemoInSchool,
  enforceRegulerElectionSettings,
  formatCurrencyIdr,
  getSchoolEffectivePlanTier,
  getSchoolEntitlements,
  MAX_REGULER_CANDIDATES,
  MAX_REGULER_DPT,
  PRO_DEMO_DURATION_MS,
  resolveEffectiveSchoolBranding,
  shouldPromptProDemo,
  validateCandidateUpdateEntitlement,
  validateVoterUpdateEntitlement,
} from './subscriptionLogic.ts';
import { DEFAULT_THEME } from './theme.ts';

function makeRegulerSchool(overrides: Partial<SchoolAccount> = {}): SchoolAccount {
  return {
    ...DEFAULT_SCHOOL_RECORD,
    id: 'sch_test_reg',
    schoolName: 'SMA Harapan Bangsa',
    npsn: '20201122',
    adminUsername: 'smaharapan',
    status: 'verified',
    planTier: 'REGULER',
    proDemoClaimed: false,
    proDemoPromptDismissed: false,
    proStartedAt: undefined,
    proExpiresAt: undefined,
    ...overrides,
  };
}

const BASE_MASTER: MasterPlatformSettings = {
  platformTitle: 'E-Voting OSIS Multi-Sekolah',
  platformLogoUrl: '',
  masterSignatureUrl: '',
  allowSelfRegistration: true,
  defaultAcademicYear: '2026/2027',
  theme: { ...DEFAULT_THEME },
  updatedBy: MASTER_ADMIN_EMAIL,
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const BASE_SETTINGS: ElectionSettings = {
  schoolName: 'SMA Harapan Bangsa',
  academicYear: '2026/2027',
  electionTitle: 'Pemilihan Ketua & Wakil Ketua OSIS',
  logoUrl: 'https://example.com/custom-school-logo.png',
  isBoothOpen: true,
  startTime: '2026-01-01T07:00',
  endTime: '2027-12-31T17:00',
  hideLiveResults: false,
  voterLoginMode: 'BOTH',
  theme: {
    presetId: 'emerald',
    primaryColor: '#064E3B',
    secondaryColor: '#047857',
    accentColor: '#D97706',
    surfaceMode: 'warm',
    fontFamily: 'outfit',
    backgroundAnimation: 'aurora',
  },
};

test('Mode Reguler membatasi 36 DPT siswa, 2 paslon, dan mengunci DPTb/PDF/Monitor/Kartu/QR/Identitas/Tema', () => {
  const school = makeRegulerSchool();
  const ent = getSchoolEntitlements(school);

  assert.equal(ent.tier, 'REGULER');
  assert.equal(ent.isPro, false);
  assert.equal(ent.maxStudentDpt, MAX_REGULER_DPT);
  assert.equal(ent.maxCandidates, MAX_REGULER_CANDIDATES);
  assert.equal(ent.canUseDptb, false);
  assert.equal(ent.canDownloadPdf, false);
  assert.equal(ent.canUseLiveMonitor, false);
  assert.equal(ent.canPrintVoterCards, false);
  assert.equal(ent.canUseQrLogin, false);
  assert.equal(ent.canEditSchoolIdentity, false);
  assert.equal(ent.canCustomizeTheme, false);

  assert.equal(canAddStudentDpt(35, 1, ent).ok, true);
  assert.equal(canAddStudentDpt(36, 1, ent).ok, false);
  assert.equal(canAddCandidate(1, ent).ok, true);
  assert.equal(canAddCandidate(2, ent).ok, false);
});

test('Mode Pro Demo 2 Hari aktif saat konfirmasi login pertama dan otomatis revert semua fitur Pro setelah 48 jam', () => {
  const t0 = Date.parse('2026-12-01T10:00:00.000Z');
  const regulerSchool = makeRegulerSchool();

  assert.equal(shouldPromptProDemo(regulerSchool, t0), true);

  // Decline prompt -> stays Reguler and never prompts again
  const declined = dismissProDemoInSchool(regulerSchool, t0);
  assert.equal(shouldPromptProDemo(declined, t0), false);
  assert.equal(getSchoolEffectivePlanTier(declined, t0), 'REGULER');

  // Claim 2-day Demo
  const demoSchool = activateProDemoInSchool(regulerSchool, t0);
  assert.equal(demoSchool.planTier, 'PRO_DEMO');
  assert.equal(demoSchool.proDemoClaimed, true);
  assert.equal(shouldPromptProDemo(demoSchool, t0), false);

  // Within 47 hours: all Pro features unlocked
  const tDuring = t0 + PRO_DEMO_DURATION_MS - 3600_000;
  const entDuring = getSchoolEntitlements(demoSchool, tDuring);
  assert.equal(entDuring.isPro, true);
  assert.equal(entDuring.isDemo, true);
  assert.equal(entDuring.canUseDptb, true);
  assert.equal(entDuring.canEditSchoolIdentity, true);
  assert.equal(entDuring.canCustomizeTheme, true);

  // Exactly at/after 48 hours: automatically expires and reverts settings to Reguler defaults
  const tExpired = t0 + PRO_DEMO_DURATION_MS + 1000;
  assert.equal(getSchoolEffectivePlanTier(demoSchool, tExpired), 'REGULER');

  const expResult = checkAndApplyProExpiration(demoSchool, BASE_SETTINGS, BASE_MASTER, tExpired);
  assert.equal(expResult.expired, true);
  assert.equal(expResult.nextSchool?.planTier, 'REGULER');
  assert.equal(expResult.nextSettings.voterLoginMode, 'NISN');
  assert.equal(expResult.nextSettings.schoolName, DEFAULT_APP_NAME);
  assert.equal(expResult.nextSettings.theme?.presetId, DEFAULT_THEME.presetId);
  assert.equal(expResult.nextSettings.theme?.fontFamily, DEFAULT_THEME.fontFamily);
  assert.equal(expResult.nextSettings.theme?.backgroundAnimation, 'none');
});

test('resolveEffectiveSchoolBranding menampilkan nama & logo default aplikasi saat Reguler dan kustom saat Pro', () => {
  const customMaster: MasterPlatformSettings = {
    ...BASE_MASTER,
    platformTitle: 'Platform OSIS Nusantara',
    platformLogoUrl: 'https://example.com/app-logo.png',
  };

  const regulerSchool = makeRegulerSchool();
  const regBrand = resolveEffectiveSchoolBranding(regulerSchool, BASE_SETTINGS, customMaster);
  assert.equal(regBrand.isLockedToDefault, true);
  assert.equal(regBrand.schoolName, 'Platform OSIS Nusantara');
  assert.equal(regBrand.logoUrl, 'https://example.com/app-logo.png');

  const proSchool = activatePaidProInSchool(regulerSchool, {
    packageId: 'pkg_pro_monthly',
    packageName: 'Paket Pro Bulanan',
    durationDays: 30,
    receiptCode: 'PRO-2026-ABCD',
  });
  const proBrand = resolveEffectiveSchoolBranding(proSchool, BASE_SETTINGS, customMaster);
  assert.equal(proBrand.isLockedToDefault, false);
  assert.equal(proBrand.schoolName, 'SMA Harapan Bangsa');
  assert.equal(proBrand.logoUrl, 'https://example.com/custom-school-logo.png');
});

test('enforceRegulerElectionSettings & validator server menolak pelanggaran kuota Mode Reguler', () => {
  const school = makeRegulerSchool();
  const ent = getSchoolEntitlements(school);

  const coerced = enforceRegulerElectionSettings(BASE_SETTINGS, ent, BASE_MASTER);
  assert.equal(coerced.voterLoginMode, 'NISN');
  assert.equal(coerced.schoolName, BASE_MASTER.platformTitle);
  assert.equal(coerced.theme?.backgroundAnimation, 'none');

  const dptbCheck = validateVoterUpdateEntitlement(
    [
      {
        id: 'guru_1',
        nis: 'NIP001',
        name: 'Pak Budi',
        kelas: 'Guru Matematika',
        grade: 'X',
        token: '112233',
        hasVoted: false,
      },
    ],
    school,
    isAdditionalVoter
  );
  assert.equal(dptbCheck.ok, false);

  const tooManyStudents = Array.from({ length: 37 }, (_, i) => ({
    id: `v_${i}`,
    nis: `2600${i}`,
    name: `Siswa ${i}`,
    kelas: 'X-1',
    grade: 'X' as const,
    token: '123456',
    hasVoted: false,
  }));
  assert.equal(validateVoterUpdateEntitlement(tooManyStudents, school, isAdditionalVoter).ok, false);
  assert.equal(
    validateVoterUpdateEntitlement(tooManyStudents.slice(0, 36), school, isAdditionalVoter).ok,
    true
  );

  const threeCands = [1, 2, 3].map((n) => ({
    id: `c_${n}`,
    nomorUrut: n,
    ketuaName: `Ketua ${n}`,
    ketuaClass: 'XI-1',
    wakilName: `Wakil ${n}`,
    wakilClass: 'X-1',
    photoUrl: '',
    vision: 'Visi',
    missions: ['Misi'],
    votes: 0,
    accentColor: '#059669',
  }));
  assert.equal(validateCandidateUpdateEntitlement(threeCands, school).ok, false);
  assert.equal(validateCandidateUpdateEntitlement(threeCands.slice(0, 2), school).ok, true);

  assert.match(formatCurrencyIdr(49000), /49\.000/);
});
