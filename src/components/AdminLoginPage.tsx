import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  MessageCircle,
  QrCode,
  ShieldCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { useFirebaseAuth } from '../context/FirebaseContext';
import type {
  AdminRole,
  AdminUser,
  DatabaseState,
  MasterPlatformSettings,
  SchoolAccount,
} from '../types/evoting';
import {
  addAuditLog,
  generateSixDigitToken,
  maskWhatsappNumber,
  normalizeWhatsappNumber,
} from '../utils/electionLogic';
import {
  createMasterAdminSessionUser,
  createPasswordHash,
  filterPanitiaForSchoolAdmin,
  formatAdminRoleLabel,
  isMasterAdminEmail,
  MASTER_ADMIN_EMAIL,
  mergeSchoolRegistries,
  resolvePlatformLogoUrl,
  resolveSchoolLoginAcrossWorkspaces,
  resolveSchoolQrLoginAcrossWorkspaces,
  validateAndBuildSchoolRegistration,
} from '../utils/schoolRegistry';
import {
  fetchCloudRelayPlatform,
  fetchCloudRelayWorkspace,
} from '../services/firebaseClient';
import {
  apiAdminQrLogin,
  apiRequestForgotPassword,
  apiResetForgotPassword,
  apiSchoolLogin,
  hasExpressBackend,
  loadDatabase,
  loadSchoolsRegistry,
  probeServerBackend,
  saveDatabase,
  saveSchoolsRegistry,
} from '../utils/storage';
import { unlockSpeechAndAudio } from '../utils/voiceNarrator';
import { AnimatedBackground } from './AnimatedBackground';
import { VoterQrScanner } from './VoterQrScanner';

export type AdminLoginInitialMode = 'LOGIN' | 'REGISTER';

interface AdminLoginPageProps {
  schools: SchoolAccount[];
  masterSettings: MasterPlatformSettings;
  initialMode?: AdminLoginInitialMode;
  onRegisterSchool: (school: SchoolAccount, initialAdmin: AdminUser) => Promise<void> | void;
  onAdminLogin: (admin: AdminUser, targetSchoolId?: string) => void;
  onDbUpdatedForSchool: (schoolId: string, nextDb: DatabaseState) => void;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

interface ForgotChallenge {
  schoolId: string;
  maskedWhatsapp: string;
  waUrl: string;
  otpPreview: string;
  adminFullName: string;
  role: AdminRole;
  offlineAdminId?: string;
}

export function AdminLoginPage({
  schools,
  masterSettings,
  initialMode = 'LOGIN',
  onRegisterSchool,
  onAdminLogin,
  onDbUpdatedForSchool,
  onNotify,
}: AdminLoginPageProps) {
  const { signInWithGoogle, signOutGoogle, isSigningIn } = useFirebaseAuth();

  const [isRegisterMode, setIsRegisterMode] = useState(initialMode === 'REGISTER');
  const [loginMethod, setLoginMethod] = useState<'PASSWORD' | 'QR_CODE'>('PASSWORD');

  useEffect(() => {
    setIsRegisterMode(initialMode === 'REGISTER');
  }, [initialMode]);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [platformLogoError, setPlatformLogoError] = useState(false);

  const platformLogoUrl = resolvePlatformLogoUrl(masterSettings);

  useEffect(() => {
    setPlatformLogoError(false);
  }, [platformLogoUrl]);

  // School registration form state
  const [regSchoolName, setRegSchoolName] = useState('');
  const [regNpsn, setRegNpsn] = useState('');
  const [regCity, setRegCity] = useState('');
  const [regAcademicYear, setRegAcademicYear] = useState(
    masterSettings.defaultAcademicYear || '2026/2027'
  );
  const [regContactPerson, setRegContactPerson] = useState('');
  const [regWhatsapp, setRegWhatsapp] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [showRegConfirmPassword, setShowRegConfirmPassword] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);
  const [regSubmitting, setRegSubmitting] = useState(false);
  const [submittedSchool, setSubmittedSchool] = useState<SchoolAccount | null>(null);

