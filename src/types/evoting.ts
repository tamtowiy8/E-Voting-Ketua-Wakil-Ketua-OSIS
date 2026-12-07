export type GradeLevel = 'X' | 'XI' | 'XII';

export interface Voter {
  id: string;
  nis: string;
  name: string;
  kelas: string;
  grade: GradeLevel;
  token: string;
  hasVoted: boolean;
  votedAt?: string;
  votedCandidateId?: string;
}

export interface Candidate {
  id: string;
  nomorUrut: number;
  ketuaName: string;
  ketuaClass: string;
  wakilName: string;
  wakilClass: string;
  photoUrl: string;
  vision: string;
  missions: string[];
  programs?: string[];
  votes: number;
  accentColor: string;
}

export type AdminRole = 'MASTER_ADMIN' | 'SUPERADMIN' | 'ADMIN';

export interface AdminUser {
  id: string;
  username: string;
  password: string;
  fullName: string;
  role: AdminRole;
  schoolId?: string;
  email?: string;
  isMasterAdmin?: boolean;
  whatsappNumber?: string;
  qrToken?: string;
  createdAt: string;
}

export type SchoolStatus = 'pending' | 'verified' | 'rejected' | 'suspended';

export type SchoolPlanTier = 'REGULER' | 'PRO_DEMO' | 'PRO';

export interface SchoolAccount {
  id: string;
  schoolName: string;
  npsn: string;
  city: string;
  academicYear: string;
  electionTitle: string;
  logoUrl: string;
  contactPerson: string;
  adminUsername: string;
  adminPasswordHash?: string;
  whatsappNumber?: string;
  status: SchoolStatus;
  rejectionReason?: string;
  verifiedBy?: string;
  verifiedAt?: string;
  planTier?: SchoolPlanTier;
  proDemoClaimed?: boolean;
  proDemoPromptDismissed?: boolean;
  proStartedAt?: string;
  proExpiresAt?: string;
  activePackageId?: string;
  activePackageName?: string;
  lastProReceiptCode?: string;
  proUpdatedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MasterPlatformSettings {
  platformTitle: string;
  platformLogoUrl?: string;
  masterSignatureUrl?: string;
  allowSelfRegistration: boolean;
  defaultAcademicYear: string;
  theme?: ThemeConfig;
  updatedBy: string;
  updatedAt: string;
}

export type ThemeSurface = 'light' | 'warm' | 'cool';

export type AppFontId =
  | 'plus-jakarta'
  | 'outfit'
  | 'manrope'
  | 'dm-sans'
  | 'playfair';

export type BackgroundAnimationId = 'none' | 'aurora' | 'grid' | 'particles';

export interface ThemeConfig {
  presetId: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  surfaceMode: ThemeSurface;
  fontFamily?: AppFontId;
  backgroundAnimation?: BackgroundAnimationId;
}

export interface ProPackage {
  id: string;
  name: string;
  priceIdr: number;
  durationDays: number;
  description: string;
  badgeText?: string;
  isActive: boolean;
  sortOrder: number;
  updatedAt: string;
}

export type PaymentMethodType = 'BANK' | 'QRIS' | 'EWALLET';

export interface ProPaymentMethod {
  id: string;
  type: PaymentMethodType;
  providerName: string;
  accountNumber: string;
  accountHolder: string;
  qrisImageUrl?: string;
  instructions?: string;
  isActive: boolean;
  updatedAt: string;
}

export type ProRequestStatus = 'pending' | 'approved' | 'rejected';

export interface ProUpgradeRequest {
  id: string;
  schoolId: string;
  schoolName: string;
  npsn: string;
  requesterUsername: string;
  requesterName: string;
  packageId: string;
  packageName: string;
  amountIdr: number;
  durationDays: number;
  paymentMethodId: string;
  paymentMethodLabel: string;
  senderName: string;
  paymentProofUrl: string;
  notes?: string;
  status: ProRequestStatus;
  rejectionReason?: string;
  receiptCode?: string;
  verifiedBy?: string;
  verifiedAt?: string;
  proExpiresAt?: string;
  notifiedSchool?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ChatSenderRole = 'SCHOOL_ADMIN' | 'MASTER_ADMIN';

export interface SupportChatMessage {
  id: string;
  schoolId: string;
  schoolName: string;
  senderRole: ChatSenderRole;
  senderName: string;
  message: string;
  readBySchool: boolean;
  readByMaster: boolean;
  createdAt: string;
  updatedAt: string;
}

export type VoterLoginMode = 'NISN' | 'QR_CODE' | 'BOTH';

export interface ElectionSettings {
  schoolName: string;
  academicYear: string;
  electionTitle: string;
  logoUrl: string;
  isBoothOpen: boolean;
  startTime: string; // ISO local datetime string e.g. '2026-11-01T07:00'
  endTime: string;   // ISO local datetime string e.g. '2026-11-30T17:00'
  hideLiveResults: boolean;
  voterLoginMode?: VoterLoginMode;
  theme?: ThemeConfig;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  actorName: string;
  actorRole: AdminRole | 'SYSTEM';
  action: string;
  detail: string;
}

export interface VoteReceipt {
  receiptCode: string;
  voterName: string;
  voterNis: string;
  voterClass: string;
  timestamp: string;
  offlinePending?: boolean;
}

export interface DatabaseState {
  schoolId?: string;
  voters: Voter[];
  candidates: Candidate[];
  admins: AdminUser[];
  settings: ElectionSettings;
  auditLogs: AuditLogEntry[];
  lastUpdated: number;
}

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  title: string;
  description?: string;
}
