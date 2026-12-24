import type { MakerCheckerActionType } from '@prisma/client';
import { approvalError } from './approval.errors';
import type { ApprovalExecutor } from './approval.types';

const executors = new Map<string, ApprovalExecutor>();

const keyOf = (actionType: MakerCheckerActionType, subjectType?: string): string =>
  subjectType ? `${actionType}:${subjectType}` : actionType;

export const registerApprovalExecutor = (executor: ApprovalExecutor): void => {
  const key = keyOf(executor.actionType, executor.subjectType);
  const existing = executors.get(key);
  if (existing && existing !== executor) {
    throw new Error(`An executor for ${key} is already registered`);
  }
  executors.set(key, executor);
};

/** No executor, no action: an unknown type is refused (spec 5.1 rule 3). */
export const approvalExecutor = (
  actionType: MakerCheckerActionType,
  subjectType?: string,
): ApprovalExecutor => {
  const executor = executors.get(keyOf(actionType, subjectType)) ?? executors.get(actionType);
  if (!executor) throw approvalError('ADMIN_APPROVAL_ACTION_UNKNOWN');
  return executor;
};

export const listApprovalExecutors = (): ApprovalExecutor[] => [...executors.values()];
