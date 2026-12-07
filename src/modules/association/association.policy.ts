/**
 * The Driver-Operator association lifecycle policy. Pure: no database, no Prisma Client (type-only
 * imports), no Redis, queue, storage, mail or network, and no input is mutated.
 *
 * It answers "is this change allowed in this state?". It does NOT answer "may this person do it?":
 * authorisation is the caller's job and is not represented here. The caller must also read every
 * input under the driver's user-row lock, in the same transaction as the write.
 *
 * Only approved rules are encoded. Rejecting, withdrawing, suspending and terminating are not
 * decided yet (who may do it, with which reason), so they are refused as ACTION_NOT_SUPPORTED, and
 * so is everything else that is not listed here.
 *
 *  (new)      -> PENDING   invitation accepted          REQUESTED
 *  PENDING    -> PENDING   contract version assigned    CONTRACT_ASSIGNED
 *  PENDING    -> ACTIVE    both parties accepted it     ACTIVATED
 *  SUSPENDED  -> ACTIVE    reinstated, not re-gated     REINSTATED
 */
import type {
  AssociationEventType,
  ContractAcceptanceParty,
  DriverOperatorAssociationStatus,
  OperatorStatus,
} from '@prisma/client';

export const MAX_PENDING_ASSOCIATIONS_PER_DRIVER = 5;

const REASONS = {
  ACTION_NOT_SUPPORTED: 'This association action is not supported.',
  INVITATION_OPERATOR_MISMATCH: 'The invitation belongs to a different operator.',
  PENDING_ALREADY_EXISTS: 'The driver already has a pending association with this operator.',
  PENDING_LIMIT_REACHED: `A driver can have at most ${MAX_PENDING_ASSOCIATIONS_PER_DRIVER} pending associations.`,
  ASSOCIATION_NOT_PENDING: 'The association is not pending.',
  ASSOCIATION_NOT_SUSPENDED: 'The association is not suspended.',
  OPERATOR_NOT_APPROVED: 'The operator is not approved.',
  DRIVER_HAS_LIVE_ASSOCIATION: 'The driver already has an active or suspended association.',
  CONTRACT_NOT_ASSIGNED: 'No contract version is assigned to the association.',
  CONTRACT_NOT_ASSIGNED_VERSION: 'The contract is not the version assigned to the association.',
  CONTRACT_OPERATOR_MISMATCH: 'The contract belongs to a different operator.',
  DRIVER_ACCEPTANCE_MISSING: 'The driver has not accepted the assigned contract version.',
  DRIVER_ACCEPTANCE_NOT_BY_DRIVER:
    'The driver acceptance was not made by the driver of this association.',
  OPERATOR_ACCEPTANCE_MISSING: 'The operator has not accepted the assigned contract version.',
  ACCEPTANCE_SNAPSHOT_MISMATCH: 'An acceptance does not match the assigned contract version.',
} as const;

export type AssociationReasonCode = keyof typeof REASONS;

export interface AssociationReason {
  code: AssociationReasonCode;
  message: string;
}

export interface AssociationTransition {
  allowed: true;
  /** null: the association does not exist yet. */
  fromStatus: DriverOperatorAssociationStatus | null;
  toStatus: DriverOperatorAssociationStatus;
  eventType: AssociationEventType;
}

export interface AssociationDenial {
  allowed: false;
  reasons: AssociationReason[];
}

export type AssociationDecision = AssociationTransition | AssociationDenial;

export interface PolicyAssociation {
  id: string;
  tvdeOperatorId: string;
  driverUserId: string;
  status: DriverOperatorAssociationStatus;
  contractId: string | null;
}

export interface PolicyContract {
  id: string;
  tvdeOperatorId: string;
  version: number;
  contentSha256: string;
}

export interface PolicyAcceptance {
  associationId: string;
  contractId: string;
  party: ContractAcceptanceParty;
  acceptedByUserId: string;
  contractVersionSnapshot: number;
  contentSha256Snapshot: string;
}

const deny = (...codes: AssociationReasonCode[]): AssociationDenial => ({
  allowed: false,
  reasons: codes.map((code) => ({ code, message: REASONS[code] })),
});

const allow = (
  fromStatus: DriverOperatorAssociationStatus | null,
  toStatus: DriverOperatorAssociationStatus,
  eventType: AssociationEventType,
): AssociationTransition => ({ allowed: true, fromStatus, toStatus, eventType });

/**
 * Accepting an invitation creates a PENDING association, never an ACTIVE one. Whether the
 * invitation itself is usable (status, expiry, e-mail match) is NOT checked here.
 * `driverAssociations` is every association the driver already has.
 */
export const planPendingFromInvitation = (input: {
  invitationOperatorId: string;
  tvdeOperatorId: string;
  driverAssociations: readonly {
    tvdeOperatorId: string;
    status: DriverOperatorAssociationStatus;
  }[];
}): AssociationDecision => {
  const codes: AssociationReasonCode[] = [];
  const pending = input.driverAssociations.filter((a) => a.status === 'PENDING');

  if (input.invitationOperatorId !== input.tvdeOperatorId) {
    codes.push('INVITATION_OPERATOR_MISMATCH');
  }
  if (pending.some((a) => a.tvdeOperatorId === input.tvdeOperatorId)) {
    codes.push('PENDING_ALREADY_EXISTS');
  }
  if (pending.length >= MAX_PENDING_ASSOCIATIONS_PER_DRIVER) codes.push('PENDING_LIMIT_REACHED');

  return codes.length > 0 ? deny(...codes) : allow(null, 'PENDING', 'REQUESTED');
};

