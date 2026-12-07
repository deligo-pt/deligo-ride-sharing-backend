import type { DocumentStatus, KycStatus, UserStatus } from '@prisma/client';
import { BadRequestError, ConflictError } from '../../utils/errors';

export type DriverSuspensionDecision = 'SUSPENDED' | 'TEMPORARILY_BLOCKED';

export type DriverKycAction =
  | { type: 'APPROVE' }
  | { type: 'REJECT' }
  | {
      type: 'SUSPEND';
      decision: DriverSuspensionDecision;
      failIfSuspended?: boolean;
    }
  | { type: 'UNBLOCK' };

export interface DriverKycState {
  userStatus: UserStatus;
  previousUserStatus: UserStatus | null;
  kycStatus: KycStatus;
  previousKycStatus: KycStatus | null;
  documentStatus: DocumentStatus | null;
  previousDocumentStatus: DocumentStatus | null;
}

export interface DriverKycTarget extends DriverKycState {
  takeOffline: boolean;
  stampReview: boolean;
}

export interface DriverKycPlan {
  outcome: 'APPLIED' | 'UNCHANGED';
  target: DriverKycTarget;
  reconciliationRequired: boolean;
  note: string | null;
}

export const SUSPENDED_DOCUMENT_STATUSES: ReadonlySet<DocumentStatus> = new Set([
  'SUSPENDED',
  'TEMPORARILY_BLOCKED',
]);

const isBarred = (status: UserStatus): boolean =>
  status === 'SUSPENDED' || status === 'DEACTIVATED';

const isSuspendedDocument = (status: DocumentStatus | null): boolean =>
  status !== null && SUSPENDED_DOCUMENT_STATUSES.has(status);

const withTarget = (state: DriverKycState, changes: Partial<DriverKycTarget>): DriverKycTarget => ({
  ...state,
  takeOffline: false,
  stampReview: false,
  ...changes,
});

const unchanged = (state: DriverKycState): DriverKycPlan => ({
  outcome: 'UNCHANGED',
  target: withTarget(state, {}),
  reconciliationRequired: false,
  note: null,
});

export const mayBeActive = (kycStatus: KycStatus, documentStatus: DocumentStatus | null): boolean =>
  kycStatus === 'APPROVED' && documentStatus === 'APPROVED';

const planReview = (
  state: DriverKycState,
  type: 'APPROVE' | 'REJECT',
  actionLabel: string,
): DriverKycPlan => {
  if (isBarred(state.userStatus)) {
    throw new ConflictError(
      `Cannot ${actionLabel}: the account is ${state.userStatus.toLowerCase()}. It must be unblocked by an administrator first.`,
    );
  }
  if (state.documentStatus === null) {
    throw new BadRequestError('Driver has not submitted KYC documents yet.');
  }
  if (isSuspendedDocument(state.documentStatus)) {
    throw new ConflictError(
      `Cannot ${actionLabel}: the documents are ${state.documentStatus.toLowerCase()} while the account is not. Unblock the driver first.`,
    );
  }

  if (type === 'APPROVE') {
    if (state.documentStatus === 'REJECTED') {
      throw new ConflictError(
        'Cannot approve: this submission was rejected. The driver must submit corrected documents first.',
      );
    }
    if (
      state.userStatus === 'ACTIVE' &&
      state.kycStatus === 'APPROVED' &&
      state.documentStatus === 'APPROVED'
    ) {
      return unchanged(state);
    }
    return {
      outcome: 'APPLIED',
      target: withTarget(state, {
        userStatus: 'ACTIVE',
        previousUserStatus: null,
        kycStatus: 'APPROVED',
        previousKycStatus: null,
        documentStatus: 'APPROVED',
        previousDocumentStatus: null,

        takeOffline: false,
        stampReview: true,
      }),
      reconciliationRequired: false,
      note: null,
    };
  }

  if (
    state.userStatus === 'PENDING_VERIFICATION' &&
    state.kycStatus === 'REJECTED' &&
    state.documentStatus === 'REJECTED'
  ) {
    return unchanged(state);
  }
  // An approved set is not withdrawn by rejecting it: a compliance concern is a suspension. Private
  // documents are verified one by one, so a Driver still awaiting the decision can have an approved
  // set and may be rejected.
  const awaitingDecision = state.kycStatus === 'UNDER_REVIEW' || state.kycStatus === 'PENDING_DOCS';
  if (state.documentStatus === 'APPROVED' && !awaitingDecision) {
    throw new ConflictError(
      `Cannot ${actionLabel}: the documents are already approved. To stop this driver for a compliance or fraud concern, suspend the account.`,
    );
  }
  return {
    outcome: 'APPLIED',
    target: withTarget(state, {
      userStatus: 'PENDING_VERIFICATION',
      previousUserStatus: null,
      kycStatus: 'REJECTED',
      previousKycStatus: null,
      documentStatus: 'REJECTED',
      previousDocumentStatus: null,
      takeOffline: true,
      stampReview: true,
    }),
    reconciliationRequired: false,
    note: null,
  };
};

