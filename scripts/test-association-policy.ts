/**
 * The Driver-Operator association policy (src/modules/association/association.policy.ts). Pure: no
 * database, no Redis, no network, no .env.
 *
 *   npm run test:association-policy
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  contractAcceptanceProblems,
  effectOfContractPublication,
  MAX_PENDING_ASSOCIATIONS_PER_DRIVER,
  planActivation,
  planAssociationAction,
  planContractAssignment,
  planPendingFromInvitation,
  planReinstatement,
  type ActivationContext,
  type AssociationAction,
  type AssociationDecision,
  type PolicyAcceptance,
  type PolicyAssociation,
  type PolicyContract,
} from '../src/modules/association/association.policy';

let passed = 0;
let failed = 0;
const test = (name: string, fn: () => void): void => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${(err as Error).message.split('\n').join('\n    ')}`);
  }
};

/** Frozen fixtures: a policy that mutated an input would throw. */
const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

const STATUSES = ['PENDING', 'ACTIVE', 'SUSPENDED', 'REJECTED', 'TERMINATED'] as const;

const v1: PolicyContract = deepFreeze({
  id: 'contract-v1',
  tvdeOperatorId: 'op-1',
  version: 1,
  contentSha256: 'a'.repeat(64),
});
const v2: PolicyContract = deepFreeze({
  ...v1,
  id: 'contract-v2',
  version: 2,
  contentSha256: 'b'.repeat(64),
});
const foreign: PolicyContract = deepFreeze({ ...v1, tvdeOperatorId: 'op-2' });

const pending: PolicyAssociation = deepFreeze({
  id: 'assoc-1',
  tvdeOperatorId: 'op-1',
  driverUserId: 'driver-user',
  status: 'PENDING',
  contractId: v1.id,
});
const inStatus = (status: PolicyAssociation['status']): PolicyAssociation =>
  deepFreeze({ ...pending, status });

const acceptance = (
  party: 'DRIVER' | 'OPERATOR',
  contract: PolicyContract = v1,
  changes: Partial<PolicyAcceptance> = {},
): PolicyAcceptance =>
  deepFreeze({
    associationId: pending.id,
    contractId: contract.id,
    party,
    acceptedByUserId: party === 'DRIVER' ? 'driver-user' : 'operator-user',
    contractVersionSnapshot: contract.version,
    contentSha256Snapshot: contract.contentSha256,
    ...changes,
  });
const both = deepFreeze([acceptance('DRIVER'), acceptance('OPERATOR')]);

const context = (changes: Partial<ActivationContext> = {}): ActivationContext =>
  deepFreeze({
    operatorStatus: 'APPROVED',
    contract: v1,
    acceptances: both,
    driverAssociations: [{ id: pending.id, status: 'PENDING' as const }],
    ...changes,
  });

const codes = (decision: AssociationDecision): string[] =>
  decision.allowed ? [] : decision.reasons.map((r) => r.code);
const denied = (decision: AssociationDecision, ...expected: string[]): void => {
  assert.equal(decision.allowed, false, 'expected a denial');
  assert.deepEqual(codes(decision), expected);
};
const transition = (decision: AssociationDecision) => {
  assert.equal(decision.allowed, true, `expected allowed, got ${codes(decision).join(',')}`);
  return decision.allowed ? [decision.fromStatus, decision.toStatus, decision.eventType] : [];
};

console.log('\nCreation from an invitation');
const others = (count: number, status: PolicyAssociation['status'] = 'PENDING') =>
  Array.from({ length: count }, (_, i) => ({ tvdeOperatorId: `other-${i}`, status }));
const create = (
  driverAssociations: { tvdeOperatorId: string; status: PolicyAssociation['status'] }[] = [],
  invitationOperatorId = 'op-1',
) =>
  planPendingFromInvitation(
    deepFreeze({ invitationOperatorId, tvdeOperatorId: 'op-1', driverAssociations }),
  );

test('accepting an invitation yields PENDING (never ACTIVE) and a REQUESTED event', () => {
  assert.deepEqual(transition(create()), [null, 'PENDING', 'REQUESTED']);
});
test('the invitation must belong to the same operator', () => {
  denied(create([], 'op-2'), 'INVITATION_OPERATOR_MISMATCH');
});
test('the limit is five: the fifth pending association is allowed, the sixth is not', () => {
  assert.equal(MAX_PENDING_ASSOCIATIONS_PER_DRIVER, 5);
  assert.equal(create(others(4)).allowed, true);
  denied(create(others(5)), 'PENDING_LIMIT_REACHED');
  denied(create(others(6)), 'PENDING_LIMIT_REACHED');
});
test('only PENDING associations count towards the limit', () => {
  const closed = [
    ...others(10, 'REJECTED'),
    ...others(10, 'TERMINATED'),
    ...others(1, 'ACTIVE'),
    ...others(4),
  ];
  assert.equal(create(closed).allowed, true);
});
test('a second pending association with the same operator is refused', () => {
  denied(create([{ tvdeOperatorId: 'op-1', status: 'PENDING' }]), 'PENDING_ALREADY_EXISTS');
  assert.equal(create([{ tvdeOperatorId: 'op-1', status: 'TERMINATED' }]).allowed, true);
});

