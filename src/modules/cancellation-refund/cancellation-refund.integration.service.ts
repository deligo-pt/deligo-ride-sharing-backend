import prisma from '../../config/db';
import { CancellationRecorder } from './cancellation.recorder';
import { AdjustmentInstructionService } from './instruction.service';
import { NoShowService } from './no-show.service';
import { announceRefund } from './cancellation-refund.notification';
import { RefundService } from './refund.service';
import { EndedRideSettlementService } from './settlement.service';

/** Consumers of other modules' events. Each re-reads state, so a repeat or a late event is safe. */

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** The ends of a Ride without a trip, and payments confirmed after that. */
const onRideEndedOrPaid = async (payload: Record<string, unknown>): Promise<void> => {
  const rideId = text(payload.rideId);
  if (rideId) await EndedRideSettlementService.settleEndedRide(rideId);
};

/** `ride.completed`: a cancellation that still waited for an administrator can no longer happen. */
const onRideCompleted = async (payload: Record<string, unknown>): Promise<void> => {
  const rideId = text(payload.rideId);
  if (rideId) await CancellationRecorder.closeOvertaken(1, rideId);
};

/** `payment.refund.succeeded` and `payment.refund.failed`, whichever webhook or job confirmed them. */
const onPaymentRefundResult = async (payload: Record<string, unknown>): Promise<void> => {
  const refundId = text(payload.part21RefundId);
  if (!refundId || !(await prisma.refund.findUnique({ where: { id: refundId } }))) return;
  const refund = await RefundService.synchronise(refundId);
  announceRefund(refund.id);
  await EndedRideSettlementService.finalizeFee(refund.rideId);
};

const onDriverArrived = async (payload: Record<string, unknown>): Promise<void> => {
  const rideId = text(payload.rideId);
  if (rideId) await NoShowService.recordWaitingStarted(rideId);
};

const onCancellationRecorded = async (payload: Record<string, unknown>): Promise<void> => {
  const rideId = text(payload.rideId);
  if (rideId) await AdjustmentInstructionService.deliverForRide(rideId);
};

export const CancellationRefundIntegrationService = {
  onRideEndedOrPaid,
  onRideCompleted,
  onPaymentRefundResult,
  onDriverArrived,
  onCancellationRecorded,
};