  // Lupa Kata Sandi via WhatsApp state
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotStep, setForgotStep] = useState<'REQUEST' | 'VERIFY'>('REQUEST');
  const [forgotUsername, setForgotUsername] = useState('');
  const [forgotWhatsapp, setForgotWhatsapp] = useState('');
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [showForgotConfirmPassword, setShowForgotConfirmPassword] = useState(false);
  const [forgotError, setForgotError] = useState<string | null>(null);
  const [forgotLoading, setForgotLoading] = useState(false);
  const [challenge, setChallenge] = useState<ForgotChallenge | null>(null);

  const syncRelayWorkspacesForAuth = async (
    currentSchools: SchoolAccount[],
    usernameHint?: string
  ): Promise<SchoolAccount[]> => {
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (!isOnline || hasExpressBackend()) return currentSchools;

    const hasServer = await probeServerBackend();
    if (hasServer) return currentSchools;

    let effectiveSchools = currentSchools;
    try {
      const relayPlatform = await fetchCloudRelayPlatform();
      if (relayPlatform && relayPlatform.schools.length > 0) {
        effectiveSchools = saveSchoolsRegistry(
          mergeSchoolRegistries(loadSchoolsRegistry(), relayPlatform.schools)
        );
      }
    } catch {
      // Fall back to existing schools list if platform fetch fails
    }

    const cleanHint = usernameHint?.trim().toLowerCase() || '';
    const prioritized = [...effectiveSchools].sort((a, b) => {
      if (cleanHint) {
        const aHit = a.adminUsername.trim().toLowerCase() === cleanHint ? 0 : 1;
        const bHit = b.adminUsername.trim().toLowerCase() === cleanHint ? 0 : 1;
        if (aHit !== bHit) return aHit - bHit;
      }
      if (a.status === 'verified' && b.status !== 'verified') return -1;
      if (b.status === 'verified' && a.status !== 'verified') return 1;
      return 0;
    });

    await Promise.all(
      prioritized.slice(0, 20).map(async (school) => {
        try {
          const relayWs = await fetchCloudRelayWorkspace(school.id);
          if (!relayWs) return;
          saveDatabase(
            {
              schoolId: school.id,
              settings: relayWs.settings,
              admins: relayWs.admins,
              candidates: relayWs.candidates,
              voters: relayWs.voters,
              auditLogs: relayWs.auditLogs,
              lastUpdated: relayWs.updatedAtMs || Date.now(),
            },
            true,
            school.id
          );
        } catch {
          // Ignore single-school relay fetch errors and continue matching
        }
      })
    );

    return effectiveSchools;
  };

  const handleSchoolSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoggingIn) return;
    unlockSpeechAndAudio();
    setAuthError(null);

    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      const msg = 'Masukkan username dan kata sandi akun.';
      setAuthError(msg);
      onNotify('error', 'Data Belum Lengkap', msg);
      return;
    }

    setIsLoggingIn(true);
    try {
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;

      // 1. Try Express / Cloud SQL multi-school login (silently resolves school on server)
      if (isOnline) {
        const serverRes = await apiSchoolLogin(trimmedUser, password);
        if (serverRes) {
          if (serverRes.ok && serverRes.admin) {
            const targetSchoolId = serverRes.school?.id || serverRes.admin.schoolId;
            if (serverRes.school) {
              saveSchoolsRegistry(mergeSchoolRegistries(loadSchoolsRegistry(), [serverRes.school]));
            }
            if (serverRes.db && targetSchoolId) {
              saveDatabase(serverRes.db, true, targetSchoolId);
            }
            onNotify(
              'success',
              'Login Berhasil',
              `Selamat datang, ${serverRes.admin.fullName}.`
            );
            onAdminLogin(serverRes.admin, targetSchoolId);
            return;
          }
          if (serverRes.error && /menunggu verifikasi|ditolak|dinonaktifkan/i.test(serverRes.error)) {
            setAuthError(serverRes.error);
            onNotify('error', 'Akun Belum Aktif', serverRes.error);
            return;
          }
        }
      }

      // 2. When Cloud SQL is unconfigured (Netlify Relay mode), hydrate latest shared school workspaces first
      const effectiveSchools = await syncRelayWorkspacesForAuth(schools, trimmedUser);

      // 3. Check local / relay-synced registered schools silently (never expose unregistered/other schools)
      const localResolution = resolveSchoolLoginAcrossWorkspaces(
        trimmedUser,
        password,
        effectiveSchools,
        (schoolId) => loadDatabase(schoolId).admins
      );
      if (localResolution.ok) {
        onNotify(
          'success',
          'Login Berhasil',
          `Selamat datang, ${localResolution.admin.fullName}.`
        );
        onAdminLogin(localResolution.admin, localResolution.school.id);
        return;
      }
      if (localResolution.blockedStatus) {
        setAuthError(localResolution.error);
        onNotify('error', 'Akun Belum Aktif', localResolution.error);
        return;
      }

      const msg = 'Username atau kata sandi tidak cocok.';
      setAuthError(msg);
      onNotify('error', 'Login Gagal', msg);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleQrScan = async (rawPayload: string) => {
    if (isLoggingIn) return;
    unlockSpeechAndAudio();
    setAuthError(null);
    setIsLoggingIn(true);
    try {
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;

      if (isOnline) {
        const serverRes = await apiAdminQrLogin(rawPayload);
        if (serverRes) {
          if (serverRes.ok && serverRes.admin) {
            const targetSchoolId =
              serverRes.schoolId || serverRes.school?.id || serverRes.admin.schoolId;
            if (serverRes.db && targetSchoolId) {
              saveDatabase(serverRes.db, true, targetSchoolId);
            }
            onNotify(
              'success',
              'Login QR Berhasil',
              `Selamat datang, ${serverRes.admin.fullName}.`
            );
            onAdminLogin(serverRes.admin, targetSchoolId);
            return;
          }
          if (serverRes.error && /menunggu verifikasi|ditolak|dinonaktifkan/i.test(serverRes.error)) {
            setAuthError(serverRes.error);
            onNotify('error', 'Akun Belum Aktif', serverRes.error);
            return;
          }
        }
      }

      const effectiveSchools = await syncRelayWorkspacesForAuth(schools);

      const localResolution = resolveSchoolQrLoginAcrossWorkspaces(
        rawPayload,
        effectiveSchools,
        (schoolId) => loadDatabase(schoolId).admins
      );
      if (localResolution.ok) {
        onNotify(
          'success',
          'Login QR Berhasil',
          `Selamat datang, ${localResolution.admin.fullName}.`
        );
        onAdminLogin(localResolution.admin, localResolution.school.id);
        return;
      }
      if (localResolution.blockedStatus) {
        setAuthError(localResolution.error);
        onNotify('error', 'Akun Belum Aktif', localResolution.error);
        return;
      }

      const msg = localResolution.error || 'QR Code Panitia tidak terdaftar.';
      setAuthError(msg);
      onNotify('error', 'Login QR Gagal', msg);
    } finally {
      setIsLoggingIn(false);
    }
  };

  // Confidential Google Login (no loginHint & no "Master Admin" text shown to visitors)
  const handleGoogleLogin = async () => {
    if (isLoggingIn || isSigningIn) return;
    unlockSpeechAndAudio();
    setAuthError(null);
    setIsLoggingIn(true);
    try {
      const result = await signInWithGoogle();
      const allowed = isMasterAdminEmail(result.user.email);

      if (!allowed) {
        await signOutGoogle();
        const emailLabel = result.user.email || 'akun ini';
        const msg = `Akun Google (${emailLabel}) tidak terdaftar pada sistem.`;
        setAuthError(msg);
        onNotify('error', 'Login Google Ditolak', msg);
        return;
      }

      const masterUser = createMasterAdminSessionUser(
        result.user.email || MASTER_ADMIN_EMAIL,
        result.user.displayName
      );
      onNotify('success', 'Login Berhasil', `Selamat datang, ${masterUser.fullName}.`);
      onAdminLogin(masterUser);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Gagal masuk menggunakan akun Google.';
      setAuthError(msg);
      onNotify('error', 'Login Google Gagal', msg);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleRegisterSchoolSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (regSubmitting) return;
    setRegError(null);

    if (!masterSettings.allowSelfRegistration) {
      const msg = 'Pendaftaran akun sekolah baru sedang ditutup sementara oleh pengelola sistem.';
      setRegError(msg);
      onNotify('error', 'Pendaftaran Ditutup', msg);
      return;
    }

    const validation = validateAndBuildSchoolRegistration(
      {
        schoolName: regSchoolName,
        npsn: regNpsn,
        city: regCity,
        academicYear: regAcademicYear,
        contactPerson: regContactPerson,
        whatsappNumber: regWhatsapp,
        adminUsername: regUsername,
        password: regPassword,
        confirmPassword: regConfirmPassword,
      },
      schools
    );

    if (!validation.ok) {
      setRegError(validation.error);
      onNotify('error', 'Pendaftaran Belum Valid', validation.error);
      return;
    }

    setRegSubmitting(true);
    try {
      await onRegisterSchool(validation.school, validation.initialAdmin);
      setSubmittedSchool(validation.school);
      setRegSchoolName('');
      setRegNpsn('');
      setRegCity('');
      setRegContactPerson('');
      setRegWhatsapp('');
      setRegUsername('');
      setRegPassword('');
      setRegConfirmPassword('');
      setShowRegPassword(false);
      setShowRegConfirmPassword(false);
      onNotify(
        'success',
        'Pendaftaran Akun Terkirim',
        `Akun @${validation.school.adminUsername} menunggu verifikasi sebelum digunakan.`
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Gagal mengirim pendaftaran akun sekolah.';
      setRegError(msg);
      onNotify('error', 'Pendaftaran Gagal', msg);
    } finally {
      setRegSubmitting(false);
    }
  };

  const openForgotModal = () => {
    setForgotUsername(username.trim());
    setForgotWhatsapp('');
    setForgotOtp('');
    setForgotNewPassword('');
    setForgotConfirmPassword('');
    setShowForgotPassword(false);
    setShowForgotConfirmPassword(false);
    setForgotError(null);
    setChallenge(null);
    setForgotStep('REQUEST');
    setForgotOpen(true);
  };

  const handleRequestForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (forgotLoading) return;
    setForgotError(null);

    const u = forgotUsername.trim();
    const waNorm = normalizeWhatsappNumber(forgotWhatsapp);
    if (!u || !waNorm) {
      setForgotError('Masukkan username dan nomor WhatsApp yang terdaftar.');
      return;
    }

    setForgotLoading(true);
    const serverRes = await apiRequestForgotPassword(u, forgotWhatsapp);

    if (serverRes) {
      setForgotLoading(false);
      if (!serverRes.ok || !serverRes.waUrl || !serverRes.maskedWhatsapp || !serverRes.schoolId) {
        setForgotError(serverRes.error || 'Gagal memverifikasi nomor WhatsApp.');
        return;
      }
      if (serverRes.db) {
        onDbUpdatedForSchool(serverRes.schoolId, serverRes.db);
      }
      setChallenge({
        schoolId: serverRes.schoolId,
        maskedWhatsapp: serverRes.maskedWhatsapp,
        waUrl: serverRes.waUrl,
        otpPreview: serverRes.otpPreview || '',
        adminFullName: serverRes.adminFullName || u,
        role: serverRes.role || 'ADMIN',
      });
      setForgotStep('VERIFY');
      onNotify(
        'success',
        'Konfirmasi WhatsApp Dibuat',
        `Kode konfirmasi dikirim ke WhatsApp ${serverRes.maskedWhatsapp}.`
      );
      return;
    }

    // Relay / offline fallback across verified schools
    const effectiveSchools = await syncRelayWorkspacesForAuth(schools, u);
    let matchedSchool: SchoolAccount | null = null;
    let matchedAdmin: AdminUser | null = null;
    let matchedDb: DatabaseState | null = null;
    let foundUsernameOnly = false;

    for (const s of effectiveSchools) {
      if (s.status !== 'verified') continue;
      const schoolDb = loadDatabase(s.id);
      const schoolAdmins = filterPanitiaForSchoolAdmin(schoolDb.admins);
      const targetAdmin = schoolAdmins.find((a) => a.username.toLowerCase() === u.toLowerCase());
      if (!targetAdmin) continue;
      foundUsernameOnly = true;
      const storedWa = normalizeWhatsappNumber(targetAdmin.whatsappNumber || '');
      if (storedWa && storedWa === waNorm) {
        matchedSchool = s;
        matchedAdmin = targetAdmin;
        matchedDb = schoolDb;
        break;
      }
    }

    if (!matchedSchool || !matchedAdmin || !matchedDb) {
      setForgotLoading(false);
      setForgotError(
        foundUsernameOnly
          ? 'Nomor WhatsApp tidak sesuai dengan nomor yang terdaftar pada Manajemen Akun Panitia.'
          : 'Username pengelola tidak ditemukan.'
      );
      return;
    }

    const storedWa = normalizeWhatsappNumber(matchedAdmin.whatsappNumber || '');
    const otp = generateSixDigitToken();
    const msg = `Konfirmasi Reset Kata Sandi ${formatAdminRoleLabel(matchedAdmin.role)} (${matchedAdmin.fullName}) pada E-VOTING PENGURUS OSIS ${matchedDb.settings.schoolName}. Kode konfirmasi Anda: ${otp}`;
    const waUrl = `https://wa.me/${storedWa}?text=${encodeURIComponent(msg)}`;
    const masked = maskWhatsappNumber(matchedAdmin.whatsappNumber || storedWa);
    const nextLogs = addAuditLog(
      matchedDb.auditLogs,
      matchedAdmin.fullName,
      matchedAdmin.role,
      'FORGOT_PASSWORD_REQUEST',
      `Mengirim kode konfirmasi lupa kata sandi ke WhatsApp ${masked}.`
    );
    onDbUpdatedForSchool(matchedSchool.id, { ...matchedDb, auditLogs: nextLogs });
    setForgotLoading(false);
    setChallenge({
      schoolId: matchedSchool.id,
      maskedWhatsapp: masked,
      waUrl,
      otpPreview: otp,
      adminFullName: matchedAdmin.fullName,
      role: matchedAdmin.role,
      offlineAdminId: matchedAdmin.id,
    });
    setForgotStep('VERIFY');
    onNotify('success', 'Konfirmasi WhatsApp Dibuat', `Kode konfirmasi siap dikirim ke ${masked}.`);
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (forgotLoading || !challenge) return;
    setForgotError(null);

    if (!forgotOtp.trim()) {
      setForgotError('Masukkan kode konfirmasi yang dikirim ke WhatsApp.');
      return;
    }
    if (forgotNewPassword.length < 4) {
      setForgotError('Kata sandi baru minimal 4 karakter.');
      return;
    }
    if (forgotNewPassword !== forgotConfirmPassword) {
      setForgotError('Konfirmasi kata sandi baru tidak cocok.');
      return;
    }

    setForgotLoading(true);
    if (!challenge.offlineAdminId) {
      const serverRes = await apiResetForgotPassword(
        forgotUsername.trim(),
        forgotOtp.trim(),
        forgotNewPassword,
        challenge.schoolId
      );
      setForgotLoading(false);
      if (!serverRes || !serverRes.ok) {
        setForgotError(serverRes?.error || 'Gagal mengatur ulang kata sandi.');
        return;
      }
      if (serverRes.db) {
        onDbUpdatedForSchool(challenge.schoolId, serverRes.db);
      }
    } else {
      if (forgotOtp.trim() !== challenge.otpPreview) {
        setForgotLoading(false);
        setForgotError('Kode konfirmasi WhatsApp tidak cocok.');
        return;
      }
      const targetDb = loadDatabase(challenge.schoolId);
      const nextAdmins = targetDb.admins.map((a) =>
        a.id === challenge.offlineAdminId
          ? { ...a, password: createPasswordHash(forgotNewPassword) }
          : a
      );
      const nextLogs = addAuditLog(
        targetDb.auditLogs,
        challenge.adminFullName,
        challenge.role,
        'RESET_ADMIN_PASSWORD',
        `Mengatur ulang kata sandi akun @${forgotUsername.trim()} setelah konfirmasi WhatsApp.`
      );
      onDbUpdatedForSchool(challenge.schoolId, {
        ...targetDb,
        admins: nextAdmins,
        auditLogs: nextLogs,
      });
      setForgotLoading(false);
    }

    setUsername(forgotUsername.trim());
    setPassword('');
    setAuthError(null);
    setForgotOpen(false);
    onNotify(
      'success',
      'Kata Sandi Diperbarui',
      `Kata sandi untuk ${challenge.adminFullName} berhasil diubah. Silakan login kembali.`
    );
  };

  return (
    <div className="relative h-screen overflow-hidden flex flex-col bg-[var(--app-bg)] text-slate-900">
      <AnimatedBackground animation={masterSettings.theme?.backgroundAnimation} />
      {/* Top Bar (Confidential Entry Header — no registered school names or bypass links) */}
      <header className="relative bg-white/95 backdrop-blur-xs border-b border-slate-200 shrink-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-13 sm:h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-[var(--app-primary)] flex items-center justify-center shrink-0 overflow-hidden">
              {platformLogoUrl && !platformLogoError ? (
                <img
                  src={platformLogoUrl}
                  alt={masterSettings.platformTitle || 'Logo Aplikasi'}
                  data-testid="login-header-logo"
                  referrerPolicy="no-referrer"
                  onError={() => setPlatformLogoError(true)}
                  className="w-full h-full object-contain bg-white p-0.5"
                />
              ) : (
                <ShieldCheck className="w-4 h-4 sm:w-5 sm:h-5" style={{ color: 'var(--app-accent)' }} aria-hidden="true" />
              )}
            </div>
            <span className="text-sm sm:text-base font-extrabold tracking-tight text-[var(--app-primary)] whitespace-nowrap truncate">
              E-VOTING PENGURUS OSIS
            </span>
          </div>
          {isRegisterMode && (
            <button
              type="button"
              onClick={() => {
                setIsRegisterMode(false);
                setRegError(null);
                setSubmittedSchool(null);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Kembali ke Login</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Centered Card (Fits 1 viewport cleanly on Login; scrolls gracefully only if Register form exceeds short screens) */}
      <div data-page-scroller="true" className="relative z-10 flex-1 min-h-0 overflow-y-auto">
        <main className="min-h-full flex items-center justify-center p-3 sm:p-4">
          <section
            aria-labelledby="auth-page-heading"
            className={`${
              isRegisterMode ? 'max-w-lg p-5 sm:p-6' : 'max-w-md p-4 sm:p-6'
            } w-full bg-white border border-slate-200 rounded-2xl shadow-sm transition-all`}
          >
            <div className="flex items-center gap-3 mb-3">
              <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-[var(--app-primary)] flex items-center justify-center shrink-0 overflow-hidden">
                {platformLogoUrl && !platformLogoError ? (
                  <img
                    src={platformLogoUrl}
                    alt={masterSettings.platformTitle || 'Logo Aplikasi'}
                    data-testid="login-card-logo"
                    referrerPolicy="no-referrer"
                    onError={() => setPlatformLogoError(true)}
                    className="w-full h-full object-contain bg-white p-1"
                  />
                ) : isRegisterMode ? (
                  <Building2 className="w-5 h-5" style={{ color: 'var(--app-accent)' }} aria-hidden="true" />
                ) : (
                  <ShieldCheck className="w-5 h-5" style={{ color: 'var(--app-accent)' }} aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-amber-700 truncate">
                  {isRegisterMode ? 'Pendaftaran Akun Sekolah Baru' : 'Portal Akses Pemilihan'}
                </p>
                <h1 id="auth-page-heading" className="text-lg sm:text-xl font-extrabold text-slate-900 leading-tight">
                  {isRegisterMode ? 'Daftar Akun Baru' : 'Masuk Akun'}
                </h1>
              </div>
            </div>

            {isRegisterMode ? (
              <>
                {submittedSchool ? (
                  <div
                    data-testid="school-register-success"
                    className="space-y-4 rounded-xl bg-amber-50 border border-amber-200 p-5"
                  >
                    <div className="flex items-start gap-3">
                      <Clock3 className="w-6 h-6 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                      <div>
                        <h2 className="text-base font-extrabold text-amber-950">
                          Pendaftaran Akun Sekolah Terkirim
                        </h2>
                        <p className="text-xs text-amber-900 mt-1 leading-relaxed">
                          Akun untuk <strong>{submittedSchool.schoolName}</strong> (NPSN{' '}
                          <span className="font-mono">{submittedSchool.npsn}</span>) saat ini
                          berstatus <strong>Menunggu Verifikasi</strong>.
                        </p>
                      </div>
                    </div>

                    <div className="bg-white rounded-xl border border-amber-200 p-3.5 text-xs space-y-1 text-slate-700">
                      <p>
                        Username Akun:{' '}
                        <strong className="font-mono text-slate-900">
                          @{submittedSchool.adminUsername}
                        </strong>
                      </p>
                      <p>
                        Penanggung Jawab: <strong>{submittedSchool.contactPerson}</strong>
                      </p>
                      <p className="text-slate-500 pt-1">
                        Setelah akun diverifikasi, Anda dapat langsung masuk dari halaman login
                        menggunakan username dan kata sandi tersebut.
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        data-testid="back-to-login-after-register-btn"
                        onClick={() => {
                          setSubmittedSchool(null);
                          setIsRegisterMode(false);
                        }}
                        className="flex-1 py-2.5 px-4 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] text-white text-xs font-bold cursor-pointer"
                      >
                        Kembali ke Halaman Login
                      </button>
                      <button
                        type="button"
                        onClick={() => setSubmittedSchool(null)}
                        className="py-2.5 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        Daftarkan Sekolah Lain
                      </button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleRegisterSchoolSubmit} className="space-y-4" noValidate>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Daftarkan akun sekolah Anda untuk mendapatkan halaman pemilihan OSIS khusus
                      sekolah Anda secara terisolasi. Akun akan aktif setelah diverifikasi.
                    </p>

                    {!masterSettings.allowSelfRegistration && (
                      <div
                        role="status"
                        className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs"
                      >
                        <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700 mt-0.5" aria-hidden="true" />
                        <span className="font-medium leading-snug">
                          Pendaftaran akun sekolah baru saat ini sedang ditutup sementara oleh pengelola sistem.
                        </span>
                      </div>
                    )}

                    {regError && (
                      <div
                        role="alert"
                        className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs"
                      >
                        <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" aria-hidden="true" />
                        <span className="font-medium leading-snug">{regError}</span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div className="sm:col-span-2">
                        <label
                          htmlFor="reg-school-name"
                          className="block text-xs font-bold text-slate-700 mb-1"
                        >
                          Nama Sekolah *
                        </label>
                        <input
                          id="reg-school-name"
                          type="text"
                          value={regSchoolName}
                          onChange={(e) => setRegSchoolName(e.target.value)}
                          placeholder="Contoh: SMA Negeri 2 Pekanbaru"
                          className="w-full h-10 px-3.5 rounded-xl border border-slate-300 text-sm"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="reg-npsn"
                          className="block text-xs font-bold text-slate-700 mb-1"
                        >
                          NPSN / Kode Sekolah *
                        </label>
                        <input
                          id="reg-npsn"
                          type="text"
                          value={regNpsn}
                          onChange={(e) => setRegNpsn(e.target.value)}
                          placeholder="Contoh: 10404002"
                          className="w-full h-10 px-3.5 rounded-xl border border-slate-300 font-mono text-sm"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="reg-city"
                          className="block text-xs font-bold text-slate-700 mb-1"
                        >
                          Kota / Kabupaten *
                        </label>
                        <input
                          id="reg-city"
                          type="text"
                          value={regCity}
                          onChange={(e) => setRegCity(e.target.value)}
                          placeholder="Contoh: Kota Pekanbaru"
                          className="w-full h-10 px-3.5 rounded-xl border border-slate-300 text-sm"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="reg-contact"
                          className="block text-xs font-bold text-slate-700 mb-1"
                        >
                          Nama Pembina / PJ *
                        </label>
                        <input
                          id="reg-contact"
                          type="text"
                          value={regContactPerson}
                          onChange={(e) => setRegContactPerson(e.target.value)}
                          placeholder="Nama Pembina OSIS"
                          className="w-full h-10 px-3.5 rounded-xl border border-slate-300 text-sm"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="reg-academic-year"
                          className="block text-xs font-bold text-slate-700 mb-1"
                        >
                          Tahun Ajaran
                        </label>
                        <input
                          id="reg-academic-year"
                          type="text"
                          value={regAcademicYear}
                          onChange={(e) => setRegAcademicYear(e.target.value)}
                          placeholder="2026/2027"
                          className="w-full h-10 px-3.5 rounded-xl border border-slate-300 font-mono text-sm"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="reg-username"
                          className="block text-xs font-bold text-slate-700 mb-1"
                        >
                          Username Akun Sekolah *
                        </label>
                        <input
                          id="reg-username"
                          type="text"
                          value={regUsername}
                          onChange={(e) => setRegUsername(e.target.value)}
                          placeholder="Contoh: sman2pku"
                          className="w-full h-10 px-3.5 rounded-xl border border-slate-300 font-mono text-sm"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="reg-whatsapp"
                          className="block text-xs font-bold text-slate-700 mb-1"
                        >
                          Nomor WhatsApp
                        </label>
                        <input
                          id="reg-whatsapp"
                          type="tel"
                          value={regWhatsapp}
                          onChange={(e) => setRegWhatsapp(e.target.value)}
                          placeholder="081234567890"
                          className="w-full h-10 px-3.5 rounded-xl border border-slate-300 font-mono text-sm"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="reg-password"
                          className="block text-xs font-bold text-slate-700 mb-1"
                        >
                          Kata Sandi *
                        </label>
                        <div className="relative">
                          <input
                            id="reg-password"
                            type={showRegPassword ? 'text' : 'password'}
                            value={regPassword}
                            onChange={(e) => setRegPassword(e.target.value)}
                            placeholder="Minimal 6 karakter"
                            className="w-full h-10 pl-3.5 pr-10 rounded-xl border border-slate-300 text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowRegPassword((prev) => !prev)}
                            aria-label={
                              showRegPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'
                            }
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            {showRegPassword ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="reg-confirm-password"
                          className="block text-xs font-bold text-slate-700 mb-1"
                        >
                          Konfirmasi Kata Sandi *
                        </label>
                        <div className="relative">
                          <input
                            id="reg-confirm-password"
                            type={showRegConfirmPassword ? 'text' : 'password'}
                            value={regConfirmPassword}
                            onChange={(e) => setRegConfirmPassword(e.target.value)}
                            placeholder="Ulangi kata sandi"
                            className="w-full h-10 pl-3.5 pr-10 rounded-xl border border-slate-300 text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowRegConfirmPassword((prev) => !prev)}
                            aria-label={
                              showRegConfirmPassword
                                ? 'Sembunyikan konfirmasi kata sandi'
                                : 'Tampilkan konfirmasi kata sandi'
                            }
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            {showRegConfirmPassword ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>

                    <button
                      type="submit"
                      data-testid="school-register-submit-btn"
                      disabled={regSubmitting}
                      className="w-full min-h-[48px] py-3 px-5 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] disabled:opacity-60 text-white font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
                    >
                      {regSubmitting ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                          <span>Mengirim Pendaftaran...</span>
                        </>
                      ) : (
                        <>
                          <UserPlus className="w-4 h-4" aria-hidden="true" />
                          <span>Daftarkan Akun Baru</span>
                        </>
                      )}
                    </button>

                    <div className="pt-2 text-center">
                      <button
                        type="button"
                        data-testid="switch-to-login-btn"
                        onClick={() => {
                          setIsRegisterMode(false);
                          setRegError(null);
                        }}
                        className="text-xs font-semibold text-slate-600 hover:text-[var(--app-primary)] underline underline-offset-4 cursor-pointer"
                      >
                        Sudah memiliki akun? Masuk
                      </button>
                    </div>
                  </form>
                )}
              </>
            ) : (
              <>
                <p className="text-xs sm:text-[13px] text-slate-600 mb-3 leading-snug">
                  Masukkan username dan kata sandi akun sekolah Anda untuk masuk ke halaman
                  pemilihan sekolah Anda.
                </p>

                <div
                  role="tablist"
                  aria-label="Metode login akun"
                  className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl mb-3.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={loginMethod === 'PASSWORD'}
                    onClick={() => {
                      setLoginMethod('PASSWORD');
                      setAuthError(null);
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                      loginMethod === 'PASSWORD'
                        ? 'bg-white text-[var(--app-primary)] shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Username &amp; Sandi</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={loginMethod === 'QR_CODE'}
                    data-testid="admin-qr-tab-btn"
                    onClick={() => {
                      setLoginMethod('QR_CODE');
                      setAuthError(null);
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                      loginMethod === 'QR_CODE'
                        ? 'bg-white text-[var(--app-primary)] shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Scan QR Panitia</span>
                  </button>
                </div>

                {authError && (
                  <div
                    role="alert"
                    className="mb-3 flex items-start gap-2.5 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs sm:text-sm"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" aria-hidden="true" />
                    <span className="font-medium leading-snug">{authError}</span>
                  </div>
                )}

                {loginMethod === 'QR_CODE' ? (
                  <div className="space-y-4">
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600 leading-relaxed">
                      Pindai atau unggah <strong className="text-slate-900">Kartu QR Panitia</strong>{' '}
                      untuk masuk langsung ke halaman sekolah Anda.
                    </div>
                    <VoterQrScanner
                      persistKey="none"
                      targetLabel="Kartu QR Panitia"
                      uploadButtonLabel="Unggah Gambar QR Login Panitia"
                      disabled={isLoggingIn}
                      onScanPayload={(payload) => void handleQrScan(payload)}
                    />
                  </div>
                ) : (
                  <>
                    <form onSubmit={(e) => void handleSchoolSubmit(e)} className="space-y-3" noValidate>
                      <div>
                        <label
                          htmlFor="admin-username"
                          className="block text-xs font-semibold text-slate-700 mb-1"
                        >
                          Username
                        </label>
                        <input
                          id="admin-username"
                          type="text"
                          autoComplete="username"
                          autoFocus
                          disabled={isLoggingIn}
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                          placeholder="Masukkan username akun"
                          className="w-full h-10 sm:h-11 px-3.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm sm:text-base placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[var(--app-secondary)] focus:border-[var(--app-secondary)] disabled:opacity-60"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="admin-password"
                          className="block text-xs font-semibold text-slate-700 mb-1"
                        >
                          Kata Sandi
                        </label>
                        <div className="relative">
                          <input
                            id="admin-password"
                            type={showPassword ? 'text' : 'password'}
                            autoComplete="current-password"
                            disabled={isLoggingIn}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="Masukkan kata sandi"
                            className="w-full h-10 sm:h-11 pl-3.5 pr-11 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm sm:text-base placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[var(--app-secondary)] focus:border-[var(--app-secondary)] disabled:opacity-60"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword((prev) => !prev)}
                            aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      <button
                        type="submit"
                        data-testid="school-login-submit-btn"
                        disabled={isLoggingIn}
                        className="w-full h-11 px-5 rounded-xl bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] disabled:opacity-75 text-white font-bold text-sm sm:text-base flex items-center justify-center gap-2 transition-colors cursor-pointer"
                      >
                        {isLoggingIn ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                            <span>Memverifikasi Akun...</span>
                          </>
                        ) : (
                          <>
                            <span>Masuk</span>
                            <ArrowRight className="w-4 h-4" aria-hidden="true" />
                          </>
                        )}
                      </button>
                    </form>

                    {/* Tautan Lupa Kata Sandi via WhatsApp (ukuran kecil tanpa bingkai) */}
                    <div className="mt-2 flex justify-center">
                      <button
                        type="button"
                        data-testid="forgot-password-btn"
                        onClick={openForgotModal}
                        className="inline-flex items-center gap-1 py-1 px-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 hover:underline underline-offset-4 bg-transparent border-0 transition-colors cursor-pointer"
                      >
                        <KeyRound className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Lupa Password? Konfirmasi via WhatsApp</span>
                      </button>
                    </div>
                  </>
                )}

                {/* Bilah Daftar Akun Baru — Posisi tepat di atas bilah Login dengan Google */}
                <div className="mt-3.5 pt-3.5 border-t border-slate-200 space-y-2">
                  <button
                    type="button"
                    data-testid="open-register-school-btn"
                    onClick={() => {
                      setIsRegisterMode(true);
                      setAuthError(null);
                      setRegError(null);
                      setSubmittedSchool(null);
                    }}
                    className="w-full h-10 px-4 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-950 text-xs sm:text-[13px] font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <UserPlus className="w-4 h-4 shrink-0 text-amber-700" aria-hidden="true" />
                    <span>Belum memiliki akun? Daftar Akun Baru</span>
                  </button>

                  {/* Bilah Login dengan Google (tanpa keterangan Master Admin untuk menjaga kerahasiaan) */}
                  <button
                    type="button"
                    data-testid="google-login-btn"
                    disabled={isLoggingIn || isSigningIn}
                    onClick={() => void handleGoogleLogin()}
                    className="w-full h-10 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-70 text-slate-800 font-semibold text-xs sm:text-[13px] flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    {isLoggingIn || isSigningIn ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-slate-600" aria-hidden="true" />
                        <span>Memverifikasi Akun Google...</span>
                      </>
                    ) : (
                      <>
                        <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="#4285F4"
                            d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                          />
                          <path
                            fill="#34A853"
                            d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                          />
                          <path
                            fill="#EA4335"
                            d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                          />
                        </svg>
                        <span>Login dengan Google</span>
                      </>
                    )}
                  </button>
                </div>
              </>
            )}
          </section>
        </main>
      </div>

      {/* Modal Lupa Password via WhatsApp */}
      {forgotOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="forgot-modal-title"
        >
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 bg-[var(--app-primary)] text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <MessageCircle className="w-5 h-5" style={{ color: 'var(--app-accent)' }} aria-hidden="true" />
                <h2 id="forgot-modal-title" className="font-bold text-lg">
                  Lupa Password Akun
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setForgotOpen(false)}
                aria-label="Tutup modal lupa password"
                className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {forgotStep === 'REQUEST' ? (
              <form onSubmit={handleRequestForgot} className="p-6 space-y-4">
                <p className="text-sm text-slate-600 leading-relaxed">
                  Masukkan username akun beserta{' '}
                  <strong className="text-slate-900">Nomor WhatsApp</strong> yang sudah terdaftar
                  untuk menerima kode konfirmasi.
                </p>

                {forgotError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" aria-hidden="true" />
                    <span>{forgotError}</span>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="forgot-username"
                    className="block text-sm font-semibold text-slate-700 mb-1"
                  >
                    Username *
                  </label>
                  <input
                    id="forgot-username"
                    type="text"
                    required
                    value={forgotUsername}
                    onChange={(e) => setForgotUsername(e.target.value)}
                    placeholder="Masukkan username akun"
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--app-secondary)]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="forgot-wa"
                    className="block text-sm font-semibold text-slate-700 mb-1"
                  >
                    Nomor WhatsApp Terdaftar *
                  </label>
                  <input
                    id="forgot-wa"
                    type="tel"
                    required
                    value={forgotWhatsapp}
                    onChange={(e) => setForgotWhatsapp(e.target.value)}
                    placeholder="Contoh: 081234567890"
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[var(--app-secondary)]"
                  />
                </div>

                <div className="pt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setForgotOpen(false)}
                    className="px-4 py-2.5 rounded-lg border border-slate-300 text-slate-700 font-semibold text-sm hover:bg-slate-100 cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={forgotLoading}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm disabled:opacity-70 cursor-pointer"
                  >
                    {forgotLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Memeriksa...</span>
                      </>
                    ) : (
                      <>
                        <MessageCircle className="w-4 h-4" />
                        <span>Kirim Konfirmasi WhatsApp</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleResetPassword} className="p-6 space-y-4">
                {challenge && (
                  <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2.5">
                    <div className="flex items-start gap-2.5 text-emerald-900">
                      <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                      <div className="text-xs leading-relaxed">
                        <p className="font-bold">
                          Akun Terverifikasi: {challenge.adminFullName} ({formatAdminRoleLabel(challenge.role)})
                        </p>
                        <p>
                          Tujuan WhatsApp:{' '}
                          <span className="font-mono font-bold">{challenge.maskedWhatsapp}</span>
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-emerald-200/70">
                      <div className="text-xs text-emerald-900">
                        Kode Konfirmasi:{' '}
                        <span
                          id="forgot-otp-preview"
                          className="font-mono font-extrabold text-sm bg-white px-2 py-0.5 rounded border border-emerald-300 select-all"
                        >
                          {challenge.otpPreview}
                        </span>
                      </div>
                      <a
                        href={challenge.waUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        <span>Buka WhatsApp</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                )}

                {forgotError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" aria-hidden="true" />
                    <span>{forgotError}</span>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="forgot-otp"
                    className="block text-sm font-semibold text-slate-700 mb-1"
                  >
                    Kode Konfirmasi WhatsApp (6 Digit) *
                  </label>
                  <input
                    id="forgot-otp"
                    type="text"
                    required
                    maxLength={6}
                    value={forgotOtp}
                    onChange={(e) => setForgotOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Masukkan 6 digit kode"
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-[var(--app-secondary)]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="forgot-new-pw"
                    className="block text-sm font-semibold text-slate-700 mb-1"
                  >
                    Password Baru *
                  </label>
                  <div className="relative">
                    <input
                      id="forgot-new-pw"
                      type={showForgotPassword ? 'text' : 'password'}
                      required
                      minLength={4}
                      value={forgotNewPassword}
                      onChange={(e) => setForgotNewPassword(e.target.value)}
                      placeholder="Minimal 4 karakter"
                      className="w-full min-h-[44px] pl-3.5 pr-10 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--app-secondary)]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowForgotPassword((prev) => !prev)}
                      aria-label={showForgotPassword ? 'Sembunyikan password baru' : 'Tampilkan password baru'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      {showForgotPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="forgot-confirm-pw"
                    className="block text-sm font-semibold text-slate-700 mb-1"
                  >
                    Ulangi Password Baru *
                  </label>
                  <div className="relative">
                    <input
                      id="forgot-confirm-pw"
                      type={showForgotConfirmPassword ? 'text' : 'password'}
                      required
                      minLength={4}
                      value={forgotConfirmPassword}
                      onChange={(e) => setForgotConfirmPassword(e.target.value)}
                      placeholder="Ketik ulang password baru"
                      className="w-full min-h-[44px] pl-3.5 pr-10 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--app-secondary)]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowForgotConfirmPassword((prev) => !prev)}
                      aria-label={
                        showForgotConfirmPassword
                          ? 'Sembunyikan konfirmasi password baru'
                          : 'Tampilkan konfirmasi password baru'
                      }
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      {showForgotConfirmPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="pt-2 flex justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setForgotError(null);
                      setForgotStep('REQUEST');
                    }}
                    className="px-4 py-2.5 rounded-lg border border-slate-300 text-slate-700 font-semibold text-sm hover:bg-slate-100 cursor-pointer"
                  >
                    Kembali
                  </button>
                  <button
                    type="submit"
                    disabled={forgotLoading}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[var(--app-primary)] hover:bg-[var(--app-secondary)] text-white font-semibold text-sm disabled:opacity-70 cursor-pointer"
                  >
                    {forgotLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Menyimpan...</span>
                      </>
                    ) : (
                      <span>Simpan Password Baru</span>
                    )}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