console.log('\nActivation (PENDING -> ACTIVE)');
test('both parties accepted the assigned version: allowed', () => {
  assert.deepEqual(transition(planActivation(pending, context())), [
    'PENDING',
    'ACTIVE',
    'ACTIVATED',
  ]);
});
test('driver acceptance missing: denied', () => {
  denied(
    planActivation(pending, context({ acceptances: [acceptance('OPERATOR')] })),
    'DRIVER_ACCEPTANCE_MISSING',
  );
});
test('operator acceptance missing: denied', () => {
  denied(
    planActivation(pending, context({ acceptances: [acceptance('DRIVER')] })),
    'OPERATOR_ACCEPTANCE_MISSING',
  );
});
test('no acceptances at all: both reported', () => {
  denied(
    planActivation(pending, context({ acceptances: [] })),
    'DRIVER_ACCEPTANCE_MISSING',
    'OPERATOR_ACCEPTANCE_MISSING',
  );
});
test('the parties accepted different versions: denied, whichever version is assigned', () => {
  const split = [acceptance('DRIVER', v1), acceptance('OPERATOR', v2)];
  denied(planActivation(pending, context({ acceptances: split })), 'OPERATOR_ACCEPTANCE_MISSING');
  const onV2 = deepFreeze({ ...pending, contractId: v2.id });
  denied(
    planActivation(onV2, context({ contract: v2, acceptances: split })),
    'DRIVER_ACCEPTANCE_MISSING',
  );
});
test('both accepted an older version than the assigned one: denied', () => {
  const onV2 = deepFreeze({ ...pending, contractId: v2.id });
  denied(
    planActivation(onV2, context({ contract: v2 })),
    'DRIVER_ACCEPTANCE_MISSING',
    'OPERATOR_ACCEPTANCE_MISSING',
  );
});
test('acceptances of another association do not count', () => {
  const elsewhere = [
    acceptance('DRIVER', v1, { associationId: 'assoc-2' }),
    acceptance('OPERATOR', v1, { associationId: 'assoc-2' }),
  ];
  denied(
    planActivation(pending, context({ acceptances: elsewhere })),
    'DRIVER_ACCEPTANCE_MISSING',
    'OPERATOR_ACCEPTANCE_MISSING',
  );
});
test('the contract belongs to a different operator: denied', () => {
  denied(planActivation(pending, context({ contract: foreign })), 'CONTRACT_OPERATOR_MISMATCH');
});
test('the contract is not the assigned version: denied, even if both accepted it', () => {
  const acceptedV2 = [acceptance('DRIVER', v2), acceptance('OPERATOR', v2)];
  denied(
    planActivation(pending, context({ contract: v2, acceptances: acceptedV2 })),
    'CONTRACT_NOT_ASSIGNED_VERSION',
  );
});
test('no contract assigned, or the contract row is absent: denied', () => {
  denied(
    planActivation(deepFreeze({ ...pending, contractId: null }), context()),
    'CONTRACT_NOT_ASSIGNED',
  );
  denied(planActivation(pending, context({ contract: null })), 'CONTRACT_NOT_ASSIGNED_VERSION');
});
test('a driver acceptance made by someone else: denied', () => {
  const impostor = [
    acceptance('DRIVER', v1, { acceptedByUserId: 'someone-else' }),
    acceptance('OPERATOR'),
  ];
  denied(
    planActivation(pending, context({ acceptances: impostor })),
    'DRIVER_ACCEPTANCE_NOT_BY_DRIVER',
  );
});
test('a snapshot that differs from the contract (version or hash): denied', () => {
  for (const changes of [
    { contractVersionSnapshot: 2 },
    { contentSha256Snapshot: 'f'.repeat(64) },
  ]) {
    const stale = [acceptance('DRIVER'), acceptance('OPERATOR', v1, changes)];
    denied(
      planActivation(pending, context({ acceptances: stale })),
      'ACCEPTANCE_SNAPSHOT_MISMATCH',
    );
  }
});
test('the operator must be APPROVED', () => {
  for (const operatorStatus of [
    'DRAFT',
    'SUBMITTED',
    'UNDER_REVIEW',
    'REJECTED',
    'SUSPENDED',
    'DEACTIVATED',
  ] as const) {
    denied(planActivation(pending, context({ operatorStatus })), 'OPERATOR_NOT_APPROVED');
  }
});
test('another ACTIVE or SUSPENDED association blocks activation; closed or pending ones do not', () => {
  for (const status of ['ACTIVE', 'SUSPENDED'] as const) {
    denied(
      planActivation(pending, context({ driverAssociations: [{ id: 'assoc-2', status }] })),
      'DRIVER_HAS_LIVE_ASSOCIATION',
    );
  }
  for (const status of ['PENDING', 'REJECTED', 'TERMINATED'] as const) {
    const ctx = context({ driverAssociations: [{ id: 'assoc-2', status }] });
    assert.equal(planActivation(pending, ctx).allowed, true, status);
  }
});
test('an association that is not PENDING cannot be activated', () => {
  for (const status of STATUSES.filter((s) => s !== 'PENDING')) {
    denied(planActivation(inStatus(status), context()), 'ASSOCIATION_NOT_PENDING');
  }
});
test('the acceptance check on its own returns no problems when both accepted', () => {
  assert.deepEqual(contractAcceptanceProblems(pending, v1, both), []);
});

