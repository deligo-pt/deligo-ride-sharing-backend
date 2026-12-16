import type { MakerCheckerActionType } from '@prisma/client';
import { approvalError } from './approval.errors';
import type { ApprovalExecutor } from './approval.types';

const executors = new Map<MakerCheckerActionType, ApprovalExecutor>();

export const registerApprovalExecutor = (executor: ApprovalExecutor): void => {
  const existing = executors.get(executor.actionType);
  if (existing && existing !== executor) {
    throw new Error(`An executor for ${executor.actionType} is already registered`);
  }
  executors.set(executor.actionType, executor);
};

/** No executor, no action: an unknown type is refused (spec 5.1 rule 3). */
export const approvalExecutor = (actionType: MakerCheckerActionType): ApprovalExecutor => {
  const executor = executors.get(actionType);
  if (!executor) throw approvalError('ADMIN_APPROVAL_ACTION_UNKNOWN');
  return executor;
};

export const listApprovalExecutors = (): ApprovalExecutor[] => [...executors.values()];
