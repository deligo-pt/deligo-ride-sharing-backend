import type { Request } from 'express';
import type { UserRole, UserStatus } from '@prisma/client';
import type { StepUpScopeName } from '../modules/admin/admin-permission-catalogue';

export type StepUpScope = StepUpScopeName;

export interface AuthContext {
  userId: string;
  sessionId: string;
  accountStatus: UserStatus;
  roles: ReadonlySet<UserRole>;
  actingRole: UserRole;
  adminPermissions?: Set<string>;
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

export type OwnershipResolver = (ctx: AuthContext, req: Request) => Promise<boolean>;
