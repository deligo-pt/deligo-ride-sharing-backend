import type { CustomerAccountStatus, Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import type { AuthContext } from '../../types/auth-context';
import { registerAuditProjection } from '../admin/admin-audit.projection';
import { AdminAuditService } from '../admin/admin-audit.service';
import { customerError } from './customer.errors';
import { CustomerLifecycleService } from './customer.lifecycle';
import { assertTransition, assertVersion, lockCustomer, writeStatus } from './customer.status';
import type { AdminListQuery, AdminStatusChangeDto } from './customer.validation';

/**
 * Administrator views and status changes (spec 9.2). Lists and details are masked. Unmasked data
 * needs its own permission, a reason, and leaves an audit entry. Nothing here edits a Customer's
 * name, addresses, contacts or preferences.
 */

const RESOURCE = 'CUSTOMER';

registerAuditProjection(RESOURCE, [
  { path: 'accountStatus', masking: 'NONE' },
  { path: 'statusSource', masking: 'NONE' },
  { path: 'statusReasonCode', masking: 'NONE' },
  { path: 'version', masking: 'NONE' },
]);

const maskEmail = (email: string): string => {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}***@${domain ?? '***'}`;
};

/** `+351 9******123`: the dialling code, the first digit and the last three. */
const maskPhone = (phone: string): string =>
  phone.length < 9 ? '***' : `${phone.slice(0, 4)} ${phone.slice(4, 5)}******${phone.slice(-3)}`;

const summarySelect = {
  id: true,
  customerReference: true,
  userId: true,
  accountStatus: true,
  statusSource: true,
  statusReasonCode: true,
  statusChangedAt: true,
  firstName: true,
  lastName: true,
  createdAt: true,
  version: true,
  user: { select: { email: true, phone: true, status: true } },
} satisfies Prisma.CustomerProfileSelect;

type SummaryRow = Prisma.CustomerProfileGetPayload<{ select: typeof summarySelect }>;

const toSummary = (row: SummaryRow) => ({
  customerId: row.id,
  customerReference: row.customerReference,
  userId: row.userId,
  accountStatus: row.accountStatus,
  statusSource: row.statusSource,
  displayName: row.firstName
    ? [row.firstName, row.lastName ? `${row.lastName.slice(0, 1)}.` : null]
        .filter(Boolean)
        .join(' ')
    : null,
  contact: {
    ...(row.user.email ? { emailMasked: maskEmail(row.user.email) } : {}),
    ...(row.user.phone ? { phoneMasked: maskPhone(row.user.phone) } : {}),
  },
  createdAt: row.createdAt.toISOString(),
  version: row.version,
});

const list = async (query: AdminListQuery) => {
  const where: Prisma.CustomerProfileWhereInput = {
    ...(query.status ? { accountStatus: query.status } : {}),
    ...(query.statusSource ? { statusSource: query.statusSource } : {}),
    ...(query.createdFrom || query.createdTo
      ? { createdAt: { gte: query.createdFrom, lte: query.createdTo } }
      : {}),
    ...(query.q ? { OR: [{ customerReference: query.q.toUpperCase() }, { userId: query.q }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.customerProfile.findMany({
      where,
      select: summarySelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.customerProfile.count({ where }),
  ]);
  return { items: rows.map(toSummary), total };
};

const notFound = () => customerError('CUSTOMER_NOT_FOUND', 'Customer not found.');

const detail = async (customerId: string) => {
  const row = await prisma.customerProfile.findUnique({
    where: { id: customerId },
    select: {
      ...summarySelect,
      addresses: { select: { labelType: true, locality: true } },
      user: {
        select: {
          email: true,
          phone: true,
          status: true,
          emergencyContacts: { select: { phoneLast4: true } },
        },
      },
    },
  });
  if (!row) throw notFound();
  return {
    ...toSummary(row),
    userStatus: row.user.status,
    statusReasonCode: row.statusReasonCode,
    statusChangedAt: row.statusChangedAt.toISOString(),
    addresses: row.addresses,
    emergencyContacts: {
      count: row.user.emergencyContacts.length,
      lastDigits: row.user.emergencyContacts.map((contact) => contact.phoneLast4),
    },
  };
};

const actorOf = (auth: AuthContext) => ({
  type: auth.actingRole === 'SUPER_ADMIN' ? ('SUPER_ADMIN' as const) : ('ADMIN' as const),
  userId: auth.userId,
  sessionId: auth.sessionId,
});

/** Contact details and saved addresses, unmasked. Emergency numbers are never part of it. */
const personalData = async (auth: AuthContext, customerId: string, reason: string) =>
  prisma.$transaction(async (tx) => {
    const row = await tx.customerProfile.findUnique({
      where: { id: customerId },
      select: {
        userId: true,
        firstName: true,
        lastName: true,
        user: { select: { email: true, phone: true } },
        addresses: {
          select: {
            labelType: true,
            label: true,
            formattedAddress: true,
            postalCode: true,
            locality: true,
          },
        },
      },
    });
    if (!row) throw notFound();
    await AdminAuditService.record(tx, {
      actor: actorOf(auth),
      module: 'customer',
      eventType: 'admin.customer.pii.viewed',
      action: 'EXPORT',
      resourceType: RESOURCE,
      resourceId: customerId,
      targetUserId: row.userId,
      permissionCode: 'admin:customer:view-pii',
      reason,
      requestId: auth.requestId,
      stepUp: auth.stepUp ?? null,
    });
    return {
      customerId,
      firstName: row.firstName,
      lastName: row.lastName,
      email: row.user.email,
      phone: row.user.phone,
      addresses: row.addresses,
    };
  });

interface StatusAction {
  permissionCode: string;
  eventType: string;
  to: CustomerAccountStatus;
  from: readonly CustomerAccountStatus[];
  precondition?: (
    tx: TransactionClient,
    row: Awaited<ReturnType<typeof lockCustomer>>,
  ) => Promise<void>;
}

const ACTIONS = {
  /** C4 */
  suspend: {
    permissionCode: 'admin:customer:suspend',
    eventType: 'admin.customer.suspended',
    to: 'SUSPENDED',
    from: ['ACTIVE', 'PENDING_VERIFICATION'],
  },
  /** C7 and C12: only what an administrator closed, and only while the User is ACTIVE. */
  reactivate: {
    permissionCode: 'admin:customer:reactivate',
    eventType: 'admin.customer.reactivated',
    to: 'ACTIVE',
    from: ['SUSPENDED', 'DEACTIVATED'],
    precondition: (_tx, row) => {
      if (row.statusSource !== 'ADMIN' || row.user.status !== 'ACTIVE') {
        return Promise.reject(
          customerError(
            'CUSTOMER_REACTIVATION_NOT_ALLOWED',
            'This status is not one an administrator can lift.',
          ),
        );
      }
      return Promise.resolve();
    },
  },
  /** C10 */
  deactivate: {
    permissionCode: 'admin:customer:deactivate',
    eventType: 'admin.customer.deactivated',
    to: 'DEACTIVATED',
    from: ['ACTIVE', 'SUSPENDED'],
    precondition: (_tx, row) => CustomerLifecycleService.assertNotBlocked(row.id),
  },
} satisfies Record<string, StatusAction>;

const changeStatus = async (
  auth: AuthContext,
  customerId: string,
  name: keyof typeof ACTIONS,
  input: AdminStatusChangeDto,
) => {
  const action: StatusAction = ACTIONS[name];
  await prisma.$transaction(async (tx) => {
    const row = await lockCustomer(tx, customerId);
    if (row.userId === auth.userId) {
      throw customerError(
        'CUSTOMER_SELF_ACTION_FORBIDDEN',
        'You cannot act on your own customer account.',
      );
    }
    assertTransition(row, action.from);
    await action.precondition?.(tx, row);
    assertVersion(row, input.version);
    const updated = await writeStatus(tx, customerId, {
      to: action.to,
      source: 'ADMIN',
      reasonCode: input.reasonCode,
      actorUserId: auth.userId,
    });
    await AdminAuditService.record(tx, {
      actor: actorOf(auth),
      module: 'customer',
      eventType: action.eventType,
      action: 'STATUS_CHANGE',
      resourceType: RESOURCE,
      resourceId: customerId,
      targetUserId: row.userId,
      permissionCode: action.permissionCode,
      reason: input.note?.trim() || input.reasonCode,
      changedFields: ['accountStatus', 'statusSource', 'statusReasonCode'],
      before: row,
      after: updated,
      requestId: auth.requestId,
      stepUp: auth.stepUp ?? null,
    });
  });
  return detail(customerId);
};

export const CustomerAdminService = { list, detail, personalData, changeStatus };
