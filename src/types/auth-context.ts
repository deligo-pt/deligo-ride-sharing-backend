import type { Request } from 'express';
import type { UserRole, UserStatus } from '@prisma/client';
import type { StepUpScopeName } from '../modules/admin/admin-permission-catalogue';

export type StepUpScope = StepUpScopeName;

/**
 * What the authorization pipeline knows about the caller (Authentication spec 6.2). Every value is
 * read from the database or the request by the server; nothing here is taken on the client's word.
 */
export interface AuthContext {
  userId: string;
  sessionId: string;
  /** ACTIVE on every route except the verification endpoints, which also accept PENDING_VERIFICATION. */
  accountStatus: UserStatus;
  /** Roles with a non-revoked `UserRoleBinding`. */
  roles: ReadonlySet<UserRole>;
  actingRole: UserRole;
  /** The Admin codes this request has proven the caller holds (filled by the permission layer). */
  adminPermissions?: Set<string>;
  /** Set by layer 3. */
  operatorScope?: {
    operatorId: string;
    operatorMemberId?: string;
    operatorStatus: string;
    permissions?: ReadonlySet<string>;
  };
  stepUp?: { scope: StepUpScope; verifiedAt: Date; expiresAt: Date };
  requestId: string;
  correlationId: string;
  ipAddress: string;
  userAgent: string;
}

/** Layer 4: does the resource named by this request belong to the caller? */
export type OwnershipResolver = (ctx: AuthContext, req: Request) => Promise<boolean>;
