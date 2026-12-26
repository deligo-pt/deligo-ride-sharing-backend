import type {
  MakerCheckerActionType,
  MakerCheckerCloseReason,
  MakerCheckerRequest,
  MakerCheckerRequestSource,
} from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import type { StepUpScope } from '../../types/auth-context';

/** Contracts of the one approval engine (Admin & Super Admin spec 5 and 9, ADR-006). */

export const SUPER_ADMIN_CHECKER = 'SUPER_ADMIN';

export type GateMode = 'ALWAYS' | 'THRESHOLD' | 'RULE' | 'DEFINITION';

export interface GateDecision {
  requiresApproval: boolean;
  mode: GateMode;
  reasonCode:
    | 'ALWAYS'
    | 'RULE_MATCHED'
    | 'DEFINITION_REQUIRES'
    | 'BELOW_THRESHOLD'
    | 'THRESHOLD_UNSET_FAIL_SAFE';
  /** What the decision was based on. Stored on the request. */
  policySnapshot: Record<string, unknown>;
}

export interface ApprovalOutcome {
  executionRef?: Record<string, string | number | null>;
  /** Cache, Redis and notification work. Runs after the approval has committed. */
  afterCommit?: () => Promise<void>;
}

export interface ApprovalDecider {
  userId: string;
  role: 'ADMIN' | 'SUPER_ADMIN';
  sessionId: string;
}

/**
 * Owned by the domain module whose action is gated. Every method runs inside the approval
 * transaction and must not call an external service.
 */
export interface ApprovalExecutor {
  readonly actionType: MakerCheckerActionType;
  /** Set when several modules gate the same action type, each for its own subject. */
  readonly subjectType?: string;
  /** The `admin:*` code a checker holds, or `SUPER_ADMIN`. */
  readonly checkerRule: string;
  /** The code that let the maker ask. */
  readonly makerPermissionCode: string;
  readonly stepUpScopes: readonly StepUpScope[];
  /** Throws `ADMIN_APPROVAL_STALE` when the subject is no longer what the maker saw. */
  checkStillValid(tx: TransactionClient, request: MakerCheckerRequest): Promise<void>;
  onApproved(
    tx: TransactionClient,
    request: MakerCheckerRequest,
    decider: ApprovalDecider,
  ): Promise<ApprovalOutcome>;
  /** Mirrors a request that was closed without being approved into the domain's own records. */
  onClosed?(
    tx: TransactionClient,
    request: MakerCheckerRequest,
    reason: MakerCheckerCloseReason,
    deciderUserId: string | null,
  ): Promise<void>;
}

export interface SubmitApprovalInput {
  actionType: MakerCheckerActionType;
  subjectType: string;
  subjectId: string;
  subjectUserId?: string | null;
  subjectVersion?: string | null;
  /** Ids and codes only. */
  payload: Record<string, unknown>;
  gate: GateDecision;
  reason: string;
  requestedBy: {
    userId: string;
    source: MakerCheckerRequestSource;
    sessionId?: string | null;
    stepUp?: { scope: string; verifiedAt: Date } | null;
  };
  idempotencyKey?: string | null;
  requestId?: string | null;
  correlationId?: string | null;
}

export interface SubmittedApproval {
  approvalId: string;
  status: MakerCheckerRequest['status'];
  expiresAt: Date;
  payloadHash: string;
  /** The same idempotency key had already submitted this; nothing new was written. */
  replayed: boolean;
}

/** The authenticated administrator making a decision. */
export interface ApprovalActorContext {
  userId: string;
  sessionId: string;
  requestId?: string | null;
  correlationId?: string | null;
  /** Verifies a fresh step-up for one of the scopes; throws when it is required and missing. */
  verifyStepUp: (
    scopes: readonly StepUpScope[],
  ) => Promise<{ scope: string; verifiedAt: Date } | null>;
}
