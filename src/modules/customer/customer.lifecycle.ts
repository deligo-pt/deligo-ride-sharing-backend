import type { RideStatus } from '@prisma/client';
import prisma from '../../config/db';
import { ConfigProvider } from '../settings/config.provider';
import { customerError } from './customer.errors';
import {
  assertTransition,
  assertVersion,
  lockCustomer,
  publishCustomerStatusChanged,
  writeStatus,
} from './customer.status';
import type { DeactivateDto } from './customer.validation';

/**
 * Deactivation, reactivation and anonymization (spec 7). Modules that hold something open for a
 * Customer register a participant that answers one read-only question; none of them hands over data.
 */

export type CustomerWorkflow = 'DEACTIVATION' | 'ERASURE';

export type ObligationCode =
  'ACTIVE_RIDE' | 'SCHEDULED_RIDE' | 'WALLET_BALANCE_NONZERO' | 'PARTICIPANT_UNAVAILABLE';

export interface Obligation {
  module: string;
  code: ObligationCode;
  severity: 'BLOCKING' | 'ADVISORY';
  resolution: 'WAIT' | 'CUSTOMER_ACTION' | 'ADMIN_ACTION';
  /** An id only, never a name or an amount. */
  referenceId?: string;
}

export interface CustomerLifecycleParticipant {
  readonly module: string;
  assess(customerId: string, workflow: CustomerWorkflow): Promise<Obligation[]>;
}

const ASSESS_TIMEOUT_MS = 2_000;
const participants = new Map<string, CustomerLifecycleParticipant>();

export const CustomerLifecycleRegistry = {
  register(participant: CustomerLifecycleParticipant): void {
    participants.set(participant.module, participant);
  },
};

const OPEN_RIDE_STATUSES: RideStatus[] = [
  'SCHEDULED',
  'REQUESTED',
  'SEARCHING',
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'IN_PROGRESS',
  'ACCEPTED',
  'EMERGENCY',
];

CustomerLifecycleRegistry.register({
  module: 'rides',
  async assess(customerId, workflow) {
    const rides = await prisma.ride.findMany({
      where: { customerId, status: { in: OPEN_RIDE_STATUSES } },
      select: { id: true, status: true },
      take: 20,
    });
    // A scheduled ride blocks deactivation too: nothing cancels it on a status change yet.
    const obligations: Obligation[] = rides.map((ride) => ({
      module: 'rides',
      code: ride.status === 'SCHEDULED' ? 'SCHEDULED_RIDE' : 'ACTIVE_RIDE',
      severity: 'BLOCKING',
      resolution: ride.status === 'SCHEDULED' ? 'CUSTOMER_ACTION' : 'WAIT',
      referenceId: ride.id,
    }));
    // The recurring engine books nothing for a Customer who is not ACTIVE.
    const recurring = await prisma.recurringRideProfile.findMany({
      where: { customerId, isActive: true },
      select: { id: true },
      take: 20,
    });
    for (const profile of recurring) {
      obligations.push({
        module: 'rides',
        code: 'SCHEDULED_RIDE',
        severity: workflow === 'ERASURE' ? 'BLOCKING' : 'ADVISORY',
        resolution: 'CUSTOMER_ACTION',
        referenceId: profile.id,
      });
    }
    return obligations;
  },
});

CustomerLifecycleRegistry.register({
  module: 'wallet',
  async assess(customerId, workflow) {
    const funded = await prisma.wallet.findFirst({
      where: {
        OR: [{ balance: { gt: 0 } }, { reservedBalance: { gt: 0 } }, { pendingBalance: { gt: 0 } }],
        user: { customerProfile: { id: customerId } },
      },
      select: { id: true },
    });
    if (!funded) return [];
    return [
      {
        module: 'wallet',
        code: 'WALLET_BALANCE_NONZERO',
        severity: workflow === 'ERASURE' ? 'BLOCKING' : 'ADVISORY',
        resolution: 'ADMIN_ACTION',
        referenceId: funded.id,
      },
    ];
  },
});

