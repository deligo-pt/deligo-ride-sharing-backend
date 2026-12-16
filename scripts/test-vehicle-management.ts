/**
 * Part 7 Vehicle Management end-to-end integration suite.
 *
 * Exercises the real Express app, Prisma schema and database:
 *  - Operator/Fleet Manager access and permissions;
 *  - cross-Operator isolation;
 *  - DRAFT -> PENDING_REVIEW -> APPROVED/REJECTED;
 *  - document upload, replacement, versioning and verification;
 *  - mandatory rejection reasons;
 *  - document-aware approval;
 *  - suspension, reinstatement, deactivation and reactivation;
 *  - expiry sweep, history and Driver eligibility;
 *  - Driver read-only vehicle route;
 *  - notifications and append-only history.
 *
 * Requirements:
 *  - NODE_ENV must not be "production".
 *  - DATABASE_URL must point to a development database. A non-local database requires
 *    ALLOW_HOSTED_DB_TEST=true.
 *  - No Redis server is required: the suite installs the test-only in-memory stand-in.
 *
 * Run: `npm run test:vehicle-management`
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import type { FleetManagerPermission } from '@prisma/client';
import { vehicleFileKey } from './helpers/private-files';
import { installFakeRedis } from './helpers/fake-redis';
import { addQualifications, verifiedCompliance } from './helpers/compliance-fixtures';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { withoutAuditedUsers } from './helpers/audited-users';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const refuse = (reason: string): never => {
  console.error(`Refusing to run the vehicle management suite: ${reason}`);
  process.exit(1);
};

if (process.env.NODE_ENV === 'production') refuse('NODE_ENV must not be "production".');
if (!process.env.DATABASE_URL) refuse('DATABASE_URL is not set.');

const databaseHosts = (): string[] => {
  try {
    const url = new URL(process.env.DATABASE_URL as string);
    const overrides = url.searchParams.getAll('host');
    return (overrides.length > 0 ? overrides : [url.hostname]).map((host) => host.toLowerCase());
  } catch {
    return refuse('DATABASE_URL is not a valid connection URL.');
  }
};

const remoteHosts = databaseHosts().filter((host) => !LOCAL_HOSTS.has(host));
if (remoteHosts.length > 0 && process.env.ALLOW_HOSTED_DB_TEST !== 'true') {
  refuse(
    `DATABASE_URL points to a non-local host (${remoteHosts.join(', ')}). ` +
      'Run with ALLOW_HOSTED_DB_TEST=true for a disposable development database.',
  );
}

process.env.NODE_ENV = 'test';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.BULKGATE_APPLICATION_ID = '';
process.env.BULKGATE_APPLICATION_TOKEN = '';

installFakeRedis();

/* eslint-disable @typescript-eslint/no-require-imports */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { withAdminMfa } = require('./helpers/admin-mfa') as typeof import('./helpers/admin-mfa');
const { VehicleExpiryService } = require('../src/modules/vehicle/vehicle.expiry.service') as typeof import('../src/modules/vehicle/vehicle.expiry.service');
const { EligibilityService } = require('../src/modules/driver/eligibility.service') as typeof import('../src/modules/driver/eligibility.service');
/* eslint-enable @typescript-eslint/no-require-imports */

interface Res {
  status: number;
  body: { message?: string; code?: string; data?: any; meta?: any };
}

const RUN = crypto.randomBytes(4).toString('hex');
const PASSWORD = 'Test@12345';
const FUTURE = new Date(Date.now() + 365 * 86_400_000).toISOString();
const PAST = new Date(Date.now() - 86_400_000);
const DOC = (name: string) =>
  `http://localhost:9001/deligo-ride-sharing/vehicle-documents/${name}.pdf`;

const VEHICLE_PERMISSIONS: FleetManagerPermission[] = [
  'VEHICLE_VIEW',
  'VEHICLE_CREATE',
  'VEHICLE_UPDATE',
  'VEHICLE_DOCUMENT_MANAGE',
  'VEHICLE_SUSPEND',
  'VEHICLE_DEACTIVATE',
];

let passed = 0;
const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`✅ ${passed} - ${name}`);
};

