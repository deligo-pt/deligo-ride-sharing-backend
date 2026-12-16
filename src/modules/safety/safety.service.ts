import prisma from '../../config/db';
import { NotificationService } from '../notification/notification.service';
import type { TriggerSosDto, ResolveAlertDto } from './safety.validation';
import { RideService } from '../ride/ride.service';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import { contactNumber } from '../customer/customer.contact.service';
import {
  announceEmergencyRestore,
  lockRideRow,
  restoreFromEmergencyInTx,
} from '../ride/ride.emergency.service';

const triggerSos = async (userId: string, role: string, dto: TriggerSosDto) => {
  const initiator = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      phone: true,
      emergencyContacts: true,
    },
  });

  if (!initiator) throw new NotFoundError('User');

  const emergencyRide = dto.rideId
    ? await RideService.assertCanRaiseEmergency({ id: userId, role }, dto.rideId)
    : null;

  const initiatorName =
    `${initiator.firstName ?? ''} ${initiator.lastName ?? ''}`.trim() || 'Unknown User';

  const initiatorRole = role === 'DRIVER' ? 'DRIVER' : 'CUSTOMER';

  const alert = await prisma.emergencyAlert.create({
    data: {
      initiatorId: userId,
      initiatorRole,
      rideId: dto.rideId ?? null,
      lat: dto.lat,
      lng: dto.lng,
      status: 'ACTIVE',
    },
    include: {
      initiator: {
        select: { id: true, firstName: true, lastName: true, phone: true },
      },
    },
  });

  const rideStatusUpdated = emergencyRide
    ? await RideService.escalateRideToEmergency(emergencyRide, { id: userId, role })
    : false;

  const io = NotificationService.getIo();
  if (io) {
    const mapsLink = `https://maps.google.com/?q=${dto.lat},${dto.lng}`;
    io.to('admin_security_desk').emit('sos_alert', {
      alertId: alert.id,
      initiatorId: userId,
      initiatorName,
      initiatorRole,
      rideId: dto.rideId ?? null,
      lat: dto.lat,
      lng: dto.lng,
      mapsLink,
      status: 'ACTIVE',
      createdAt: alert.createdAt.toISOString(),
    });
    console.info(`[SAFETY] 🚨 sos_alert emitted to admin_security_desk | alertId=${alert.id}`);
  } else {
    console.warn(
      `[SAFETY] Socket.io not initialised — skipping WebSocket broadcast | alertId=${alert.id}`,
    );
  }

  const mapsLink = `https://maps.google.com/?q=${dto.lat},${dto.lng}`;
  const smsBody =
    `🚨 URGENT: ${initiatorName} has triggered an SOS alert on Deligo. ` +
    `Their live location: ${mapsLink}`;

  const deliveries = await Promise.allSettled(
    initiator.emergencyContacts.map(async (contact) => {
      // Inside the async callback, so one unreadable number cannot stop the other messages.
      const number = contactNumber(contact);
      if (!number) throw new Error('Emergency contact has no number');
      return NotificationService.sendSMS(number, smsBody);
    }),
  );
  const smsSentTo = deliveries.filter((delivery) => delivery.status === 'fulfilled').length;
  if (smsSentTo < deliveries.length) {
    console.error(
      `[SAFETY] ❌ ${deliveries.length - smsSentTo} of ${deliveries.length} SOS messages failed | alertId=${alert.id}`,
    );
  }

  return {
    alert,
    smsSentTo,
    rideStatusUpdated,
  };
};

const resolveAlert = async (alertId: string, adminId: string, dto: ResolveAlertDto) => {
  const existing = await prisma.emergencyAlert.findUnique({
    where: { id: alertId },
    select: { id: true, status: true },
  });

  if (!existing) throw new NotFoundError('Emergency alert');

  if (existing.status !== 'ACTIVE')
    throw new BadRequestError('This alert has already been resolved or dismissed.');

  const actor = await prisma.user.findUniqueOrThrow({
    where: { id: adminId },
    select: { role: true },
  });

  // The alert and the ride move together: closing the last alert returns the ride from EMERGENCY.
  const { alert, restored } = await prisma.$transaction(async (tx) => {
    const current = await tx.emergencyAlert.findUniqueOrThrow({
      where: { id: alertId },
      select: { rideId: true },
    });
    if (current.rideId) await lockRideRow(tx, current.rideId);

    const closed = await tx.emergencyAlert.updateMany({
      where: { id: alertId, status: 'ACTIVE' },
      data: { status: dto.status, resolvedById: adminId, notes: dto.notes },
    });
    if (closed.count === 0) {
      throw new BadRequestError('This alert has already been resolved or dismissed.');
    }

    return {
      restored: current.rideId
        ? await restoreFromEmergencyInTx(
            tx,
            current.rideId,
            { id: adminId, role: actor.role },
            `Safety alert closed as ${dto.status}`,
          )
        : null,
      alert: await tx.emergencyAlert.findUniqueOrThrow({
        where: { id: alertId },
        include: {
          initiator: {
            select: { id: true, firstName: true, lastName: true, phone: true },
          },
          resolvedBy: {
            select: { id: true, firstName: true, lastName: true },
          },
        },
      }),
    };
  });

  if (restored) announceEmergencyRestore(restored);
  return alert;
};

const getActiveAlerts = async () => {
  return prisma.emergencyAlert.findMany({
    where: { status: 'ACTIVE' },
    orderBy: { createdAt: 'desc' },
    include: {
      initiator: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          phone: true,
          role: true,
        },
      },
    },
  });
};

export const SafetyService = {
  triggerSos,
  resolveAlert,
  getActiveAlerts,
};