const planSuspend = (
  state: DriverKycState,
  decision: DriverSuspensionDecision,
  failIfSuspended: boolean,
): DriverKycPlan => {
  const hasDocument = state.documentStatus !== null;

  if (state.userStatus === 'SUSPENDED') {
    if (failIfSuspended) throw new BadRequestError('User is already blocked.');

    const kycAlreadySuspended = state.kycStatus === 'SUSPENDED';
    const documentAlreadySuspended = isSuspendedDocument(state.documentStatus);

    if (kycAlreadySuspended && (!hasDocument || state.documentStatus === decision)) {
      return unchanged(state);
    }
    if (kycAlreadySuspended || documentAlreadySuspended) {
      return {
        outcome: 'APPLIED',
        target: withTarget(state, {
          documentStatus: hasDocument ? decision : null,
          takeOffline: true,
          stampReview: hasDocument,
        }),
        reconciliationRequired: false,
        note: null,
      };
    }

    return {
      outcome: 'APPLIED',
      target: withTarget(state, {
        kycStatus: 'SUSPENDED',
        previousKycStatus: state.kycStatus,
        documentStatus: hasDocument ? decision : null,
        previousDocumentStatus: hasDocument ? state.documentStatus : null,
        takeOffline: true,
        stampReview: hasDocument,
      }),
      reconciliationRequired: false,
      note: null,
    };
  }

  const kycUnknown = state.kycStatus === 'SUSPENDED';
  const documentUnknown = isSuspendedDocument(state.documentStatus);
  const unknown = [
    kycUnknown ? 'KYC status' : null,
    documentUnknown ? 'document status' : null,
  ].filter((part): part is string => part !== null);

  return {
    outcome: 'APPLIED',
    target: withTarget(state, {
      userStatus: 'SUSPENDED',
      previousUserStatus: state.userStatus,
      kycStatus: 'SUSPENDED',
      previousKycStatus: kycUnknown ? null : state.kycStatus,
      documentStatus: hasDocument ? decision : null,
      previousDocumentStatus: hasDocument && !documentUnknown ? state.documentStatus : null,
      takeOffline: true,
      stampReview: hasDocument,
    }),
    reconciliationRequired: unknown.length > 0,
    note:
      unknown.length > 0
        ? `The ${unknown.join(' and ')} was already suspended before this suspension, so its original value is unknown and was not recorded.`
        : null,
  };
};

