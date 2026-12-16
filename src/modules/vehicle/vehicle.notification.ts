import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import type { VehicleDetailRow } from './vehicle.util';

export const systemVehicleActor = { id: null, role: 'SYSTEM' } as const;

/**
 * Notifies the Operator owner and, by default, the currently assigned Driver. A single user gets
 * one notification even when they are both parties. Delivery failures never fail the business
 * transaction.
 */
export const notifyVehicleParties = (
  vehicle: VehicleDetailRow,
  title: string,
  message: string,
  data: Record<string, unknown>,
  options: { includeDriver?: boolean } = {},
): void => {
  const includeDriver = options.includeDriver ?? true;
  const userIds = new Set<string>();

  const operatorUserId = vehicle.tvdeOperator?.userId;
  if (operatorUserId) userIds.add(operatorUserId);

  const driverUserId = vehicle.assignments[0]?.driverProfile.user?.id;
  if (includeDriver && driverUserId) userIds.add(driverUserId);

  for (const userId of userIds) {
    void NotificationService.dispatch({
      userId,
      type: 'SYSTEM',
      title,
      message,
      data: {
        vehicleId: vehicle.id,
        ...data,
      },
    }).catch(logNotificationFailure('vehicle-notification'));
  }
};
