import { AppError } from '../../utils/errors';

/** Admin & Super Admin spec 12.1. */
const CODES = {
  ADMIN_APPROVAL_NOT_FOUND: [404, 'Approval request not found.'],
  ADMIN_APPROVAL_NOT_PENDING: [409, 'This request has already been decided, expired or cancelled.'],
  ADMIN_APPROVAL_ALREADY_PENDING: [409, 'A request for this is already awaiting approval.'],
  ADMIN_APPROVAL_EXPIRED: [409, 'This request has expired.'],
  ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN: [403, 'You cannot decide your own request.'],
  ADMIN_APPROVAL_SUBJECT_SELF_FORBIDDEN: [403, 'You cannot decide a request about yourself.'],
  ADMIN_APPROVAL_NOT_ELIGIBLE: [403, 'You may not decide this request.'],
  ADMIN_APPROVER_UNAVAILABLE: [409, 'No other administrator is able to approve this.'],
  ADMIN_APPROVAL_PAYLOAD_CHANGED: [409, 'The request is not the one you reviewed. Reload it.'],
  ADMIN_APPROVAL_STALE: [409, 'What the request is about has changed. It must be submitted again.'],
  ADMIN_APPROVAL_EXECUTION_FAILED: [500, 'The approved action could not be carried out.'],
  ADMIN_APPROVAL_POLICY_UNAVAILABLE: [503, 'The approval policy could not be read.'],
  ADMIN_APPROVAL_ACTION_UNKNOWN: [422, 'This action cannot be submitted for approval.'],
  ADMIN_APPROVAL_CANCEL_FORBIDDEN: [403, 'Only the maker may cancel this request.'],
  ADMIN_IDEMPOTENCY_CONFLICT: [409, 'This idempotency key was used for a different request.'],
} as const;

export type ApprovalErrorCode = keyof typeof CODES;

export const approvalError = (code: ApprovalErrorCode, message?: string): AppError => {
  const [status, fallback] = CODES[code];
  return new AppError(message ?? fallback, status, code);
};