const planUnblock = (state: DriverKycState): DriverKycPlan => {
  if (state.userStatus !== 'SUSPENDED') {
    throw new BadRequestError('User is not currently blocked.');
  }

  const hasDocument = state.documentStatus !== null;
  const kycWasSuspended = state.kycStatus === 'SUSPENDED';
  const documentWasSuspended = isSuspendedDocument(state.documentStatus);

  let kycStatus: KycStatus = state.kycStatus;
  let documentStatus: DocumentStatus | null = state.documentStatus;
  const problems: string[] = [];

  if (kycWasSuspended) {
    if (state.previousKycStatus === null || state.previousKycStatus === 'SUSPENDED') {
      problems.push('there is no recorded KYC status to restore');
    } else {
      kycStatus = state.previousKycStatus;
    }
  }
  if (documentWasSuspended) {
    if (
      state.previousDocumentStatus === null ||
      SUSPENDED_DOCUMENT_STATUSES.has(state.previousDocumentStatus)
    ) {
      problems.push('there is no recorded document status to restore');
    } else {
      documentStatus = state.previousDocumentStatus;
    }
  }
  if (state.previousUserStatus === null || state.previousUserStatus === 'SUSPENDED') {
    problems.push('there is no recorded account status to restore');
  }

  if (problems.length > 0) {
    return {
      outcome: 'APPLIED',
      target: withTarget(state, {
        userStatus: 'PENDING_VERIFICATION',
        previousUserStatus: null,
        kycStatus: hasDocument ? 'UNDER_REVIEW' : 'NOT_SUBMITTED',
        previousKycStatus: null,
        documentStatus: hasDocument ? 'PENDING' : null,
        previousDocumentStatus: null,
        takeOffline: false,
        stampReview: false,
      }),
      reconciliationRequired: true,
      note: `${problems.join('; ')}. The driver was returned to review and must be approved again.`,
    };
  }

  let userStatus: UserStatus = state.previousUserStatus as UserStatus;
  let note: string | null = null;
  if (userStatus === 'ACTIVE' && !mayBeActive(kycStatus, documentStatus)) {
    userStatus = 'PENDING_VERIFICATION';
    note = `The account was not restored to ACTIVE: KYC is ${kycStatus} and the document is ${documentStatus ?? 'missing'}. The driver must be approved first.`;
  }

  return {
    outcome: 'APPLIED',
    target: withTarget(state, {
      userStatus,
      previousUserStatus: null,
      kycStatus,
      previousKycStatus: null,
      documentStatus,
      previousDocumentStatus: null,
      takeOffline: false,
      stampReview: false,
    }),
    reconciliationRequired: false,
    note,
  };
};

export interface PlanOptions {
  actionLabel: string;
}

export const planDriverTransition = (
  state: DriverKycState,
  action: DriverKycAction,
  options: PlanOptions,
): DriverKycPlan => {
  switch (action.type) {
    case 'APPROVE':
    case 'REJECT':
      return planReview(state, action.type, options.actionLabel);
    case 'SUSPEND':
      return planSuspend(state, action.decision, action.failIfSuspended ?? false);
    case 'UNBLOCK':
      return planUnblock(state);
  }
};

export const planDriverReactivation = (state: DriverKycState): DriverKycPlan => {
  if (state.userStatus === 'SUSPENDED') return planUnblock(state);

  if (state.userStatus !== 'DEACTIVATED') {
    throw new BadRequestError('Only a suspended or deactivated account can be reactivated.');
  }

  const kycWasSuspended = state.kycStatus === 'SUSPENDED';
  const documentWasSuspended = isSuspendedDocument(state.documentStatus);
  if (kycWasSuspended || documentWasSuspended) {
    return planUnblock({ ...state, userStatus: 'SUSPENDED' });
  }

  let userStatus: UserStatus = state.previousUserStatus ?? 'PENDING_VERIFICATION';
  let note: string | null = null;
  if (userStatus === 'SUSPENDED' || userStatus === 'DEACTIVATED') {
    userStatus = 'PENDING_VERIFICATION';
  }
  if (userStatus === 'ACTIVE' && !mayBeActive(state.kycStatus, state.documentStatus)) {
    userStatus = 'PENDING_VERIFICATION';
    note = `The account was not restored to ACTIVE: KYC is ${state.kycStatus} and the document is ${state.documentStatus ?? 'missing'}. The driver must be approved first.`;
  }

  return {
    outcome: 'APPLIED',
    target: withTarget(state, {
      userStatus,
      previousUserStatus: null,
      previousKycStatus: null,
      previousDocumentStatus: null,
    }),
    reconciliationRequired: false,
    note,
  };
};