async function main(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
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
  const ok = (response: Res, label: string): any => {
    assert.ok(
      response.status < 300,
      `${label}: HTTP ${response.status} ${response.body.message} (${response.body.code})`,
    );
    return response.body.data;
  };

  const userIds: string[] = [];
  const operatorIds: string[] = [];
  const membershipIds: string[] = [];
  const profileIds: string[] = [];
  const vehicleIds: string[] = [];

  const newUser = async (
    role: 'TVDE_OPERATOR' | 'FLEET_MANAGER' | 'ADMIN' | 'DRIVER',
    tag: string,
  ) => {
    const email = `vh7-it.${RUN}.${tag}@deligo.test`;
    const user = await prisma.user.create({
      data: {
        email,
        role,
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `VH7${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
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
    userIds.push(user.id);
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
    return ok(response, 'login').tokens.accessToken;
  };

  const newOperator = async (tag: string) => {
    const owner = await newUser('TVDE_OPERATOR', `owner-${tag}`);
    const operator = await prisma.tvdeOperator.create({
      data: {
        userId: owner.id,
        tradingName: `Vehicle IT ${tag} ${RUN}`,
        legalCompanyName: `Vehicle IT ${tag} ${RUN} Lda`,
        imtLicenceNumber: `VH7-IMT-${RUN}-${tag}`,
        licenceExpiresAt: new Date(FUTURE),
        status: 'APPROVED',
        submittedAt: new Date(),
        reviewedAt: new Date(),
      },
    });
    operatorIds.push(operator.id);
    return { operator, owner };
  };

  const newFleetManager = async (
    tag: string,
    operatorId: string,
    permissions: FleetManagerPermission[],
  ) => {
    const user = await newUser('FLEET_MANAGER', `fm-${tag}`);
    const membership = await prisma.operatorMember.create({
      data: {
        userId: user.id,
        tvdeOperatorId: operatorId,
        status: 'ACTIVE',
        activatedAt: new Date(),
        permissions,
      },
    });
    membershipIds.push(membership.id);
    return user;
  };

  const newDriver = async (tag: string, operatorId: string) => {
    const user = await newUser('DRIVER', tag);
    const profile = await prisma.driverProfile.create({
      data: {
        userId: user.id,
        kycStatus: 'APPROVED',
        licenseNumber: `VH7-DL-${RUN}-${tag}`,
        licenseExpiresAt: new Date(FUTURE),
        imtDriverRegistrationNumber: `IMT-${RUN}-${tag}`,
        ...verifiedCompliance(),
        isAvailable: true,
      },
    });
    profileIds.push(profile.id);
    await addQualifications(prisma, profile.id, user.id);
    await prisma.driverDocument.create({
      data: {
        driverProfileId: profile.id,
        verificationStatus: 'APPROVED',
        drivingLicenseUrl: DOC('licence'),
        drivingLicenseExpiresAt: new Date(FUTURE),
        nationalIdUrl: DOC('id'),
        driverSelfieUrl: DOC('selfie'),
        proofOfAddressUrl: DOC('address'),
        taxIdUrl: DOC('tax'),
      },
    });
    await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: profile.id,
        tvdeOperatorId: operatorId,
        status: 'ACTIVE',
        initiatedBy: 'OPERATOR',
        driverConsentAt: new Date(),
        operatorApprovedAt: new Date(),
        activatedAt: new Date(),
      },
    });
    return { ...user, profileId: profile.id };
  };

  let vehicleId: string | null = null;

  try {
    const operatorA = await newOperator('a');
    const operatorB = await newOperator('b');
    const fmFull = await newFleetManager('full', operatorA.operator.id, VEHICLE_PERMISSIONS);
    const fmLimited = await newFleetManager('limited', operatorA.operator.id, ['VEHICLE_VIEW']);
    const admin = await newUser('ADMIN', 'admin');
    const driver = await newDriver('driver', operatorA.operator.id);

    const ownerToken = await login('/auth/operator/login', operatorA.owner.email);
    const ownerBToken = await login('/auth/operator/login', operatorB.owner.email);
    const fmFullToken = await login('/auth/fleet-manager/login', fmFull.email);
    const fmLimitedToken = await login('/auth/fleet-manager/login', fmLimited.email);
    const adminToken = await login('/auth/admin/login', admin.email);
    const driverToken = await login('/auth/driver/login', driver.email);

    const plate = `VH7-${RUN}`.toUpperCase();
    const vehicleBody = {
      vehicleClass: 'ECONOMY',
      vehicleType: 'Sedan',
      brand: 'Toyota',
      model: 'Corolla',
      year: 2022,
      color: 'White',
      licensePlate: plate,
      capacity: 4,
      vin: `1HGCM82633A${RUN.toUpperCase()}`.slice(0, 17),
      registrationNumber: `REG-${RUN}`,
      registrationAuthority: 'IMT',
      registrationDate: new Date().toISOString(),
      registrationExpiryDate: FUTURE,
      insuranceProvider: 'IT Seguros',
      insurancePolicyNumber: `POL-${RUN}`,
      insuranceStartDate: new Date().toISOString(),
      insuranceExpiryDate: FUTURE,
      inspectionType: 'PERIODIC',
      inspectionDate: new Date().toISOString(),
      inspectionExpiryDate: FUTURE,
    };

    await test('Operator creates a DRAFT vehicle and receives Part 7 aliases', async () => {
      const created = ok(await call('POST', '/operator/vehicles', ownerToken, vehicleBody), 'create');
      vehicleId = created.id;
      vehicleIds.push(created.id);
      assert.equal(created.status, 'DRAFT');
      assert.equal(created.approvalStatus, 'DRAFT');
      assert.equal(created.make, vehicleBody.brand);
      assert.equal(created.registrationPlate, plate);
      assert.equal(created.passengerCapacity, 4);
      assert.equal(created.vehicleCategory, 'Sedan');
      assert.ok(Array.isArray(created.history));
      assert.ok(created.history.some((entry: any) => entry.action === 'CREATED'));
    });

    await test('Fleet Manager permissions and cross-Operator isolation are enforced', async () => {
      const list = ok(await call('GET', '/operator/vehicles', fmFullToken), 'fm list');
      assert.ok(Array.isArray(list));
      assert.equal((await call('POST', '/operator/vehicles', fmLimitedToken, vehicleBody)).status, 403);
      assert.equal((await call('GET', `/operator/vehicles/${vehicleId}`, ownerBToken)).status, 404);
      const otherList = ok(await call('GET', '/operator/vehicles', ownerBToken), 'other list');
      assert.equal(otherList.length, 0);
    });

    await test('Duplicate plate is rejected without creating another vehicle', async () => {
      const duplicate = await call('POST', '/operator/vehicles', ownerToken, {
        ...vehicleBody,
        vin: undefined,
      });
      assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
    });

    await test('Submission without documents is refused', async () => {
      const response = await call(
        'POST',
        `/operator/vehicles/${vehicleId}/submit`,
        ownerToken,
      );
      assert.equal(response.status, 400, JSON.stringify(response.body));
      assert.equal(response.body.code, 'VEHICLE_DOCUMENTS_NOT_READY');
    });

    await test('OTHER document requires a label', async () => {
      const response = await call(
        'POST',
        `/operator/vehicles/${vehicleId}/documents`,
        ownerToken,
        {
          category: 'OTHER',
          storageKey: vehicleFileKey(operatorA.operator.id, 'other'),
          expiresAt: FUTURE,
        },
      );
      assert.equal(response.status, 422, JSON.stringify(response.body));
    });

    const addDoc = async (category: string, name: string) => {
      const response = ok(
        await call('POST', `/operator/vehicles/${vehicleId}/documents`, ownerToken, {
          category,
          documentNumber: `DOC-${name}-${RUN}`,
          storageKey: vehicleFileKey(operatorA.operator.id, name),
          issuedAt: new Date().toISOString(),
          expiresAt: FUTURE,
        }),
        `add ${category}`,
      );
      return response.currentDocuments.find(
        (document: any) => document.category === category,
      );
    };

    const registration = await addDoc('VEHICLE_REGISTRATION_CERTIFICATE', 'registration');
    let insurance = await addDoc('INSURANCE_CERTIFICATE', 'insurance');
    const inspection = await addDoc('PERIODIC_INSPECTION_CERTIFICATE', 'inspection');

    await test('Submission without TVDE registration evidence is refused', async () => {
      const response = await call('POST', `/operator/vehicles/${vehicleId}/submit`, ownerToken);
      assert.equal(response.status, 400, JSON.stringify(response.body));
      assert.equal(response.body.code, 'VEHICLE_DOCUMENTS_NOT_READY');
      assert.ok(JSON.stringify(response.body).includes('TVDE'), JSON.stringify(response.body));
    });

    const tvdeEvidence = await addDoc('TVDE_REGISTRATION_EVIDENCE', 'tvde');

    await test('Vehicle submits for review after mandatory documents exist', async () => {
      const submitted = ok(
        await call('POST', `/operator/vehicles/${vehicleId}/submit`, ownerToken),
        'submit',
      );
      assert.equal(submitted.status, 'PENDING_REVIEW');
      assert.ok(submitted.history.some((entry: any) => entry.action === 'SUBMITTED'));
    });

    await test('Operator cannot approve a vehicle', async () => {
      const response = await call('PATCH', `/vehicles/${vehicleId}/review`, ownerToken, {
        decision: 'APPROVED',
      });
      assert.equal(response.status, 403, JSON.stringify(response.body));
    });

    await test('Approval is blocked until every mandatory document is verified', async () => {
      const response = await call('PATCH', `/vehicles/${vehicleId}/review`, adminToken, {
        decision: 'APPROVED',
      });
      assert.equal(response.status, 400, JSON.stringify(response.body));
      assert.equal(response.body.code, 'VEHICLE_NOT_COMPLIANT');
    });

    await test('Document review, rejection reasons and version replacement work', async () => {
      const startReview = ok(
        await call(
          'PATCH',
          `/vehicles/${vehicleId}/documents/${registration.id}/review`,
          adminToken,
          { status: 'UNDER_REVIEW' },
        ),
        'under review',
      );
      assert.equal(startReview.document.status, 'UNDER_REVIEW');

      const rejectNoReason = await call(
        'PATCH',
        `/vehicles/${vehicleId}/documents/${insurance.id}/review`,
        adminToken,
        { status: 'REJECTED' },
      );
      assert.equal(rejectNoReason.status, 422, JSON.stringify(rejectNoReason.body));

      const rejected = ok(
        await call(
          'PATCH',
          `/vehicles/${vehicleId}/documents/${insurance.id}/review`,
          adminToken,
          { status: 'REJECTED', reason: 'Policy number unreadable' },
        ),
        'reject doc',
      );
      assert.equal(rejected.document.status, 'REJECTED');

      const replacement = ok(
        await call('POST', `/operator/vehicles/${vehicleId}/documents`, fmFullToken, {
          category: 'INSURANCE_CERTIFICATE',
          documentNumber: `POL2-${RUN}`,
          storageKey: vehicleFileKey(operatorA.operator.id, 'insurance-v2'),
          issuedAt: new Date().toISOString(),
          expiresAt: FUTURE,
        }),
        'replace insurance',
      );
      insurance = replacement.currentDocuments.find(
        (document: any) => document.category === 'INSURANCE_CERTIFICATE',
      );
      assert.equal(insurance.version, 2);
      const versions = replacement.documents.filter(
        (document: any) => document.category === 'INSURANCE_CERTIFICATE',
      );
      assert.equal(
        versions.find((document: any) => document.version === 1).status,
        'SUPERSEDED',
      );
    });

    await test('Admin verifies all current documents and approves the vehicle', async () => {
      for (const document of [registration, insurance, inspection, tvdeEvidence]) {
        const response = ok(
          await call(
            'PATCH',
            `/vehicles/${vehicleId}/documents/${document.id}/review`,
            adminToken,
            { status: 'VERIFIED' },
          ),
          'verify doc',
        );
        assert.equal(response.document.status, 'VERIFIED');
      }

      const approved = ok(
        await call('PATCH', `/vehicles/${vehicleId}/review`, adminToken, {
          decision: 'APPROVED',
        }),
        'approve',
      );
      assert.equal(approved.status, 'APPROVED');
      assert.ok(approved.history.some((entry: any) => entry.action === 'APPROVED'));
    });

    await test('Driver vehicle route is read-only and returns the new aliases', async () => {
      await prisma.driverVehicleAssignment.create({
        data: {
          driverProfileId: driver.profileId,
          vehicleId: vehicleId!,
          status: 'ACTIVE',
          activatedAt: new Date(),
        },
      });
      const mine = ok(await call('GET', '/vehicles/me', driverToken), 'my vehicle');
      assert.equal(mine.registrationPlate, plate);
      assert.equal(mine.status, 'APPROVED');
      assert.equal((await call('POST', '/vehicles', driverToken, vehicleBody)).status, 404);
      assert.equal((await call('PATCH', '/vehicles', driverToken, { color: 'Black' })).status, 404);
    });

    await test('Fleet Manager suspends, Admin reinstates, deactivates and reactivates', async () => {
      const suspended = ok(
        await call('PATCH', `/operator/vehicles/${vehicleId}/suspend`, fmFullToken, {
          reason: 'Fleet compliance check',
        }),
        'suspend',
      );
      assert.equal(suspended.status, 'SUSPENDED');
      assert.equal(suspended.previousStatus, 'APPROVED');

      const reinstated = ok(
        await call('PATCH', `/vehicles/${vehicleId}/reinstate`, adminToken, {}),
        'reinstate',
      );
      assert.equal(reinstated.status, 'APPROVED');

      const deactivated = ok(
        await call('PATCH', `/vehicles/${vehicleId}/deactivate`, adminToken, {
          reason: 'Temporary retirement',
        }),
        'deactivate',
      );
      assert.equal(deactivated.status, 'DEACTIVATED');

      const reactivated = ok(
        await call('PATCH', `/vehicles/${vehicleId}/reactivate`, adminToken, {}),
        'reactivate',
      );
      assert.equal(reactivated.status, 'PENDING_REVIEW');
    });

    await test('Vehicle rejection requires a reason and resubmission reaches approval', async () => {
      const noReason = await call('PATCH', `/vehicles/${vehicleId}/review`, adminToken, {
        decision: 'REJECTED',
      });
      assert.equal(noReason.status, 422, JSON.stringify(noReason.body));

      const rejected = ok(
        await call('PATCH', `/vehicles/${vehicleId}/review`, adminToken, {
          decision: 'REJECTED',
          reason: 'Insurance requires a clearer scan',
        }),
        'reject vehicle',
      );
      assert.equal(rejected.status, 'REJECTED');
      assert.equal(rejected.rejectionReason, 'Insurance requires a clearer scan');

      const edited = ok(
        await call('PATCH', `/operator/vehicles/${vehicleId}`, ownerToken, { color: 'Black' }),
        'edit rejected',
      );
      assert.equal(edited.status, 'REJECTED');

      const resubmitted = ok(
        await call('POST', `/operator/vehicles/${vehicleId}/submit`, ownerToken),
        'resubmit',
      );
      assert.equal(resubmitted.status, 'PENDING_REVIEW');

      const approved = ok(
        await call('PATCH', `/vehicles/${vehicleId}/review`, adminToken, {
          decision: 'APPROVED',
        }),
        'approve again',
      );
      assert.equal(approved.status, 'APPROVED');
      assert.ok(approved.history.some((entry: any) => entry.action === 'RESUBMITTED'));
    });

    await test('Expiry sweep expires the vehicle, documents and Driver eligibility', async () => {
      const currentInsurance = await prisma.vehicleDocument.findFirstOrThrow({
        where: {
          vehicleId: vehicleId!,
          category: 'INSURANCE_CERTIFICATE',
          isCurrent: true,
        },
      });
      await prisma.vehicleDocument.update({
        where: { id: currentInsurance.id },
        data: {
          issuedAt: new Date(Date.now() - 2 * 86_400_000),
          expiresAt: PAST,
        },
      });
      await prisma.vehicle.update({
        where: { id: vehicleId! },
        data: { insuranceExpiryDate: PAST },
      });

      const sweep = await VehicleExpiryService.sweep();
      assert.ok(sweep.scanned >= 1);

      const expired = await prisma.vehicle.findUniqueOrThrow({
        where: { id: vehicleId! },
        include: { documents: true, history: true },
      });
      assert.equal(expired.approvalStatus, 'EXPIRED');
      assert.equal(expired.previousStatus, 'APPROVED');
      assert.equal(
        expired.documents.find((document) => document.id === currentInsurance.id)?.status,
        'EXPIRED',
      );
      assert.ok(expired.history.some((entry) => entry.action === 'EXPIRED'));
      assert.ok(expired.history.some((entry) => entry.action === 'DOCUMENT_EXPIRED'));

      const eligibility = await EligibilityService.evaluateOne(prisma, driver.id);
      const codes = eligibility.reasons.map((entry) => entry.code);
      assert.ok(codes.includes('VEHICLE_EXPIRED'), JSON.stringify(codes));
      assert.ok(codes.includes('VEHICLE_DOCUMENT_EXPIRED'), JSON.stringify(codes));
    });

    await test('Admin list returns data array and pagination meta', async () => {
      const response = await call('GET', `/vehicles?search=${plate}`, adminToken);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.ok(Array.isArray(response.body.data));
      assert.equal(response.body.meta.total, 1);
      assert.equal(response.body.data[0].status, 'EXPIRED');
    });

    await test('Expired vehicle renewal and approval restore compliance', async () => {
      const replacement = ok(
        await call('POST', `/operator/vehicles/${vehicleId}/documents`, ownerToken, {
          category: 'INSURANCE_CERTIFICATE',
          documentNumber: `POL3-${RUN}`,
          storageKey: vehicleFileKey(operatorA.operator.id, 'insurance-v3'),
          issuedAt: new Date().toISOString(),
          expiresAt: FUTURE,
        }),
        'renew insurance',
      );
      assert.equal(replacement.status, 'PENDING_REVIEW');
      const renewed = replacement.currentDocuments.find(
        (document: any) => document.category === 'INSURANCE_CERTIFICATE',
      );
      assert.equal(renewed.version, 3);

      for (const document of replacement.currentDocuments as any[]) {
        if (document.status !== 'VERIFIED') {
          ok(
            await call(
              'PATCH',
              `/vehicles/${vehicleId}/documents/${document.id}/review`,
              adminToken,
              { status: 'VERIFIED' },
            ),
            'verify renewed',
          );
        }
      }

      // The summary date was also expired; renew it through the vehicle update endpoint.
      ok(
        await call('PATCH', `/operator/vehicles/${vehicleId}`, ownerToken, {
          insuranceExpiryDate: FUTURE,
        }),
        'renew summary date',
      );

      const approved = ok(
        await call('PATCH', `/vehicles/${vehicleId}/review`, adminToken, {
          decision: 'APPROVED',
        }),
        'reapprove',
      );
      assert.equal(approved.status, 'APPROVED');

      const eligibility = await EligibilityService.evaluateOne(prisma, driver.id);
      assert.equal(eligibility.eligible, true, JSON.stringify(eligibility.reasons));
    });

    await test('Notifications and append-only history were written', async () => {
      const notificationCount = await prisma.notification.count({
        where: { userId: { in: [operatorA.owner.id, driver.id] } },
      });
      assert.ok(notificationCount > 0, 'expected Operator/Driver notifications');

      const history = await prisma.vehicleHistory.findMany({
        where: { vehicleId: vehicleId! },
        orderBy: { createdAt: 'asc' },
      });
      const actions = new Set(history.map((entry) => entry.action));
      for (const action of [
        'CREATED',
        'UPDATED',
        'SUBMITTED',
        'DOCUMENT_ADDED',
        'DOCUMENT_REPLACED',
        'DOCUMENT_UNDER_REVIEW',
        'DOCUMENT_REJECTED',
        'DOCUMENT_VERIFIED',
        'APPROVED',
        'REJECTED',
        'RESUBMITTED',
        'SUSPENDED',
        'REINSTATED',
        'DEACTIVATED',
        'REACTIVATED',
        'EXPIRED',
        'DOCUMENT_EXPIRED',
      ]) {
        assert.ok(actions.has(action as any), `missing history action ${action}`);
      }
    });

    console.log(`\n${passed} vehicle management integration checks passed.`);
  } finally {
    if (vehicleIds.length > 0) {
      await prisma.driverVehicleAssignment.deleteMany({
        where: { vehicleId: { in: vehicleIds } },
      });
      await prisma.vehicleDocument.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
      await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
    }
    if (profileIds.length > 0) {
      await prisma.driverOperatorAssociation.deleteMany({
        where: { driverProfileId: { in: profileIds } },
      });
      await prisma.driverDocumentRecord.deleteMany({
        where: { driverProfileId: { in: profileIds } },
      });
      await prisma.driverDocument.deleteMany({ where: { driverProfileId: { in: profileIds } } });
      await prisma.driverProfile.deleteMany({ where: { id: { in: profileIds } } });
    }
    if (membershipIds.length > 0) {
      await prisma.operatorMember.deleteMany({ where: { id: { in: membershipIds } } });
    }
    if (operatorIds.length > 0) {
      await prisma.tvdeOperatorDocument.deleteMany({
        where: { operatorId: { in: operatorIds } },
      });
      await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
    }
    if (userIds.length > 0) {
      await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
      const removable = await withoutAuditedUsers(prisma, userIds);
      await prisma.user.deleteMany({ where: { id: { in: removable } } });
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  }
}

main()
  .then(() => process.exit(0))
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