/**
 * Why the assigned contract version is not yet accepted by both parties (empty: it is). Only
 * acceptances of THIS association and THIS contract count, so an acceptance of an older version, or
 * of the same version for another driver, never does. Whether the OPERATOR acceptor was authorised
 * for the operator is an authorisation question and is not checked here.
 */
export const contractAcceptanceProblems = (
  association: Readonly<PolicyAssociation>,
  contract: Readonly<PolicyContract> | null,
  acceptances: readonly Readonly<PolicyAcceptance>[],
): AssociationReasonCode[] => {
  if (association.contractId === null) return ['CONTRACT_NOT_ASSIGNED'];
  if (contract === null || contract.id !== association.contractId) {
    return ['CONTRACT_NOT_ASSIGNED_VERSION'];
  }
  if (contract.tvdeOperatorId !== association.tvdeOperatorId) return ['CONTRACT_OPERATOR_MISMATCH'];

  const relevant = acceptances.filter(
    (a) => a.associationId === association.id && a.contractId === contract.id,
  );
  const driver = relevant.find((a) => a.party === 'DRIVER');
  const operator = relevant.find((a) => a.party === 'OPERATOR');
  const codes: AssociationReasonCode[] = [];

  if (!driver) codes.push('DRIVER_ACCEPTANCE_MISSING');
  else if (driver.acceptedByUserId !== association.driverUserId) {
    codes.push('DRIVER_ACCEPTANCE_NOT_BY_DRIVER');
  }
  if (!operator) codes.push('OPERATOR_ACCEPTANCE_MISSING');
  if (
    relevant.some(
      (a) =>
        a.contractVersionSnapshot !== contract.version ||
        a.contentSha256Snapshot !== contract.contentSha256,
    )
  ) {
    codes.push('ACCEPTANCE_SNAPSHOT_MISMATCH');
  }
  return codes;
};

export interface ActivationContext {
  operatorStatus: OperatorStatus;
  /** The contract row `association.contractId` points at, or null when there is none. */
  contract: Readonly<PolicyContract> | null;
  acceptances: readonly Readonly<PolicyAcceptance>[];
  /** The driver's associations; the one being activated may be included. */
  driverAssociations: readonly { id: string; status: DriverOperatorAssociationStatus }[];
}

/**
 * PENDING -> ACTIVE, the only contract-gated change. The write must also set `driverConsentAt`
 * and `operatorApprovedAt` (a database CHECK requires both for ACTIVE).
 */
export const planActivation = (
  association: Readonly<PolicyAssociation>,
  context: Readonly<ActivationContext>,
): AssociationDecision => {
  if (association.status !== 'PENDING') return deny('ASSOCIATION_NOT_PENDING');

  const codes: AssociationReasonCode[] = [];
  if (context.operatorStatus !== 'APPROVED') codes.push('OPERATOR_NOT_APPROVED');
  if (
    context.driverAssociations.some(
      (a) => a.id !== association.id && (a.status === 'ACTIVE' || a.status === 'SUSPENDED'),
    )
  ) {
    codes.push('DRIVER_HAS_LIVE_ASSOCIATION');
  }
  codes.push(...contractAcceptanceProblems(association, context.contract, context.acceptances));

  return codes.length > 0 ? deny(...codes) : allow('PENDING', 'ACTIVE', 'ACTIVATED');
};

/**
 * SUSPENDED -> ACTIVE. Deliberately takes no contract or acceptance input: reinstatement is not a
 * new activation, and legacy associations without acceptance records stay reinstatable.
 */
export const planReinstatement = (
  association: Readonly<Pick<PolicyAssociation, 'status'>>,
): AssociationDecision =>
  association.status === 'SUSPENDED'
    ? allow('SUSPENDED', 'ACTIVE', 'REINSTATED')
    : deny('ASSOCIATION_NOT_SUSPENDED');

/**
 * Assigning a contract version, defined for PENDING associations only. The status does not change,
 * and acceptances of a previously assigned version stop counting (see contractAcceptanceProblems).
 */
export const planContractAssignment = (
  association: Readonly<PolicyAssociation>,
  contract: Readonly<PolicyContract>,
): AssociationDecision => {
  if (association.status !== 'PENDING') return deny('ASSOCIATION_NOT_PENDING');
  if (contract.tvdeOperatorId !== association.tvdeOperatorId) {
    return deny('CONTRACT_OPERATOR_MISMATCH');
  }
  return allow('PENDING', 'PENDING', 'CONTRACT_ASSIGNED');
};

/**
 * What publishing a new contract version does to an association that already exists: nothing. The
 * status and the assigned version stay, and no acceptance becomes newly required.
 */
export const effectOfContractPublication = (
  association: Readonly<Pick<PolicyAssociation, 'status' | 'contractId'>>,
): {
  status: DriverOperatorAssociationStatus;
  contractId: string | null;
  createsAcceptanceRequirement: false;
} => ({
  status: association.status,
  contractId: association.contractId,
  createsAcceptanceRequirement: false,
});

export type AssociationAction =
  | ({ type: 'ACTIVATE' } & ActivationContext)
  | { type: 'REINSTATE' }
  | { type: 'ASSIGN_CONTRACT'; contract: Readonly<PolicyContract> };

/** The single entry point for changes to an existing association. Fails closed. */
export const planAssociationAction = (
  association: Readonly<PolicyAssociation>,
  action: Readonly<AssociationAction>,
): AssociationDecision => {
  switch (action.type) {
    case 'ACTIVATE':
      return planActivation(association, action);
    case 'REINSTATE':
      return planReinstatement(association);
    case 'ASSIGN_CONTRACT':
      return planContractAssignment(association, action.contract);
    default:
      return deny('ACTION_NOT_SUPPORTED');
  }
};