/** A participant that fails or is slow blocks the workflow. */
const ask = async (
  participant: CustomerLifecycleParticipant,
  customerId: string,
  workflow: CustomerWorkflow,
): Promise<Obligation[]> => {
  const unavailable: Obligation[] = [
    {
      module: participant.module,
      code: 'PARTICIPANT_UNAVAILABLE',
      severity: 'BLOCKING',
      resolution: 'WAIT',
    },
  ];
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      participant.assess(customerId, workflow),
      new Promise<Obligation[]>((resolve) => {
        timer = setTimeout(() => resolve(unavailable), ASSESS_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    console.error(
      `[customer] ${participant.module} could not assess:`,
      err instanceof Error ? err.message.split('\n')[0] : 'unknown error',
    );
    return unavailable;
  } finally {
    clearTimeout(timer);
  }
};

const assess = async (customerId: string, workflow: CustomerWorkflow): Promise<Obligation[]> =>
  (
    await Promise.all(
      [...participants.values()].map((participant) => ask(participant, customerId, workflow)),
    )
  ).flat();

const assertNotBlocked = async (customerId: string): Promise<void> => {
  const blocking = (await assess(customerId, 'DEACTIVATION')).filter(
    (obligation) => obligation.severity === 'BLOCKING',
  );
  if (blocking.length === 0) return;
  throw customerError(
    'CUSTOMER_DEACTIVATION_BLOCKED',
    'Something is still open on this account.',
    blocking.map((obligation) => ({ path: obligation.code, message: obligation.resolution })),
  );
};

const deactivationCheck = async (customerId: string) => {
  const obligations = await assess(customerId, 'DEACTIVATION');
  return {
    canDeactivate: obligations.every((obligation) => obligation.severity !== 'BLOCKING'),
    obligations,
  };
};

/** C9. */
const deactivateSelf = async (customerId: string, userId: string, input: DeactivateDto) => {
  if (!(await ConfigProvider.getBoolean('customers.self_deactivation.enabled'))) {
    throw customerError('CUSTOMER_DEACTIVATION_UNAVAILABLE', 'Deactivation is not available yet.');
  }
  if (input.deactivateAccount) {
    throw customerError(
      'CUSTOMER_OPERATION_NOT_ALLOWED',
      'Closing the whole account is not available here yet.',
    );
  }
  return prisma.$transaction(async (tx) => {
    const row = await lockCustomer(tx, customerId);
    assertTransition(row, ['ACTIVE']);
    assertVersion(row, input.version);
    await assertNotBlocked(customerId);
    return writeStatus(tx, customerId, {
      to: 'DEACTIVATED',
      source: 'SELF',
      reasonCode: input.reasonCode ?? null,
      actorUserId: userId,
    });
  });
};

/** C11: only what the Customer closed themselves. */
const reactivateSelf = async (customerId: string, userId: string, version: number) =>
  prisma.$transaction(async (tx) => {
    const row = await lockCustomer(tx, customerId);
    assertTransition(row, ['DEACTIVATED']);
    if (row.statusSource !== 'SELF' || row.user.status !== 'ACTIVE') {
      throw customerError(
        'CUSTOMER_REACTIVATION_NOT_ALLOWED',
        'This account cannot be reactivated here. Please contact support.',
      );
    }
    assertVersion(row, version);
    return writeStatus(tx, customerId, {
      to: 'ACTIVE',
      source: 'SELF',
      reasonCode: null,
      actorUserId: userId,
    });
  });

/** Authentication's `ErasureBlockerProvider`: what stops this User's data from being erased. */
const findBlockers = async (userId: string): Promise<ObligationCode[]> => {
  const row = await prisma.customerProfile.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (!row) return [];
  const obligations = await assess(row.id, 'ERASURE');
  return [
    ...new Set(
      obligations.filter((o) => o.severity === 'BLOCKING').map((obligation) => obligation.code),
    ),
  ];
};

/**
 * The anonymization routine (spec 7.7). Irreversible and safe to repeat. It keeps the Customer row,
 * whose ids keep financial history valid, and does nothing while something is still open.
 */
const anonymize = async (
  customerId: string,
): Promise<{ anonymized: boolean; blockers: ObligationCode[] }> =>
  prisma.$transaction(async (tx) => {
    const row = await lockCustomer(tx, customerId);
    if (row.anonymizedAt) return { anonymized: true, blockers: [] };
    const blockers = (await assess(customerId, 'ERASURE'))
      .filter((obligation) => obligation.severity === 'BLOCKING')
      .map((obligation) => obligation.code);
    if (blockers.length > 0) return { anonymized: false, blockers: [...new Set(blockers)] };

    // One statement: the database accepts the terminal status only with the names already gone.
    const erased = await tx.customerProfile.update({
      where: { id: customerId },
      data: {
        accountStatus: 'DELETED_ANONYMIZED',
        statusSource: 'ERASURE',
        statusReasonCode: 'ERASED',
        statusChangedAt: new Date(),
        statusChangedByUserId: null,
        version: { increment: 1 },
        firstName: null,
        lastName: null,
        anonymizedAt: new Date(),
        homeAddress: null,
        workAddress: null,
        emergencyContactNumber: null,
      },
    });
    await publishCustomerStatusChanged(tx, erased, row.accountStatus);
    await tx.customerAddress.deleteMany({ where: { customerId } });
    await tx.emergencyContact.deleteMany({ where: { userId: row.userId } });
    await tx.customerPreference.deleteMany({ where: { customerId } });
    return { anonymized: true, blockers: [] };
  });

export const CustomerLifecycleService = {
  assess,
  assertNotBlocked,
  deactivationCheck,
  deactivateSelf,
  reactivateSelf,
  findBlockers,
  anonymize,
};
