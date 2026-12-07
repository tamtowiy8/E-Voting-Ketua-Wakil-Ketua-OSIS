import type {
  Candidate,
  ElectionSettings,
  MasterPlatformSettings,
  ProPackage,
  ProPaymentMethod,
  SchoolAccount,
  SchoolPlanTier,
  Voter,
} from '../types/evoting.ts';
import { DEFAULT_THEME, resolveTheme } from './theme.ts';

export const MAX_REGULER_DPT = 36;
export const MAX_REGULER_CANDIDATES = 2;
export const PRO_DEMO_DURATION_DAYS = 2;
export const PRO_DEMO_DURATION_MS = PRO_DEMO_DURATION_DAYS * 24 * 60 * 60 * 1000;
export const DEFAULT_APP_NAME = 'E-Voting OSIS Multi-Sekolah';
export const DEFAULT_APP_LOGO = '/assets/aistudio/LOGO_SMANSA_3D_d5e941c9.png';

export const DEFAULT_PRO_PACKAGES: ProPackage[] = [
  {
    id: 'pkg_pro_monthly',
    name: 'Paket Pro Bulanan',
    priceIdr: 49000,
    durationDays: 30,
    description:
      'Akses penuh seluruh fitur E-Voting OSIS selama 30 hari untuk satu periode pemilihan sekolah.',
    badgeText: 'Praktis',
    isActive: true,
    sortOrder: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'pkg_pro_semester',
    name: 'Paket Pro Semester',
    priceIdr: 99000,
    durationDays: 180,
    description:
      'Ideal untuk pelaksanaan Pemilu OSIS, MPK, serta pengarsipan laporan PDF dan kartu pemilih selama 6 bulan.',
    badgeText: 'Populer',
    isActive: true,
    sortOrder: 2,
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'pkg_pro_annual',
    name: 'Paket Pro Tahunan',
    priceIdr: 149000,
    durationDays: 365,
    description:
      'Akses penuh selama 1 tahun ajaran termasuk kustomisasi tema, font, animasi latar, QR login, dan DPTb.',
    badgeText: 'Hemat',
    isActive: true,
    sortOrder: 3,
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

export const DEFAULT_PAYMENT_METHODS: ProPaymentMethod[] = [
  {
    id: 'pm_bank_bri',
    type: 'BANK',
    providerName: 'Bank BRI',
    accountNumber: '0123-01-004567-50-8',
    accountHolder: 'Panitia Pusat E-Voting OSIS',
    instructions:
      'Transfer sesuai nominal paket melalui ATM, BRImo, atau Internet Banking lalu unggah bukti transaksi.',
    isActive: true,
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'pm_ewallet_dana',
    type: 'EWALLET',
    providerName: 'DANA / OVO / GoPay',
    accountNumber: '082288418531',
    accountHolder: 'Tamtowi Yahya (Master Admin)',
    instructions:
      'Kirim saldo sesuai nominal paket ke nomor E-Wallet tertera dan lampirkan tangkapan layar bukti pembayaran.',
    isActive: true,
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

export interface SchoolEntitlements {
  tier: SchoolPlanTier;
  isPro: boolean;
  isDemo: boolean;
  maxStudentDpt: number;
  maxCandidates: number;
  canUseDptb: boolean;
  canDownloadPdf: boolean;
  canUseLiveMonitor: boolean;
  canPrintVoterCards: boolean;
  canUseQrLogin: boolean;
  canEditSchoolIdentity: boolean;
  canCustomizeTheme: boolean;
  expiresAtMs: number | null;
  remainingMs: number;
}

export function getSchoolEffectivePlanTier(
  school?: Pick<SchoolAccount, 'planTier' | 'proExpiresAt'> | null,
  nowMs: number = Date.now()
): SchoolPlanTier {
  if (!school) return 'REGULER';
  const rawTier: SchoolPlanTier =
    school.planTier === 'PRO' || school.planTier === 'PRO_DEMO' ? school.planTier : 'REGULER';
  if (rawTier === 'REGULER') return 'REGULER';

  if (school.proExpiresAt) {
    const expiresMs = Date.parse(school.proExpiresAt);
    if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
      return 'REGULER';
    }
  }
  return rawTier;
}

export function isSchoolProActive(
  school?: Pick<SchoolAccount, 'planTier' | 'proExpiresAt'> | null,
  nowMs: number = Date.now()
): boolean {
  const tier = getSchoolEffectivePlanTier(school, nowMs);
  return tier === 'PRO' || tier === 'PRO_DEMO';
}

export function getSchoolEntitlements(
  school?: Pick<SchoolAccount, 'planTier' | 'proExpiresAt'> | null,
  nowMs: number = Date.now()
): SchoolEntitlements {
  const tier = getSchoolEffectivePlanTier(school, nowMs);
  const isPro = tier === 'PRO' || tier === 'PRO_DEMO';
  const isDemo = tier === 'PRO_DEMO';
  const rawExpires = school?.proExpiresAt ? Date.parse(school.proExpiresAt) : NaN;
  const expiresAtMs = isPro && Number.isFinite(rawExpires) ? rawExpires : null;
  const remainingMs = expiresAtMs !== null ? Math.max(0, expiresAtMs - nowMs) : 0;

  if (isPro) {
    return {
      tier,
      isPro: true,
      isDemo,
      maxStudentDpt: Number.POSITIVE_INFINITY,
      maxCandidates: Number.POSITIVE_INFINITY,
      canUseDptb: true,
      canDownloadPdf: true,
      canUseLiveMonitor: true,
      canPrintVoterCards: true,
      canUseQrLogin: true,
      canEditSchoolIdentity: true,
      canCustomizeTheme: true,
      expiresAtMs,
      remainingMs,
    };
  }

  return {
    tier: 'REGULER',
    isPro: false,
    isDemo: false,
    maxStudentDpt: MAX_REGULER_DPT,
    maxCandidates: MAX_REGULER_CANDIDATES,
    canUseDptb: false,
    canDownloadPdf: false,
    canUseLiveMonitor: false,
    canPrintVoterCards: false,
    canUseQrLogin: false,
    canEditSchoolIdentity: false,
    canCustomizeTheme: false,
    expiresAtMs: null,
    remainingMs: 0,
  };
}

export function shouldPromptProDemo(
  school?: Pick<
    SchoolAccount,
    'status' | 'planTier' | 'proDemoClaimed' | 'proDemoPromptDismissed' | 'proExpiresAt'
  > | null,
  nowMs: number = Date.now()
): boolean {
  if (!school) return false;
  if (school.status !== 'verified') return false;
  if (isSchoolProActive(school, nowMs)) return false;
  if (school.proDemoClaimed) return false;
  if (school.proDemoPromptDismissed) return false;
  return true;
}

export function activateProDemoInSchool(
  school: SchoolAccount,
  nowMs: number = Date.now()
): SchoolAccount {
  const startedIso = new Date(nowMs).toISOString();
  const expiresIso = new Date(nowMs + PRO_DEMO_DURATION_MS).toISOString();
  return {
    ...school,
    planTier: 'PRO_DEMO',
    proDemoClaimed: true,
    proDemoPromptDismissed: true,
    proStartedAt: startedIso,
    proExpiresAt: expiresIso,
    activePackageId: 'demo_2_days',
    activePackageName: 'Demo Gratis Mode Pro (2 Hari)',
    proUpdatedAt: startedIso,
    updatedAt: startedIso,
  };
}

export function dismissProDemoInSchool(
  school: SchoolAccount,
  nowMs: number = Date.now()
): SchoolAccount {
  const nowIso = new Date(nowMs).toISOString();
  return {
    ...school,
    planTier: getSchoolEffectivePlanTier(school, nowMs),
    proDemoPromptDismissed: true,
    proUpdatedAt: nowIso,
    updatedAt: nowIso,
  };
}

export function activatePaidProInSchool(
  school: SchoolAccount,
  params: {
    packageId: string;
    packageName: string;
    durationDays: number;
    receiptCode: string;
  },
  nowMs: number = Date.now()
): SchoolAccount {
  const safeDays = Math.max(1, Math.round(params.durationDays || 30));
  const currentExpiresMs = school.proExpiresAt ? Date.parse(school.proExpiresAt) : NaN;
  const baseMs =
    school.planTier === 'PRO' && Number.isFinite(currentExpiresMs) && currentExpiresMs > nowMs
      ? currentExpiresMs
      : nowMs;
  const startedIso = new Date(nowMs).toISOString();
  const expiresIso = new Date(baseMs + safeDays * 24 * 60 * 60 * 1000).toISOString();

  return {
    ...school,
    planTier: 'PRO',
    proDemoClaimed: true,
    proDemoPromptDismissed: true,
    proStartedAt: school.planTier === 'PRO' && school.proStartedAt ? school.proStartedAt : startedIso,
    proExpiresAt: expiresIso,
    activePackageId: params.packageId,
    activePackageName: params.packageName,
    lastProReceiptCode: params.receiptCode,
    proUpdatedAt: startedIso,
    updatedAt: startedIso,
  };
}

export function getDefaultAppIdentity(masterSettings?: Partial<MasterPlatformSettings> | null): {
  appName: string;
  appLogoUrl: string;
} {
  const rawTitle = (masterSettings?.platformTitle || '').trim();
  const rawLogo = (masterSettings?.platformLogoUrl || '').trim();
  const safeLogo =
    rawLogo && rawLogo.length <= 250000 ? rawLogo : DEFAULT_APP_LOGO;
  return {
    appName: rawTitle || DEFAULT_APP_NAME,
    appLogoUrl: safeLogo,
  };
}

export function resolveEffectiveSchoolBranding(
  school: Pick<SchoolAccount, 'schoolName' | 'logoUrl' | 'planTier' | 'proExpiresAt'> | null | undefined,
  settings: Pick<ElectionSettings, 'schoolName' | 'logoUrl'> | null | undefined,
  masterSettings: Partial<MasterPlatformSettings> | null | undefined,
  nowMs: number = Date.now()
): {
  schoolName: string;
  logoUrl: string;
  isLockedToDefault: boolean;
} {
  const entitlements = getSchoolEntitlements(school, nowMs);
  const defaults = getDefaultAppIdentity(masterSettings);

  if (!entitlements.canEditSchoolIdentity) {
    return {
      schoolName: defaults.appName,
      logoUrl: defaults.appLogoUrl,
      isLockedToDefault: true,
    };
  }

  return {
    schoolName: (settings?.schoolName || school?.schoolName || defaults.appName).trim() || defaults.appName,
    logoUrl: (settings?.logoUrl || school?.logoUrl || defaults.appLogoUrl).trim() || defaults.appLogoUrl,
    isLockedToDefault: false,
  };
}

export function checkAndApplyProExpiration(
  school: SchoolAccount | null | undefined,
  settings: ElectionSettings,
  masterSettings?: Partial<MasterPlatformSettings> | null,
  nowMs: number = Date.now()
): {
  expired: boolean;
  nextSchool: SchoolAccount | null;
  nextSettings: ElectionSettings;
} {
  if (!school) {
    return { expired: false, nextSchool: null, nextSettings: settings };
  }

  const storedTier = school.planTier === 'PRO' || school.planTier === 'PRO_DEMO' ? school.planTier : 'REGULER';
  if (storedTier === 'REGULER') {
    return { expired: false, nextSchool: school, nextSettings: settings };
  }

  const expiresMs = school.proExpiresAt ? Date.parse(school.proExpiresAt) : NaN;
  if (!Number.isFinite(expiresMs) || expiresMs > nowMs) {
    return { expired: false, nextSchool: school, nextSettings: settings };
  }

  const nowIso = new Date(nowMs).toISOString();
  const defaults = getDefaultAppIdentity(masterSettings);

  const nextSchool: SchoolAccount = {
    ...school,
    planTier: 'REGULER',
    proExpiresAt: undefined,
    activePackageId: undefined,
    activePackageName: undefined,
    proUpdatedAt: nowIso,
    updatedAt: nowIso,
  };

  const nextSettings: ElectionSettings = {
    ...settings,
    schoolName: defaults.appName,
    logoUrl: defaults.appLogoUrl,
    voterLoginMode: 'NISN',
    theme: { ...DEFAULT_THEME },
  };

  return { expired: true, nextSchool, nextSettings };
}

export function enforceRegulerElectionSettings(
  incoming: ElectionSettings,
  entitlements: Pick<
    SchoolEntitlements,
    'canEditSchoolIdentity' | 'canUseQrLogin' | 'canCustomizeTheme'
  >,
  masterSettings?: Partial<MasterPlatformSettings> | null
): ElectionSettings {
  const defaults = getDefaultAppIdentity(masterSettings);
  return {
    ...incoming,
    schoolName: entitlements.canEditSchoolIdentity ? incoming.schoolName : defaults.appName,
    logoUrl: entitlements.canEditSchoolIdentity ? incoming.logoUrl : defaults.appLogoUrl,
    voterLoginMode: entitlements.canUseQrLogin ? incoming.voterLoginMode || 'QR_CODE' : 'NISN',
    theme: entitlements.canCustomizeTheme ? resolveTheme(incoming.theme) : { ...DEFAULT_THEME },
  };
}

export function canAddStudentDpt(
  currentStudentCount: number,
  incomingAddCount: number,
  entitlements: Pick<SchoolEntitlements, 'isPro' | 'maxStudentDpt'>
): { ok: boolean; remaining: number; reason?: string } {
  if (entitlements.isPro || !Number.isFinite(entitlements.maxStudentDpt)) {
    return { ok: true, remaining: Number.POSITIVE_INFINITY };
  }
  const remaining = Math.max(0, entitlements.maxStudentDpt - currentStudentCount);
  if (currentStudentCount + incomingAddCount > entitlements.maxStudentDpt) {
    return {
      ok: false,
      remaining,
      reason: `Mode Reguler membatasi maksimal ${entitlements.maxStudentDpt} siswa DPT (setara 1 kelas). Sisa kuota saat ini: ${remaining} siswa. Upgrade ke Mode Pro untuk kapasitas tak terbatas.`,
    };
  }
  return { ok: true, remaining };
}

export function canAddCandidate(
  currentCandidateCount: number,
  entitlements: Pick<SchoolEntitlements, 'isPro' | 'maxCandidates'>
): { ok: boolean; reason?: string } {
  if (entitlements.isPro || !Number.isFinite(entitlements.maxCandidates)) {
    return { ok: true };
  }
  if (currentCandidateCount >= entitlements.maxCandidates) {
    return {
      ok: false,
      reason: `Mode Reguler membatasi maksimal ${entitlements.maxCandidates} Pasangan Calon. Upgrade ke Mode Pro untuk menambah lebih banyak paslon.`,
    };
  }
  return { ok: true };
}

export function validateVoterUpdateEntitlement(
  nextVoters: Voter[],
  school: SchoolAccount | null | undefined,
  isAdditionalVoterFn: (v: Pick<Voter, 'kelas'>) => boolean,
  nowMs: number = Date.now()
): { ok: true } | { ok: false; error: string } {
  const entitlements = getSchoolEntitlements(school, nowMs);
  if (entitlements.isPro) return { ok: true };

  const studentCount = nextVoters.filter((v) => !isAdditionalVoterFn(v)).length;
  const additionalCount = nextVoters.filter((v) => isAdditionalVoterFn(v)).length;

  if (additionalCount > 0 && !entitlements.canUseDptb) {
    return {
      ok: false,
      error: 'Manajemen DPTb (Guru & Tendik) hanya tersedia pada Mode Pro.',
    };
  }
  if (studentCount > entitlements.maxStudentDpt) {
    return {
      ok: false,
      error: `Mode Reguler membatasi maksimal ${entitlements.maxStudentDpt} siswa di Manajemen DPT.`,
    };
  }
  return { ok: true };
}

export function validateCandidateUpdateEntitlement(
  nextCandidates: Candidate[],
  school: SchoolAccount | null | undefined,
  nowMs: number = Date.now()
): { ok: true } | { ok: false; error: string } {
  const entitlements = getSchoolEntitlements(school, nowMs);
  if (entitlements.isPro) return { ok: true };
  if (nextCandidates.length > entitlements.maxCandidates) {
    return {
      ok: false,
      error: `Mode Reguler membatasi maksimal ${entitlements.maxCandidates} Pasangan Calon.`,
    };
  }
  return { ok: true };
}

export function formatCurrencyIdr(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : 0;
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(safe);
}

export function formatRemainingDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'Berakhir';
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    return `${days} hari ${hours} jam`;
  }
  if (hours > 0) {
    return `${hours} jam ${minutes} menit`;
  }
  return `${Math.max(1, minutes)} menit`;
}
