import type { RideStatus } from '@prisma/client';
import type { TransactionClient } from '../../config/db';

/**
 * What a Driver still has open (Part 4 addendum §4A.8). Each module answers one read-only question
 * and hands over no data. A module built later (payouts) registers its own provider. A provider that
 * throws fails the whole transition, so nothing is closed on incomplete information.
 */
export type DriverWorkflow = 'DEACTIVATION' | 'ERASURE';

export interface DriverObligation {
  code: string;
  severity: 'BLOCKING' | 'ADVISORY';
  resolution: 'WAIT' | 'DRIVER_ACTION' | 'ADMIN_ACTION';
}

export interface DriverObligationProvider {
  readonly module: string;
  findObligations(
    db: TransactionClient,
    driverId: string,
    workflow: DriverWorkflow,
  ): Promise<DriverObligation[]>;
}

const providers = new Map<string, DriverObligationProvider>();

export const DriverObligationRegistry = {
  register(provider: DriverObligationProvider): void {
    providers.set(provider.module, provider);
  },
};

/** A ride assigned to the Driver that has not ended. */
export const ACTIVE_DRIVER_RIDE_STATUSES: RideStatus[] = [
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'IN_PROGRESS',
  'ACCEPTED',
  'EMERGENCY',
];

const one = (
  found: unknown,
  code: string,
  severity: DriverObligation['severity'],
  resolution: DriverObligation['resolution'],
): DriverObligation[] => (found ? [{ code, severity, resolution }] : []);

/** Deactivation keeps the thing; erasure has to wait for it to be closed. */
const blocksErasure = (workflow: DriverWorkflow): DriverObligation['severity'] =>
  workflow === 'ERASURE' ? 'BLOCKING' : 'ADVISORY';

DriverObligationRegistry.register({
  module: 'rides',
  async findObligations(db, driverId) {
    const ride = await db.ride.findFirst({
      where: { driverProfileId: driverId, status: { in: ACTIVE_DRIVER_RIDE_STATUSES } },
      select: { id: true },
    });
    return one(ride, 'ACTIVE_RIDE', 'BLOCKING', 'WAIT');
  },
});

DriverObligationRegistry.register({
  module: 'dispatch',
  async findObligations(db, driverId) {
    const offer = await db.rideOffer.findFirst({
      where: { driverProfileId: driverId, status: 'SENT' },
      select: { id: true },
    });
    return one(offer, 'LIVE_DISPATCH_OFFER', 'ADVISORY', 'WAIT');
  },
});

DriverObligationRegistry.register({
  module: 'association',
  async findObligations(db, driverId) {
    const association = await db.driverOperatorAssociation.findFirst({
      where: { driverProfileId: driverId, status: 'ACTIVE' },
      select: { id: true },
    });
    return one(association, 'ACTIVE_OPERATOR_ASSOCIATION', 'ADVISORY', 'DRIVER_ACTION');
  },
});

DriverObligationRegistry.register({
  module: 'assignment',
  async findObligations(db, driverId) {
    const assignment = await db.driverVehicleAssignment.findFirst({
      where: { driverProfileId: driverId, status: 'ACTIVE' },
      select: { id: true },
    });
    return one(assignment, 'ACTIVE_VEHICLE_ASSIGNMENT', 'ADVISORY', 'ADMIN_ACTION');
  },
});

DriverObligationRegistry.register({
  module: 'wallet',
  async findObligations(db, driverId, workflow) {
    const funded = await db.wallet.findFirst({
      where: { balance: { gt: 0 }, user: { driverProfile: { id: driverId } } },
      select: { id: true },
    });
    return one(funded, 'EARNINGS_AVAILABLE', blocksErasure(workflow), 'ADMIN_ACTION');
  },
});

DriverObligationRegistry.register({
  module: 'support',
  async findObligations(db, driverId, workflow) {
    const ticket = await db.supportTicket.findFirst({
      where: {
        user: { driverProfile: { id: driverId } },
        status: { in: ['OPEN', 'IN_PROGRESS'] },
        isDeleted: false,
      },
      select: { id: true },
    });
    return one(ticket, 'OPEN_SUPPORT_REQUEST', blocksErasure(workflow), 'WAIT');
  },
});

export const findDriverObligations = async (
  db: TransactionClient,
  driverId: string,
  workflow: DriverWorkflow,
): Promise<DriverObligation[]> => {
  const found: DriverObligation[] = [];
  // One at a time: a transaction has one connection.
  for (const provider of providers.values()) {
    found.push(...(await provider.findObligations(db, driverId, workflow)));
  }
  return found;
};
