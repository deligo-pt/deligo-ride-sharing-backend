import type { MakerCheckerActionType } from '@prisma/client';
import { getEffectivePermissionRisk } from '../admin/admin-permission.registry';
import { approvalError } from './approval.errors';
import type { GateDecision } from './approval.types';

/**
 * Whether an action needs a second administrator (spec 5.4). It decides only; it never executes.
 * The domain asks before it changes anything. Anything it cannot decide needs approval.
 */

export type GateQuestion =
  | { actionType: 'RIDE_EXCEPTIONAL_TERMINATION' }
  | { actionType: 'ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE'; addedCodes: readonly string[] }
  | { actionType: 'SETTING_CHANGE'; settingKey: string; definitionRequiresApproval: boolean }
  | { actionType: MakerCheckerActionType };

const failSafe: GateDecision = {
  requiresApproval: true,
  mode: 'ALWAYS',
  reasonCode: 'ALWAYS',
  policySnapshot: {},
};

const decide = (question: GateQuestion): GateDecision => {
  if ('addedCodes' in question) {
    const tier3 = question.addedCodes.filter(
      (code) => getEffectivePermissionRisk(code).tier === 'T3',
    );
    return {
      requiresApproval: tier3.length > 0,
      mode: 'RULE',
      reasonCode: tier3.length > 0 ? 'RULE_MATCHED' : 'BELOW_THRESHOLD',
      policySnapshot: { rule: 'ADDS_TIER_3_CODE', tier3Codes: tier3 },
    };
  }
  if ('definitionRequiresApproval' in question) {
    return {
      requiresApproval: question.definitionRequiresApproval,
      mode: 'DEFINITION',
      reasonCode: question.definitionRequiresApproval ? 'DEFINITION_REQUIRES' : 'BELOW_THRESHOLD',
      policySnapshot: { settingKey: question.settingKey },
    };
  }
  return failSafe;
};

export const ApprovalGate = {
  evaluate(question: GateQuestion): GateDecision {
    try {
      return decide(question);
    } catch (err) {
      console.error('[approvals] The gate could not be evaluated', err);
      throw approvalError('ADMIN_APPROVAL_POLICY_UNAVAILABLE');
    }
  },
};
