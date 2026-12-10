import type {
  Prisma,
  Referral,
  ReferralAdminEvent,
  ReferralStatus,
  User,
  UserRole,
  WalletTransactionType,
} from '@prisma/client';
import type { TMeta as PaginationMeta } from '../../utils/sendResponse';

export interface ReferralProgramSettings {
  isEnabled: boolean;
  referrerRewardAmount: Prisma.Decimal;
  refereeRewardAmount: Prisma.Decimal;
  minQualifyingFare: Prisma.Decimal;
  qualificationWindowDays: number;
  maxRewardsPerReferrer: number;
  rewardCapWindowDays: number;
}

export interface CreateReferralInput {
  referrerId: string;
  refereeId: string;
  refereeRole: UserRole;
  /** The code the new user signed up with, already normalised. */
  codeUsed: string;
}

export interface QualifyRideInput {
  rideId: string;
  customerUserId: string;
  driverUserId: string;
  /** The ride's final fare, as stored on the completed ride. */
  finalFare: Prisma.Decimal | null;
  /** Defaults to now. Tests pass their own. */
  now?: Date;
}

export type RewardOutcome =
  /** Both sides were credited (a side whose amount is 0.00 is skipped). */
  | { outcome: 'REWARDED'; creditedUserIds: string[] }
  /** Another call already paid it: nothing changed. */
  | { outcome: 'ALREADY_REWARDED' }
  /** The referral is not QUALIFIED (still pending, expired, voided, legacy, or unknown id). */
  | { outcome: 'NOT_QUALIFIED' }
  /** The program is switched off: nothing is paid, and the referral stays QUALIFIED. */
  | { outcome: 'PROGRAM_DISABLED' }
  /** Cancelled before payment, for the reason given. Final. */
  | { outcome: 'VOIDED'; reason: string };

export interface SweepResult {
  expired: number;
  rewarded: number;
  voided: number;
  /** Rewards that threw (logged by id, left QUALIFIED, retried by the next sweep). */
  failed: number;
  /** True when QUALIFIED referrals were left alone because the program is switched off. */
  paymentsPaused: boolean;
}

// ------------------------------------------------------------------ API response shapes

/** Money leaves the API as a string with exactly 2 decimals. */
type MoneyString = string;

export type AdminReferralPerson = Pick<
  User,
  'id' | 'firstName' | 'lastName' | 'email' | 'role' | 'status'
>;

export interface AdminReferralView extends Pick<
  Referral,
  | 'id'
  | 'status'
  | 'voidReason'
  | 'codeUsed'
  | 'refereeRole'
  | 'qualifyingRideId'
  | 'rewardCurrency'
  | 'expiresAt'
  | 'qualifiedAt'
  | 'rewardedAt'
  | 'createdAt'
  | 'updatedAt'
> {
  referrer: AdminReferralPerson;
  referee: AdminReferralPerson;
  referrerRewardAmount: MoneyString | null;
  refereeRewardAmount: MoneyString | null;
}

export interface AdminReferralList {
  referrals: AdminReferralView[];
  meta: PaginationMeta;
}

export interface AdminReferralLedgerEntry {
  id: string;
  userId: string;
  type: WalletTransactionType;
  amount: MoneyString;
  currency: string;
  balanceAfter: MoneyString | null;
  idempotencyKey: string | null;
  createdAt: Date;
}

export type AdminReferralEvent = Pick<
  ReferralAdminEvent,
  'id' | 'action' | 'actorId' | 'details' | 'createdAt'
>;

export interface AdminReferralDetail extends AdminReferralView {
  walletTransactions: AdminReferralLedgerEntry[];
  adminEvents: AdminReferralEvent[];
}

export interface VoidReferralResult {
  id: string;
  status: 'VOIDED';
  previousStatus: string;
}

export interface ReferralConfigView {
  isEnabled: boolean;
  referrerRewardAmount: MoneyString;
  refereeRewardAmount: MoneyString;
  minQualifyingFare: MoneyString;
  qualificationWindowDays: number;
  maxRewardsPerReferrer: number;
  rewardCapWindowDays: number;
  currency: string;
  updatedAt: Date;
}

export interface CustomCodeView {
  userId: string;
  referralCode: string;
  customReferralCode: string | null;
  /** What the user shares: the custom code if there is one, otherwise the generated one. */
  shareableCode: string;
}

export interface MyReferralSummary {
  referralCode: string;
  generatedCode: string;
  customCode: string | null;
  program: {
    isActive: boolean;
    currency: string;
    referrerRewardAmount: MoneyString;
    refereeRewardAmount: MoneyString;
    minQualifyingFare: MoneyString;
    qualificationWindowDays: number;
    limit: { maxRewards: number; windowDays: number; used: number };
  };
  stats: {
    total: number;
    pending: number;
    qualified: number;
    rewarded: number;
    expired: number;
    voided: number;
    noReward: number;
    totalEarned: MoneyString;
    currency: string;
  };
  wallet: { balance: MoneyString; currency: string };
}

export interface MyReferralItem {
  id: string;
  displayName: string;
  role: UserRole;
  status: ReferralStatus;
  statusReason: 'LIMIT_REACHED' | null;
  rewardAmount: MoneyString | null;
  currency: string;
  joinedAt: Date;
  expiresAt: Date | null;
  qualifiedAt: Date | null;
  rewardedAt: Date | null;
}

export interface MyReferralList {
  referrals: MyReferralItem[];
  meta: PaginationMeta;
}
