/**
 * Driver–Operator association integration suite.
 *
 * Covers:
 *  - Operator/Fleet Manager invitations and permission enforcement
 *  - Driver accept/reject, explicit consent and contract reset
 *  - Driver-initiated requests (enabled and disabled)
 *  - Operator review, rejection, suspension, reinstatement
 *  - Termination request/confirm/decline and direct termination
 *  - Operator licence/approval validation on activation
 *  - Onboarding licence-date requirements and renewal
 *  - Eligibility across every association status and Operator validity state
 *  - Admin oversight restrictions
 *
 * Requirements:
 *  - `NODE_ENV` must not be "production".
 *  - DATABASE_URL must point to a development database. A non-local database needs
 *    `ALLOW_HOSTED_DB_TEST=true` because this suite writes and deletes its own test data.
 *  - The suite installs a test-only in-memory Redis stand-in, so a Redis server is not required.
 *
 * Run: `npm run test:association`
 * Hosted dev DB: `ALLOW_HOSTED_DB_TEST=true npm run test:association`
 */
import './helpers/without-step-up';
import 'dotenv/config';
import { operatorFileKey } from './helpers/private-files';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import type {
  DriverOperatorAssociationStatus,
  FleetManagerPermission,
} from '@prisma/client';
import { installFakeRedis } from './helpers/fake-redis';
import {
  addQualifications,
  addVehicleDocuments,
  verifiedCompliance,
} from './helpers/compliance-fixtures';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { withoutAuditedUsers } from './helpers/audited-users';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const refuse = (reason: string): never => {
  console.error(`Refusing to run the association test suite: ${reason}`);
  process.exit(1);
};

if (process.env.NODE_ENV === 'production') {
  refuse('NODE_ENV must not be "production".');
}
if (!process.env.DATABASE_URL) {
  refuse('DATABASE_URL is not set.');
}

const databaseHosts = (): string[] => {
  try {
    const url = new URL(process.env.DATABASE_URL as string);
    const overrides = url.searchParams.getAll('host');
    return (overrides.length > 0 ? overrides : [url.hostname]).map((h) => h.toLowerCase());
  } catch {
    return refuse('DATABASE_URL is not a valid connection URL.');
  }
};

const remoteHosts = databaseHosts().filter((host) => !LOCAL_HOSTS.has(host));
if (remoteHosts.length > 0 && process.env.ALLOW_HOSTED_DB_TEST !== 'true') {
  refuse(
    `DATABASE_URL points to a non-local host (${remoteHosts.join(', ')}). ` +
      'This suite writes and removes test data. Run it with ALLOW_HOSTED_DB_TEST=true if that ' +
      'database is a development database.',
  );
}

// Keep the run offline/deterministic.
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.BULKGATE_APPLICATION_ID = '';
process.env.BULKGATE_APPLICATION_TOKEN = '';

installFakeRedis();

/*
 * These modules must be loaded only after the Redis stand-in is installed. `require` is deliberate
 * here, so the lint rule that prefers imports is disabled for this block.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { withAdminMfa } = require('./helpers/admin-mfa') as typeof import('./helpers/admin-mfa');
const { ConfigProvider } =
  require('../src/modules/settings/config.provider') as typeof import('../src/modules/settings/config.provider');
const { EligibilityService } = require('../src/modules/driver/eligibility.service') as typeof import('../src/modules/driver/eligibility.service');
const { OperatorService } = require('../src/modules/operator/operator.service') as typeof import('../src/modules/operator/operator.service');
/* eslint-enable @typescript-eslint/no-require-imports */

interface Res {
  status: number;
  body: {
    message?: string;
    code?: string;
    data?: any;
    meta?: any;
    errorSources?: { path: string; message: string }[];
  };
}

const RUN = crypto.randomBytes(4).toString('hex');
const PASSWORD = 'Test@12345';
const FUTURE = new Date(Date.now() + 365 * 86_400_000);
const PAST = new Date(Date.now() - 86_400_000);
const DOC = 'http://localhost:9001/deligo-ride-sharing/fleet-documents/test.pdf';
const CONTRACT_DOC =
  'http://rustfs.test:9000/public-bucket/association-contracts/test-contract.pdf';
const ISO = (date: Date): string => date.toISOString();
const signedContract = (reference: string) =>
  ({
    contractType: 'SERVICE_PROVISION',
    contractReference: reference,
    contractStartDate: ISO(new Date()),
    contractDocumentUrl: CONTRACT_DOC,
    contractStatus: 'SIGNED',
  }) as const;