console.log('\nReinstatement (SUSPENDED -> ACTIVE)');
test('allowed with no contract and no acceptance records, as REINSTATED (not ACTIVATED)', () => {
  const legacy = deepFreeze({ ...inStatus('SUSPENDED'), contractId: null });
  assert.deepEqual(transition(planReinstatement(legacy)), ['SUSPENDED', 'ACTIVE', 'REINSTATED']);
  assert.deepEqual(transition(planAssociationAction(legacy, { type: 'REINSTATE' })), [
    'SUSPENDED',
    'ACTIVE',
    'REINSTATED',
  ]);
});
test('every other source status is denied', () => {
  for (const status of STATUSES.filter((s) => s !== 'SUSPENDED')) {
    denied(planReinstatement(inStatus(status)), 'ASSOCIATION_NOT_SUSPENDED');
  }
});

console.log('\nNew contract version');
test('publishing a version changes nothing on an ACTIVE association and requires nothing', () => {
  assert.deepEqual(effectOfContractPublication(inStatus('ACTIVE')), {
    status: 'ACTIVE',
    contractId: v1.id,
    createsAcceptanceRequirement: false,
  });
});
test('a legacy ACTIVE association without a contract is not given one', () => {
  const legacy = deepFreeze({ ...inStatus('ACTIVE'), contractId: null });
  assert.deepEqual(effectOfContractPublication(legacy), {
    status: 'ACTIVE',
    contractId: null,
    createsAcceptanceRequirement: false,
  });
});
test('a PENDING association keeps its assigned version, which can still activate it', () => {
  assert.equal(effectOfContractPublication(pending).contractId, v1.id);
  assert.equal(planActivation(pending, context()).allowed, true);
});
test('assigning a version to an ACTIVE association is refused, so it cannot be deactivated by it', () => {
  denied(planContractAssignment(inStatus('ACTIVE'), v2), 'ASSOCIATION_NOT_PENDING');
});
test('a PENDING association can be assigned a version of its own operator, and stays PENDING', () => {
  assert.deepEqual(transition(planContractAssignment(pending, v2)), [
    'PENDING',
    'PENDING',
    'CONTRACT_ASSIGNED',
  ]);
  denied(planContractAssignment(pending, foreign), 'CONTRACT_OPERATOR_MISMATCH');
});

console.log('\nSafety');
const actions = (): AssociationAction[] => [
  { type: 'ACTIVATE', ...context() },
  { type: 'REINSTATE' },
  { type: 'ASSIGN_CONTRACT', contract: v1 },
];
const undecided = ['REJECT', 'WITHDRAW', 'SUSPEND', 'TERMINATE', 'REOPEN', 'activate', ''];

test('across every status and action only the three approved changes are allowed', () => {
  const allowed: string[] = [];
  for (const status of STATUSES) {
    for (const action of actions()) {
      if (planAssociationAction(inStatus(status), action).allowed) {
        allowed.push(`${status}:${action.type}`);
      }
    }
  }
  assert.deepEqual(allowed, ['PENDING:ACTIVATE', 'PENDING:ASSIGN_CONTRACT', 'SUSPENDED:REINSTATE']);
});
test('undecided and unknown actions are refused from every status', () => {
  for (const status of STATUSES) {
    for (const type of undecided) {
      const action = { type } as unknown as AssociationAction;
      denied(planAssociationAction(inStatus(status), action), 'ACTION_NOT_SUPPORTED');
    }
  }
});
test('decisions are deterministic', () => {
  for (const status of STATUSES) {
    for (const action of actions()) {
      assert.deepEqual(
        planAssociationAction(inStatus(status), action),
        planAssociationAction(inStatus(status), action),
      );
    }
  }
});
test('inputs are not mutated (every fixture is frozen, and unfrozen input is left as it was)', () => {
  const association = { ...pending };
  const input = {
    operatorStatus: 'APPROVED' as const,
    contract: { ...v1 },
    acceptances: [{ ...acceptance('OPERATOR') }, { ...acceptance('DRIVER') }],
    driverAssociations: [{ id: 'assoc-2', status: 'ACTIVE' as const }],
  };
  const before = structuredClone({ association, input });
  planActivation(association, input);
  planContractAssignment(association, input.contract);
  assert.deepEqual({ association, input }, before);
});
test('the policy module has only type imports, so it has no runtime dependency', () => {
  const source = readFileSync(
    path.join(__dirname, '../src/modules/association/association.policy.ts'),
    'utf8',
  );
  assert.deepEqual(source.match(/^import(?! type)\b.*$|\brequire\(|\bimport\(/gm), null);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