let passed = 0;
let failed = 0;

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
    passed += 1;
    console.log(`ok ${passed} - ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`not ok ${passed + failed} - ${name}`);
    throw error;
  }
};

const ASSOCIATION_SETTINGS = {
  allowDriverInitiated: 'associations.driver_initiation.enabled',
  requireTerminationConfirmation: 'associations.termination.confirmation_required',
  requireContractOnActivation: 'associations.contract.required_on_activation',
} as const;

/** The suite tests both modes; driver-initiated associations are on unless a test says otherwise. */
const pinDefaults = (): void => {
  ConfigProvider.clearOverrides();
  ConfigProvider.setOverride(ASSOCIATION_SETTINGS.allowDriverInitiated, true);
};

const withSetting = async (
  name: keyof typeof ASSOCIATION_SETTINGS,
  value: boolean,
  fn: () => Promise<void>,
): Promise<void> => {
  ConfigProvider.setOverride(ASSOCIATION_SETTINGS[name], value);
  try {
    await fn();
  } finally {
    pinDefaults();
  }
};

async function main(): Promise<void> {
  pinDefaults();
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}/api/v1`;

  const call = async (
    method: string,
    path: string,
    token?: string,
    body?: unknown,
  ): Promise<Res> => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: (await response.json()) as Res['body'] };
  };

  const ok = (r: Res, label: string): any => {
    assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${r.body.message} (${r.body.code})`);
    return r.body.data;
  };
  const expectStatus = (r: Res, status: number, code: string | null, label: string): void => {
    assert.equal(r.status, status, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`);
    if (code) assert.equal(r.body.code, code, `${label}: code ${r.body.code}`);
  };

  let sequence = 0;
  const newUser = async (role: 'DRIVER' | 'TVDE_OPERATOR' | 'FLEET_MANAGER' | 'ADMIN', tag: string) => {
    sequence += 1;
    const email = `assoc-it.${RUN}.${tag}.${sequence}@deligo.test`;
    const user = await prisma.user.create({
      data: {
        email,
        role,
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `AI${RUN}${sequence}`.toUpperCase().slice(0, 14),
      },
    });
    await prisma.account.create({
      data: {
        userId: user.id,
        provider: 'CREDENTIALS',
        providerAccountId: user.id,
        email,
        passwordHash: await bcrypt.hash(PASSWORD, 10),
      },
    });
    if (role === 'ADMIN') await grantAdminPermissions(user.id);
    return { id: user.id, email };
  };

  const login = async (path: string, email: string): Promise<string> => {
    const response = await withAdminMfa(
      email,
      () => call('POST', path, undefined, { email, password: PASSWORD }),
      (result) => result.body?.data,
      (body) => call('POST', '/auth/login/mfa', undefined, body),
    );
    return ok(response, `login ${email}`).tokens.accessToken as string;
  };

  const operatorIds: string[] = [];
  const userIds: string[] = [];
  const profileIds: string[] = [];
  const vehicleIds: string[] = [];

  const createOperator = async (
    tag: string,
    status: 'APPROVED' | 'UNDER_REVIEW' | 'REJECTED',
    options: { licenceExpiresAt?: Date | null; imtLicenceNumber?: string | null } = {},
  ) => {
    const user = await newUser('TVDE_OPERATOR', `op-${tag}`);
    userIds.push(user.id);
    const operator = await prisma.tvdeOperator.create({
      data: {
        userId: user.id,
        tradingName: `Association IT ${tag} ${RUN}`,
        imtLicenceNumber:
          options.imtLicenceNumber === undefined
            ? `IMT-AI-${RUN}-${tag}`
            : options.imtLicenceNumber,
        nif: `NIF-AI-${RUN}-${tag}`,
        status,
        licenceIssuedAt: new Date('2025-01-01'),
        licenceExpiresAt:
          options.licenceExpiresAt === undefined ? FUTURE : options.licenceExpiresAt,
      },
    });
    operatorIds.push(operator.id);
    const token = await login('/auth/operator/login', user.email);
    return { ...user, operator, token };
  };

  const createAdmin = async (tag: string) => {
    const user = await newUser('ADMIN', `admin-${tag}`);
    userIds.push(user.id);
    const token = await login('/auth/admin/login', user.email);
    return { ...user, token };
  };

  const createFleetManager = async (
    tag: string,
    operator: { id: string; userId: string },
    permissions: FleetManagerPermission[],
  ) => {
    const user = await newUser('FLEET_MANAGER', `fm-${tag}`);
    userIds.push(user.id);
    const membership = await prisma.operatorMember.create({
      data: {
        userId: user.id,
        tvdeOperatorId: operator.id,
        status: 'ACTIVE',
        invitedById: operator.userId,
        activatedAt: new Date(),
        permissions,
      },
    });
    const token = await login('/auth/fleet-manager/login', user.email);
    return { ...user, membership, token };
  };

  const createDriver = async (
    tag: string,
    options: { operatorId?: string; eligible?: boolean } = {},
  ) => {
    const user = await newUser('DRIVER', `drv-${tag}`);
    userIds.push(user.id);
    const profile = await prisma.driverProfile.create({
      data: {
        userId: user.id,
        kycStatus: options.eligible ? 'APPROVED' : 'PENDING_DOCS',
        licenseNumber: `AI-${RUN}-${tag}`,
        licenseExpiresAt: FUTURE,
        imtDriverRegistrationNumber: `IMT-${RUN}-${tag}`,
        // Invitations and reinstatements require an ACTIVE Driver account.
        accountStatus: 'ACTIVE',
        ...(options.eligible ? verifiedCompliance() : {}),
      },
    });
    profileIds.push(profile.id);

    let vehicleId: string | null = null;
    if (options.eligible) {
      if (!options.operatorId) throw new Error('eligible driver requires operatorId');
      await prisma.driverDocument.create({
        data: {
          driverProfileId: profile.id,
          verificationStatus: 'APPROVED',
          reviewedAt: new Date(),
          drivingLicenseUrl: DOC,
          drivingLicenseExpiresAt: FUTURE,
          nationalIdUrl: DOC,
          nationalIdExpiresAt: FUTURE,
          driverSelfieUrl: DOC,
          proofOfAddressUrl: DOC,
          proofOfAddressExpiresAt: FUTURE,
          taxIdUrl: DOC,
          taxIdExpiresAt: FUTURE,
        },
      });
      const vehicle = await prisma.vehicle.create({
        data: {
          tvdeOperatorId: options.operatorId,
          vehicleClass: 'ECONOMY',
          vehicleType: 'Sedan',
          brand: 'Test',
          model: 'Car',
          year: 2022,
          color: 'White',
          licensePlate: `AI-${RUN}-${tag}`,
          capacity: 4,
          registrationDocumentUrl: DOC,
          registrationExpiryDate: FUTURE,
          insuranceDocumentUrl: DOC,
          insuranceExpiryDate: FUTURE,
          approvalStatus: 'APPROVED',
          reviewedAt: new Date(),
        },
      });
      vehicleIds.push(vehicle.id);
      vehicleId = vehicle.id;
      await addVehicleDocuments(prisma, vehicle.id, user.id);
      await addQualifications(prisma, profile.id, user.id);
      await prisma.driverVehicleAssignment.create({
        data: {
          driverProfileId: profile.id,
          vehicleId: vehicle.id,
          status: 'ACTIVE',
          assignedById: user.id,
          activatedAt: new Date(),
        },
      });
    }

    const token = await login('/auth/driver/login', user.email);
    return { ...user, profile, token, vehicleId };
  };

  // ---------------------------------------------------------------------------------------------
  // Actors
  // ---------------------------------------------------------------------------------------------
  const operatorA = await createOperator('a', 'APPROVED');
  const operatorB = await createOperator('b', 'APPROVED');
  const operatorC = await createOperator('c', 'UNDER_REVIEW', { licenceExpiresAt: null });
  const admin = await createAdmin('a');
  const fmLimited = await createFleetManager('limited', operatorA.operator, ['DRIVER_VIEW']);
  const d1 = await createDriver('invite');
  const d2 = await createDriver('contract');
  const d3 = await createDriver('driver-init');
  const d4 = await createDriver('termination');
  const d5 = await createDriver('licence');
  const operatorE = await createOperator('eligibility', 'APPROVED');
  const d6 = await createDriver('eligibility', { operatorId: operatorE.operator.id, eligible: true });

  let d1AssociationId = '';

  try {
    console.log(`\nDriver–Operator association suite (run ${RUN})\n`);

    // -----------------------------------------------------------------------------------------
    // Permissions and invitation lifecycle
    // -----------------------------------------------------------------------------------------
    await test('a Fleet Manager with DRIVER_VIEW can list Drivers', async () => {
      const data = ok(
        await call('GET', `/operator/drivers?search=${encodeURIComponent(d1.email)}`, fmLimited.token),
        'list drivers',
      );
      assert.ok(data.drivers.some((driver: { id: string }) => driver.id === d1.profile.id));
    });

    await test('the owner can list Fleet Manager members and permissions', async () => {
      const data = ok(await call('GET', '/operator/members', operatorA.token), 'members');
      const member = data.members.find(
        (item: { id: string }) => item.id === fmLimited.membership.id,
      );
      assert.ok(member, 'the Fleet Manager membership must be listed');
      assert.ok(member.permissions.includes('DRIVER_VIEW'));
    });

    await test('the Driver can list approved Operators', async () => {
      const data = ok(
        await call('GET', '/drivers/me/available-operators', d1.token),
        'available operators',
      );
      assert.ok(
        data.operators.some(
          (operator: { id: string }) => operator.id === operatorA.operator.id,
        ),
      );
    });

    await test('a Fleet Manager without DRIVER_INVITE cannot invite', async () => {
      const r = await call('POST', '/operator/associations', fmLimited.token, {
        driverProfileId: d1.profile.id,
        ...signedContract(`CT-${RUN}-A1`),
      });
      expectStatus(r, 403, 'FORBIDDEN', 'invite without permission');
    });

    await test('the owner grants DRIVER_INVITE and the Fleet Manager can invite', async () => {
      ok(
        await call('PATCH', `/operator/members/${fmLimited.membership.id}/permissions`, operatorA.token, {
          permissions: ['DRIVER_VIEW', 'DRIVER_INVITE'],
        }),
        'grant invite',
      );
      const data = ok(
        await call('POST', '/operator/associations', fmLimited.token, {
          driverProfileId: d1.profile.id,
          ...signedContract(`CT-${RUN}-A1`),
        }),
        'invite',
      );
      assert.equal(data.association.status, 'PENDING_ACCEPTANCE');
      const actions = data.association.history.map((h: { action: string }) => h.action).sort();
      assert.deepEqual(actions, ['INVITED', 'NOTIFICATION_SENT']);
      assert.ok(data.association.operatorOperational);

      const notification = await prisma.notification.findFirst({
        where: {
          userId: d1.id,
          data: { path: ['associationId'], equals: data.association.id },
        },
        select: { id: true },
      });
      assert.ok(notification, 'invitation notification must be stored');
      d1AssociationId = data.association.id;
    });

    await test('a Fleet Manager without ASSOCIATION_REVIEW cannot confirm', async () => {
      const id = d1AssociationId;
      const r = await call('PATCH', `/operator/associations/${id}/confirm`, fmLimited.token, {});
      expectStatus(r, 403, 'FORBIDDEN', 'confirm without permission');
    });

    await test('the Driver sees and accepts the invitation with explicit consent', async () => {
      const id = d1AssociationId;
      const list = ok(await call('GET', '/drivers/me/associations', d1.token), 'driver list');
      assert.ok(list.associations.some((a: { id: string }) => a.id === id));

      const detail = ok(
        await call('GET', `/drivers/me/associations/${id}`, d1.token),
        'driver detail',
      );
      assert.equal(detail.association.id, id);
      assert.ok(Array.isArray(detail.association.history));

      const data = ok(
        await call('PATCH', `/drivers/me/associations/${id}/accept`, d1.token, { consent: true }),
        'accept',
      );
      assert.equal(data.association.status, 'PENDING_REVIEW');
      assert.ok(data.association.driverConsentAt);
    });

    await test('the owner grants ASSOCIATION_REVIEW and the Fleet Manager confirms', async () => {
      ok(
        await call('PATCH', `/operator/members/${fmLimited.membership.id}/permissions`, operatorA.token, {
          permissions: ['DRIVER_VIEW', 'DRIVER_INVITE', 'ASSOCIATION_REVIEW'],
        }),
        'grant review',
      );
      const id = d1AssociationId;
      const data = ok(
        await call('PATCH', `/operator/associations/${id}/confirm`, fmLimited.token, {}),
        'confirm',
      );
      assert.equal(data.association.status, 'ACTIVE');
      assert.ok(data.association.operatorApprovedAt);
      assert.ok(data.association.activatedAt);
    });

    await test('a duplicate live association is refused', async () => {
      const r = await call('POST', '/operator/associations', operatorA.token, {
        driverProfileId: d1.profile.id,
        ...signedContract(`CT-${RUN}-A2`),
      });
      expectStatus(r, 409, 'ASSOCIATION_DUPLICATE', 'duplicate');
    });

    await test('another Operator cannot read the association (404)', async () => {
      const id = d1AssociationId;
      const r = await call('GET', `/operator/associations/${id}`, operatorB.token);
      expectStatus(r, 404, 'NOT_FOUND', 'cross-operator');
    });

    await test('an admin can view but cannot confirm', async () => {
      const id = d1AssociationId;
      const list = ok(await call('GET', '/associations?limit=100', admin.token), 'admin list');
      assert.ok(
        list.associations.some((association: { id: string }) => association.id === id),
      );

      const detail = ok(await call('GET', `/associations/${id}`, admin.token), 'admin detail');
      assert.equal(detail.association.status, 'ACTIVE');
      assert.ok(
        detail.association.history.some(
          (h: { action: string; actorRole: string }) =>
            h.action === 'CONFIRMED' && h.actorRole === 'FLEET_MANAGER',
        ),
      );

      const r = await call('PATCH', `/operator/associations/${id}/confirm`, admin.token, {});
      expectStatus(r, 403, 'RBAC_ROLE_FORBIDDEN', 'admin confirm');
    });

    await test('suspension switches the Driver offline and blocks eligibility', async () => {
      const id = d1AssociationId;
      await prisma.driverProfile.update({
        where: { id: d1.profile.id },
        data: { isAvailable: true },
      });
      const data = ok(
        await call('PATCH', `/operator/associations/${id}/suspend`, operatorA.token, {
          reason: 'Contract review',
        }),
        'suspend',
      );
      assert.equal(data.association.status, 'SUSPENDED');

      const profile = await prisma.driverProfile.findUniqueOrThrow({ where: { id: d1.profile.id } });
      assert.equal(profile.isAvailable, false);

      const eligibility = await EligibilityService.evaluateOne(prisma, d1.id);
      assert.ok(
        eligibility.reasons.some((r) => r.code === 'OPERATOR_ASSOCIATION_SUSPENDED'),
        eligibility.reasons.map((r) => r.code).join(),
      );
    });

    await test('reinstatement restores ACTIVE', async () => {
      const id = d1AssociationId;
      const data = ok(
        await call('PATCH', `/operator/associations/${id}/reinstate`, operatorA.token, {}),
        'reinstate',
      );
      assert.equal(data.association.status, 'ACTIVE');
    });

    await test('the Driver requests termination and the Operator confirms', async () => {
      const id = d1AssociationId;
      const requested = ok(
        await call(
          'PATCH',
          `/drivers/me/associations/${id}/termination-request`,
          d1.token,
          { reason: 'Moving to another Operator' },
        ),
        'termination request',
      );
      assert.equal(requested.association.status, 'TERMINATION_REQUESTED');
      assert.equal(requested.association.termination.requestedByParty, 'DRIVER');

      const terminated = ok(
        await call(
          'PATCH',
          `/operator/associations/${id}/termination-confirm`,
          operatorA.token,
          {},
        ),
        'termination confirm',
      );
      assert.equal(terminated.association.status, 'TERMINATED');
      assert.equal(terminated.association.history[0].action, 'TERMINATION_CONFIRMED');

      const driver = await prisma.user.findUnique({ where: { id: d1.id } });
      assert.ok(driver, 'Driver account must remain');
      assert.ok(await prisma.driverProfile.findUnique({ where: { id: d1.profile.id } }));
    });

    // -----------------------------------------------------------------------------------------
    // Contract rules and rejection
    // -----------------------------------------------------------------------------------------
    let d2AssociationId = '';
    await test('an invitation without a contract cannot be accepted', async () => {
      const data = ok(
        await call('POST', '/operator/associations', operatorA.token, {
          driverProfileId: d2.profile.id,
        }),
        'invite without contract',
      );
      d2AssociationId = data.association.id;
      assert.equal(data.association.status, 'PENDING_ACCEPTANCE');

      const r = await call(
        'PATCH',
        `/drivers/me/associations/${d2AssociationId}/accept`,
        d2.token,
        { consent: true },
      );
      expectStatus(r, 400, 'ASSOCIATION_CONTRACT_REQUIRED', 'accept without contract');
    });

    await test('a signed contract without a reference is refused', async () => {
      const r = await call(
        'PATCH',
        `/operator/associations/${d2AssociationId}/contract`,
        operatorA.token,
        {
          contractType: 'EMPLOYMENT',
          contractStatus: 'SIGNED',
          contractStartDate: ISO(new Date()),
          contractDocumentUrl: CONTRACT_DOC,
        },
      );
      expectStatus(r, 400, 'ASSOCIATION_CONTRACT_INVALID', 'signed without reference');
    });

    await test('the Operator adds a valid contract and the Driver accepts', async () => {
      ok(
        await call('PATCH', `/operator/associations/${d2AssociationId}/contract`, operatorA.token, {
          ...signedContract(`CT-${RUN}-D2`),
        }),
        'contract',
      );
      const data = ok(
        await call('PATCH', `/drivers/me/associations/${d2AssociationId}/accept`, d2.token, {
          consent: true,
        }),
        'accept',
      );
      assert.equal(data.association.status, 'PENDING_REVIEW');
    });

    await test('changing the contract after consent resets consent and version', async () => {
      const data = ok(
        await call('PATCH', `/operator/associations/${d2AssociationId}/contract`, operatorA.token, {
          contractReference: `CT-${RUN}-D2-V2`,
          contractEndDate: ISO(FUTURE),
        }),
        'contract update',
      );
      assert.equal(data.association.status, 'PENDING_ACCEPTANCE');
      assert.equal(data.association.driverConsentAt, null);
      // Version 1 on creation, 2 when the valid contract was added, 3 for this change.
      assert.equal(data.association.contractVersion, 3);
      assert.equal(data.association.history[0].action, 'CONTRACT_UPDATED');
    });

    await test('the Owner can reject after the Driver accepts again', async () => {
      ok(
        await call('PATCH', `/drivers/me/associations/${d2AssociationId}/accept`, d2.token, {
          consent: true,
        }),
        'accept again',
      );
      const data = ok(
        await call('PATCH', `/operator/associations/${d2AssociationId}/reject`, operatorA.token, {
          reason: 'Documents incomplete',
        }),
        'reject',
      );
      assert.equal(data.association.status, 'REJECTED');
    });

    await test('the Driver can reject a new invitation', async () => {
      const invited = ok(
        await call('POST', '/operator/associations', operatorA.token, {
          driverProfileId: d2.profile.id,
          ...signedContract(`CT-${RUN}-D2-RE`),
        }),
        're-invite',
      );
      const data = ok(
        await call(
          'PATCH',
          `/drivers/me/associations/${invited.association.id}/reject`,
          d2.token,
          { reason: 'Not interested' },
        ),
        'driver reject',
      );
      assert.equal(data.association.status, 'REJECTED');
    });

    await test('the Operator can cancel an invitation before the Driver responds', async () => {
      const invited = ok(
        await call('POST', '/operator/associations', operatorA.token, {
          driverProfileId: d5.profile.id,
          ...signedContract(`CT-${RUN}-CANCEL`),
        }),
        'invite',
      );
      assert.equal(invited.association.status, 'PENDING_ACCEPTANCE');
      const rejected = ok(
        await call(
          'PATCH',
          `/operator/associations/${invited.association.id}/reject`,
          operatorA.token,
          { reason: 'Invitation sent by mistake' },
        ),
        'cancel invitation',
      );
      assert.equal(rejected.association.status, 'REJECTED');
    });

    await test('contract dates are validated', async () => {
      const r = await call('POST', '/operator/associations', operatorA.token, {
        driverProfileId: d2.profile.id,
        contractType: 'EMPLOYMENT',
        contractReference: `CT-${RUN}-BAD`,
        contractStartDate: ISO(new Date()),
        contractEndDate: ISO(PAST),
        contractDocumentUrl: CONTRACT_DOC,
        contractStatus: 'SIGNED',
      });
      expectStatus(r, 422, 'VALIDATION_ERROR', 'bad dates');
    });

    // -----------------------------------------------------------------------------------------
    // Driver-initiated request
    // -----------------------------------------------------------------------------------------
    await test('Driver-initiated requests are disabled when the flag is off', async () => {
      await withSetting('allowDriverInitiated', false, async () => {
        const r = await call('POST', '/drivers/me/associations', d3.token, {
          operatorId: operatorA.operator.id,
        });
        expectStatus(r, 403, 'DRIVER_INITIATION_DISABLED', 'disabled');
      });
    });

    let d3AssociationId = '';
    await test('a Driver request is created for review when enabled', async () => {
      const data = ok(
        await call('POST', '/drivers/me/associations', d3.token, {
          operatorId: operatorA.operator.id,
          message: 'I would like to join',
        }),
        'driver request',
      );
      d3AssociationId = data.association.id;
      assert.equal(data.association.status, 'PENDING_REVIEW');
      assert.equal(data.association.initiatedBy, 'DRIVER');
      assert.ok(data.association.history.some((h: { action: string }) => h.action === 'REQUESTED'));
    });

    await test('the Operator cannot approve a request without a contract', async () => {
      const r = await call(
        'PATCH',
        `/operator/associations/${d3AssociationId}/confirm`,
        operatorA.token,
        {},
      );
      expectStatus(r, 400, 'ASSOCIATION_CONTRACT_REQUIRED', 'approve without contract');
    });

    await test('the Operator adds the contract, approves, and the Driver accepts', async () => {
      ok(
        await call('PATCH', `/operator/associations/${d3AssociationId}/contract`, operatorA.token, {
          ...signedContract(`CT-${RUN}-D3`),
        }),
        'contract',
      );
      const approved = ok(
        await call('PATCH', `/operator/associations/${d3AssociationId}/confirm`, operatorA.token, {}),
        'approve',
      );
      assert.equal(approved.association.status, 'PENDING_ACCEPTANCE');
      assert.ok(approved.association.operatorApprovedAt);
      assert.ok(
        approved.association.history.some(
          (h: { action: string }) => h.action === 'OPERATOR_APPROVED',
        ),
      );

      const active = ok(
        await call('PATCH', `/drivers/me/associations/${d3AssociationId}/accept`, d3.token, {
          consent: true,
        }),
        'driver accept',
      );
      assert.equal(active.association.status, 'ACTIVE');
    });

    await test('an admin can force-suspend and force-terminate', async () => {
      const suspended = ok(
        await call('PATCH', `/associations/${d3AssociationId}/suspend`, admin.token, {
          reason: 'Compliance check',
        }),
        'admin suspend',
      );
      assert.equal(suspended.association.status, 'SUSPENDED');

      const terminated = ok(
        await call('PATCH', `/associations/${d3AssociationId}/terminate`, admin.token, {
          reason: 'Compliance decision',
        }),
        'admin terminate',
      );
      assert.equal(terminated.association.status, 'TERMINATED');
      assert.ok(await prisma.user.findUnique({ where: { id: d3.id } }));
    });

    // -----------------------------------------------------------------------------------------
    // Termination variants
    // -----------------------------------------------------------------------------------------
    let d4AssociationId = '';
    await test('a live association is created for termination tests', async () => {
      const invited = ok(
        await call('POST', '/operator/associations', operatorA.token, {
          driverProfileId: d4.profile.id,
          ...signedContract(`CT-${RUN}-D4`),
        }),
        'invite',
      );
      d4AssociationId = invited.association.id;
      ok(
        await call('PATCH', `/drivers/me/associations/${d4AssociationId}/accept`, d4.token, {
          consent: true,
        }),
        'accept',
      );
      const active = ok(
        await call('PATCH', `/operator/associations/${d4AssociationId}/confirm`, operatorA.token, {}),
        'confirm',
      );
      assert.equal(active.association.status, 'ACTIVE');
    });

    await test('the Driver can decline an Operator termination request', async () => {
      const requested = ok(
        await call(
          'PATCH',
          `/operator/associations/${d4AssociationId}/termination-request`,
          operatorA.token,
          { reason: 'Fleet downsizing' },
        ),
        'request',
      );
      assert.equal(requested.association.termination.requestedByParty, 'OPERATOR');

      const declined = ok(
        await call(
          'PATCH',
          `/drivers/me/associations/${d4AssociationId}/termination-decline`,
          d4.token,
          { reason: 'I still need this Operator' },
        ),
        'decline',
      );
      assert.equal(declined.association.status, 'ACTIVE');
    });

    await test('the Driver can confirm a new Operator termination request', async () => {
      ok(
        await call(
          'PATCH',
          `/operator/associations/${d4AssociationId}/termination-request`,
          operatorA.token,
          { reason: 'Fleet downsizing' },
        ),
        'request again',
      );
      const terminated = ok(
        await call(
          'PATCH',
          `/drivers/me/associations/${d4AssociationId}/termination-confirm`,
          d4.token,
          {},
        ),
        'confirm',
      );
      assert.equal(terminated.association.status, 'TERMINATED');
    });

    await test('direct termination works when confirmation is disabled', async () => {
      const invited = ok(
        await call('POST', '/operator/associations', operatorA.token, {
          driverProfileId: d4.profile.id,
          ...signedContract(`CT-${RUN}-D4-DIRECT`),
        }),
        're-invite',
      );
      ok(
        await call('PATCH', `/drivers/me/associations/${invited.association.id}/accept`, d4.token, {
          consent: true,
        }),
        'accept',
      );
      ok(
        await call('PATCH', `/operator/associations/${invited.association.id}/confirm`, operatorA.token, {}),
        'confirm',
      );

      await withSetting('requireTerminationConfirmation', false, async () => {
        const terminated = ok(
          await call(
            'PATCH',
            `/drivers/me/associations/${invited.association.id}/termination-request`,
            d4.token,
            { reason: 'Leaving immediately' },
          ),
          'direct termination',
        );
        assert.equal(terminated.association.status, 'TERMINATED');
      });
    });

    // -----------------------------------------------------------------------------------------
    // Operator licence / activation validation
    // -----------------------------------------------------------------------------------------
    const operatorF = await createOperator('licence', 'APPROVED', { licenceExpiresAt: null });
    const d5Association = await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: d5.profile.id,
        tvdeOperatorId: operatorF.operator.id,
        status: 'PENDING_REVIEW',
        initiatedBy: 'OPERATOR',
        requestedById: operatorF.id,
        driverConsentAt: new Date(),
        ...signedContract(`CT-${RUN}-D5`),
        contractSignedAt: new Date(),
      },
    });

    await test('activation rejects a missing licence expiry', async () => {
      const r = await call(
        'PATCH',
        `/operator/associations/${d5Association.id}/confirm`,
        operatorF.token,
        {},
      );
      expectStatus(r, 409, 'OPERATOR_LICENCE_EXPIRY_MISSING', 'missing expiry');
    });

    await test('activation rejects an expired licence', async () => {
      await prisma.tvdeOperator.update({
        where: { id: operatorF.operator.id },
        data: { licenceExpiresAt: PAST },
      });
      const r = await call(
        'PATCH',
        `/operator/associations/${d5Association.id}/confirm`,
        operatorF.token,
        {},
      );
      expectStatus(r, 409, 'OPERATOR_LICENCE_EXPIRED', 'expired');
    });

    await test('activation rejects a missing IMT licence number', async () => {
      await prisma.tvdeOperator.update({
        where: { id: operatorF.operator.id },
        data: { licenceExpiresAt: FUTURE, imtLicenceNumber: null },
      });
      const r = await call(
        'PATCH',
        `/operator/associations/${d5Association.id}/confirm`,
        operatorF.token,
        {},
      );
      expectStatus(r, 409, 'OPERATOR_LICENCE_MISSING', 'missing number');
    });

    await test('licence renewal unblocks activation', async () => {
      await prisma.tvdeOperator.update({
        where: { id: operatorF.operator.id },
        data: { imtLicenceNumber: `IMT-AI-${RUN}-licence` },
      });
      ok(
        await call('PATCH', '/operator/licence', operatorF.token, {
          licenceExpiresAt: ISO(FUTURE),
        }),
        'renew licence',
      );
      const data = ok(
        await call(
          'PATCH',
          `/operator/associations/${d5Association.id}/confirm`,
          operatorF.token,
          {},
        ),
        'confirm',
      );
      assert.equal(data.association.status, 'ACTIVE');
    });

    await test('an unapproved Operator cannot invite', async () => {
      const r = await call('POST', '/operator/associations', operatorC.token, {
        driverProfileId: d5.profile.id,
        ...signedContract(`CT-${RUN}-C`),
      });
      expectStatus(r, 409, 'OPERATOR_NOT_ELIGIBLE', 'unapproved operator');
    });

    await test('onboarding submission rejects a past licence date', async () => {
      const onboardingUser = await newUser('TVDE_OPERATOR', 'onboarding');
      userIds.push(onboardingUser.id);
      const onboardingOperator = await prisma.tvdeOperator.create({
        data: {
          userId: onboardingUser.id,
          tradingName: `Association IT onboarding ${RUN}`,
          imtLicenceNumber: `IMT-AI-${RUN}-onboarding`,
          nif: `NIF-AI-${RUN}-onboarding`,
          latitude: 38.7223,
          longitude: -9.1393,
          street: 'Rua Teste 1',
          postalCode: '1100-000',
          country: 'PT',
          accountHolderName: 'Association IT',
          iban: 'PT50000201231234567890154',
          photoUrl: DOC,
          status: 'DRAFT',
        },
      });
      operatorIds.push(onboardingOperator.id);
      for (const type of [
        'IMT_LICENCE_CERTIFICATE',
        'REPRESENTATIVE_ID_FRONT',
        'REPRESENTATIVE_ID_BACK',
        'PROOF_OF_REGISTERED_ADDRESS',
        'COMPANY_REGISTRATION_CERTIFICATE',
        'IBAN_PROOF',
      ] as const) {
        await prisma.tvdeOperatorDocument.create({
          data: {
            operatorId: onboardingOperator.id,
            type,
            fileUrl: DOC,
            uploadedById: onboardingUser.id,
          },
        });
      }

      const submit = () =>
        OperatorService.submitOnboarding(onboardingUser.id, {
          signerType: 'MYSELF',
          signatureKey: operatorFileKey(onboardingOperator.id, 'signature'),
          termsAccepted: true,
          privacyAccepted: true,
        });

      // The licence expiry is recorded by the Admin or by the Operator's own licence route; it is
      // not required to submit onboarding. If a date is present, it must be valid.
      await prisma.tvdeOperator.update({
        where: { id: onboardingOperator.id },
        data: { licenceExpiresAt: PAST },
      });
      await assert.rejects(submit(), /must be in the future/);
      await prisma.tvdeOperator.update({
        where: { id: onboardingOperator.id },
        data: { licenceExpiresAt: FUTURE },
      });
      const submitted = await submit();
      assert.equal(submitted.status, 'SUBMITTED');
    });

    // -----------------------------------------------------------------------------------------
    // Eligibility across statuses and operator validity
    // -----------------------------------------------------------------------------------------
    let eligibilityAssociationId: string | null = null;
    const createEligibilityAssociation = async (
      status: DriverOperatorAssociationStatus,
    ): Promise<void> => {
      if (eligibilityAssociationId) {
        await prisma.driverOperatorAssociation.delete({ where: { id: eligibilityAssociationId } });
      }
      const association = await prisma.driverOperatorAssociation.create({
        data: {
          driverProfileId: d6.profile.id,
          tvdeOperatorId: operatorE.operator.id,
          status,
          initiatedBy: 'OPERATOR',
          requestedById: operatorE.id,
          ...(status === 'ACTIVE' || status === 'SUSPENDED' || status === 'TERMINATION_REQUESTED'
            ? {
                driverConsentAt: new Date(),
                operatorApprovedAt: new Date(),
                activatedAt: new Date(),
              }
            : {}),
          ...(status === 'TERMINATION_REQUESTED'
            ? {
                previousStatus: 'ACTIVE',
                terminationRequestedAt: new Date(),
                terminationRequestedById: d6.id,
                terminationRequestedByParty: 'DRIVER',
                terminationRequestReason: 'test',
              }
            : {}),
          ...(status === 'ACTIVE' || status === 'SUSPENDED'
            ? {
                ...signedContract(`CT-${RUN}-ELIG`),
                contractSignedAt: new Date(),
              }
            : {}),
        },
      });
      eligibilityAssociationId = association.id;
    };

    const evaluate = () => EligibilityService.evaluateOne(prisma, d6.id);
    const reasonCodes = (result: Awaited<ReturnType<typeof evaluate>>): string[] =>
      result.reasons.map((r) => r.code);

    await test('no association -> OPERATOR_ASSOCIATION_MISSING', async () => {
      const result = await evaluate();
      assert.ok(reasonCodes(result).includes('OPERATOR_ASSOCIATION_MISSING'));
      assert.equal(result.eligible, false);
    });

    await test('open requests -> OPERATOR_ASSOCIATION_PENDING', async () => {
      await createEligibilityAssociation('PENDING_ACCEPTANCE');
      const result = await evaluate();
      assert.ok(reasonCodes(result).includes('OPERATOR_ASSOCIATION_PENDING'));
    });

    await test('rejected -> OPERATOR_ASSOCIATION_REJECTED', async () => {
      await createEligibilityAssociation('REJECTED');
      const result = await evaluate();
      assert.ok(reasonCodes(result).includes('OPERATOR_ASSOCIATION_REJECTED'));
    });

    await test('terminated -> OPERATOR_ASSOCIATION_TERMINATED', async () => {
      await createEligibilityAssociation('TERMINATED');
      const result = await evaluate();
      assert.ok(reasonCodes(result).includes('OPERATOR_ASSOCIATION_TERMINATED'));
    });

    await test('active association with a fully valid Operator is eligible', async () => {
      await createEligibilityAssociation('ACTIVE');
      const result = await evaluate();
      assert.equal(result.eligible, true, reasonCodes(result).join());
      assert.equal(result.qualified, true);
    });

    await test('legacy ACTIVE associations without contract data stay eligible', async () => {
      await createEligibilityAssociation('ACTIVE');
      await prisma.driverOperatorAssociation.update({
        where: { id: eligibilityAssociationId as string },
        data: {
          contractType: null,
          contractReference: null,
          contractStartDate: null,
          contractEndDate: null,
          contractDocumentUrl: null,
          contractStatus: 'NOT_PROVIDED',
          contractSignedAt: null,
        },
      });
      const result = await evaluate();
      assert.equal(result.eligible, true, reasonCodes(result).join());
    });

    await test('suspended association -> OPERATOR_ASSOCIATION_SUSPENDED', async () => {
      await createEligibilityAssociation('SUSPENDED');
      const result = await evaluate();
      assert.ok(reasonCodes(result).includes('OPERATOR_ASSOCIATION_SUSPENDED'));
    });

    await test('termination requested stays operational with a warning', async () => {
      await createEligibilityAssociation('TERMINATION_REQUESTED');
      const result = await evaluate();
      assert.equal(result.eligible, true, reasonCodes(result).join());
      assert.ok(
        result.warnings.some(
          (w) => w.code === 'OPERATOR_ASSOCIATION_TERMINATION_REQUESTED',
        ),
      );
    });

    await test('Operator status and licence failures block eligibility', async () => {
      await createEligibilityAssociation('ACTIVE');

      await prisma.tvdeOperator.update({
        where: { id: operatorE.operator.id },
        data: { status: 'SUSPENDED' },
      });
      assert.ok(reasonCodes(await evaluate()).includes('OPERATOR_SUSPENDED'));

      await prisma.tvdeOperator.update({
        where: { id: operatorE.operator.id },
        data: { status: 'REJECTED' },
      });
      assert.ok(reasonCodes(await evaluate()).includes('OPERATOR_NOT_APPROVED'));

      await prisma.tvdeOperator.update({
        where: { id: operatorE.operator.id },
        data: { status: 'APPROVED', licenceExpiresAt: PAST },
      });
      assert.ok(reasonCodes(await evaluate()).includes('OPERATOR_LICENCE_EXPIRED'));

      await prisma.tvdeOperator.update({
        where: { id: operatorE.operator.id },
        data: { licenceExpiresAt: FUTURE, imtLicenceNumber: null },
      });
      assert.ok(reasonCodes(await evaluate()).includes('OPERATOR_LICENCE_MISSING'));

      await prisma.tvdeOperator.update({
        where: { id: operatorE.operator.id },
        data: { imtLicenceNumber: `IMT-AI-${RUN}-eligibility` },
      });
      assert.equal((await evaluate()).eligible, true);
    });

    await test('the seeded ready Driver remains eligible (regression)', async () => {
      const seeded = await prisma.user.findUnique({
        where: { email: 'driver.ready@deligo.test' },
        select: { id: true },
      });
      if (!seeded) {
        console.log('   (seed driver not present, skipped)');
        return;
      }
      const result = await EligibilityService.evaluateOne(prisma, seeded.id);
      assert.ok(
        !reasonCodes(result).some(
          (code) =>
            code.startsWith('OPERATOR_ASSOCIATION_') || code.startsWith('OPERATOR_LICENCE_'),
        ),
        reasonCodes(result).join(),
      );
    });
  } finally {
    try {
      await prisma.driverOperatorAssociation.deleteMany({
        where: {
          OR: [
            { tvdeOperatorId: { in: operatorIds } },
            { driverProfileId: { in: profileIds } },
          ],
        },
      });
      await prisma.driverVehicleAssignment.deleteMany({
        where: {
          OR: [{ driverProfileId: { in: profileIds } }, { vehicleId: { in: vehicleIds } }],
        },
      });
      await prisma.vehicleDocument.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
      await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
      await prisma.driverDocumentRecord.deleteMany({
        where: { driverProfileId: { in: profileIds } },
      });
      await prisma.tvdeOperatorDocument.deleteMany({
        where: { operatorId: { in: operatorIds } },
      });
      await prisma.operatorMember.deleteMany({
        where: { OR: [{ tvdeOperatorId: { in: operatorIds } }, { userId: { in: userIds } }] },
      });
      await prisma.operatorAuditLog.deleteMany({ where: { tvdeOperatorId: { in: operatorIds } } });
      await prisma.operatorLicenceRenewal.deleteMany({
        where: { tvdeOperatorId: { in: operatorIds } },
      });
      await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
      const removable = await withoutAuditedUsers(prisma, userIds);
      await prisma.user.deleteMany({ where: { id: { in: removable } } });
    } finally {
      server.close();
      await prisma.$disconnect();
    }
  }

  console.log(`\n${passed} checks passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
