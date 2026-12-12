/**
 * Executes the Part 8 folders of the unified Postman collection end-to-end with Newman.
 *
 * It:
 *  - verifies the seeded Operator, Fleet Managers and Admin exist with the expected permissions;
 *  - creates dedicated positive and negative Driver/Vehicle fixtures (never uses the seeded
 *    Driver-Vehicle assignment);
 *  - starts the API in-process with the test-only Redis stand-in;
 *  - runs the three `Part 8 - ...` folders;
 *  - removes every fixture and the generated environment/report files.
 *
 * Run: `npm run test:postman:part8`
 */
import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import type { VehicleDocumentCategory } from '@prisma/client';
import { installFakeRedis } from './helpers/fake-redis';
import { addQualifications, verifiedCompliance } from './helpers/compliance-fixtures';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const refuse = (reason: string): never => {
  console.error(`Refusing to run the Part 8 Postman workflow: ${reason}`);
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

/* eslint-disable @typescript-eslint/no-require-imports -- app must load after the Redis stand-in */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join('postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join('postman', 'DeliGo-TVDE-Local.postman_environment.json');
const TEMP_DIR = path.join(ROOT, '.tmp-part8-postman');
const TEMP_ENVIRONMENT = path.join(TEMP_DIR, 'environment.json');
const REPORT_JSON = path.join(TEMP_DIR, 'part8-newman.json');
const RUN = crypto.randomBytes(4).toString('hex');
const FUTURE = new Date(Date.now() + 365 * 86_400_000);
const PAST = new Date(Date.now() - 86_400_000);
const ISSUED = new Date('2020-01-01T00:00:00.000Z');
const DOC_URL = 'http://localhost:9001/deligo-ride-sharing/vehicle-documents/part8-doc.pdf';

interface EnvValue {
  key: string;
  value: string;
  type?: string;
  enabled?: boolean;
}

interface EnvFile {
  values: EnvValue[];
}

const template = JSON.parse(fs.readFileSync(ENVIRONMENT, 'utf8')) as EnvFile;
const envValue = (key: string): string =>
  template.values.find((entry) => entry.key === key)?.value ?? '';
const domain = envValue('testEmailDomain') || 'deligo.test';

const values = template.values.map((entry) => ({ ...entry }));
const setEnv = (key: string, value: string): void => {
  const existing = values.find((item) => item.key === key);
  if (existing) existing.value = value;
  else values.push({ key, value, type: 'default', enabled: true });
};

const unique = (prefix: string): string =>
  `${prefix}-${RUN}-${crypto.randomBytes(2).toString('hex')}`.toUpperCase();
const emailFor = (tag: string): string => `part8.${RUN}.${tag}@${domain}`;

async function login(baseUrl: string, route: string, email: string, password: string): Promise<string> {
  const response = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const payload = (await response.json()) as {
    data?: { tokens?: { accessToken?: string } };
    message?: string;
  };
  const token = payload.data?.tokens?.accessToken;
  if (!response.ok || !token) {
    throw new Error(`Login failed for ${route}: ${response.status} ${payload.message ?? ''}`);
  }
  return token;
}

const createdUserIds: string[] = [];
const createdProfileIds: string[] = [];
const createdOperatorIds: string[] = [];
const createdVehicleIds: string[] = [];

const makeUser = async (tag: string, role: 'DRIVER' | 'TVDE_OPERATOR') => {
  const user = await prisma.user.create({
    data: {
      email: emailFor(tag),
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: unique('P8'),
    },
    select: { id: true, email: true },
  });
  createdUserIds.push(user.id);
  return user;
};

const makeOperator = async (tag: string) => {
  const user = await makeUser(tag, 'TVDE_OPERATOR');
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: user.id,
      tradingName: `Part 8 ${tag}`,
      legalCompanyName: `Part 8 ${tag} Lda`,
      imtLicenceNumber: unique('IMT-OP'),
      nif: unique('NIF-OP'),
      licenceExpiresAt: FUTURE,
      status: 'APPROVED',
      submittedAt: new Date(),
    },
    select: { id: true },
  });
  createdOperatorIds.push(operator.id);
  return { user, operator };
};

interface DriverOptions {
  operatorId?: string;
  associationStatus?: 'ACTIVE' | 'SUSPENDED';
  documents?: boolean;
  licenceExpiresAt?: Date;
  imt?: string | null;
}

const makeDriver = async (tag: string, options: DriverOptions = {}) => {
  const user = await makeUser(tag, 'DRIVER');
  const profile = await prisma.driverProfile.create({
    data: {
      userId: user.id,
      kycStatus: 'APPROVED',
      licenseNumber: unique('DL'),
      licenseExpiresAt: options.licenceExpiresAt ?? FUTURE,
      imtDriverRegistrationNumber:
        options.imt === undefined ? unique('IMT-DRV') : options.imt,
      ...verifiedCompliance(),
      isAvailable: false,
    },
    select: { id: true },
  });
  createdProfileIds.push(profile.id);
  await addQualifications(prisma, profile.id, user.id);

  if (options.documents !== false) {
    await prisma.driverDocument.create({
      data: {
        driverProfileId: profile.id,
        verificationStatus: 'APPROVED',
        drivingLicenseUrl: DOC_URL,
        drivingLicenseExpiresAt: options.licenceExpiresAt ?? FUTURE,
        nationalIdUrl: DOC_URL,
        driverSelfieUrl: DOC_URL,
        proofOfAddressUrl: DOC_URL,
        taxIdUrl: DOC_URL,
      },
    });
  }

  let associationId: string | null = null;
  if (options.operatorId) {
    const association = await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: profile.id,
        tvdeOperatorId: options.operatorId,
        status: options.associationStatus ?? 'ACTIVE',
        initiatedBy: 'OPERATOR',
        requestedById: user.id,
        driverConsentAt: new Date(),
        operatorApprovedAt: new Date(),
        activatedAt: new Date(),
      },
      select: { id: true },
    });
    associationId = association.id;
  }

  return { user, profile, associationId };
};

interface VehicleOptions {
  approvalStatus?: 'APPROVED' | 'PENDING_REVIEW';
  insuranceExpiryDate?: Date;
  inspectionExpiryDate?: Date;
  tvdeRegistrationExpiryDate?: Date;
}

const makeVehicle = async (
  operator: { user: { id: string }; operator: { id: string } },
  options: VehicleOptions = {},
) => {
  const vehicle = await prisma.vehicle.create({
    data: {
      tvdeOperatorId: operator.operator.id,
      vehicleClass: 'ECONOMY',
      vehicleType: 'Sedan',
      brand: 'Part8',
      model: 'Fixture',
      year: 2023,
      color: 'White',
      licensePlate: unique('P8'),
      capacity: 4,
      registrationNumber: unique('REG'),
      registrationAuthority: 'IMT',
      registrationDate: ISSUED,
      registrationExpiryDate: FUTURE,
      insuranceProvider: 'Part8 Insurance',
      insurancePolicyNumber: unique('POL'),
      insuranceStartDate: ISSUED,
      insuranceExpiryDate: options.insuranceExpiryDate ?? FUTURE,
      inspectionType: 'PERIODIC',
      inspectionDate: ISSUED,
      inspectionExpiryDate: options.inspectionExpiryDate ?? FUTURE,
      tvdeRegistrationNumber: unique('TVDE'),
      tvdeRegistrationDate: ISSUED,
      tvdeRegistrationExpiryDate: options.tvdeRegistrationExpiryDate ?? FUTURE,
      tvdeRegistrationEvidenceUrl: DOC_URL,
      approvalStatus: options.approvalStatus ?? 'APPROVED',
      submittedAt: new Date(),
      approvedAt: options.approvalStatus === 'PENDING_REVIEW' ? null : new Date(),
      createdById: operator.user.id,
    },
    select: { id: true, licensePlate: true },
  });
  createdVehicleIds.push(vehicle.id);

  const documents: Array<[VehicleDocumentCategory, Date]> = [
    ['VEHICLE_REGISTRATION_CERTIFICATE', FUTURE],
    ['INSURANCE_CERTIFICATE', options.insuranceExpiryDate ?? FUTURE],
    ['PERIODIC_INSPECTION_CERTIFICATE', options.inspectionExpiryDate ?? FUTURE],
    ['TVDE_REGISTRATION_EVIDENCE', options.tvdeRegistrationExpiryDate ?? FUTURE],
  ];

  for (const [category, expiresAt] of documents) {
    await prisma.vehicleDocument.create({
      data: {
        vehicleId: vehicle.id,
        category,
        fileUrl: DOC_URL,
        version: 1,
        isCurrent: true,
        status: expiresAt.getTime() <= Date.now() ? 'EXPIRED' : 'VERIFIED',
        issuedAt: ISSUED,
        expiresAt,
        uploadedById: operator.user.id,
        submittedAt: new Date(),
        reviewedAt: new Date(),
        reviewedById: operator.user.id,
      },
    });
  }

  return vehicle;
};

const runNewman = (): Promise<number> =>
  new Promise((resolve) => {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
    const args = [
      '--yes',
      'newman',
      'run',
      COLLECTION,
      '-e',
      TEMP_ENVIRONMENT,
      '--folder',
      'Part 8 - Operator Assignment Management',
      '--folder',
      'Part 8 - Fleet Manager Assignment Access',
      '--folder',
      'Part 8 - Admin Assignment Oversight',
      '--reporters',
      'cli,json',
      '--reporter-json-export',
      REPORT_JSON,
      '--color',
      'off',
      '--timeout-request',
      '30000',
    ];
    const child = spawn('npx', args.map((arg) => `"${arg}"`), {
      cwd: ROOT,
      shell: true,
      stdio: 'inherit',
    });
    child.on('close', (code) => resolve(code ?? 1));
  });

const cleanup = async (): Promise<void> => {
  const assignments = await prisma.driverVehicleAssignment.findMany({
    where: {
      OR: [
        { tvdeOperatorId: { in: createdOperatorIds } },
        { driverProfileId: { in: createdProfileIds } },
        { vehicleId: { in: createdVehicleIds } },
      ],
    },
    select: { id: true },
  });
  const assignmentIds = assignments.map((assignment) => assignment.id);

  if (assignmentIds.length > 0) {
    await prisma.driverVehicleAssignmentHistory.deleteMany({
      where: { assignmentId: { in: assignmentIds } },
    });
    await prisma.driverVehicleAssignment.deleteMany({ where: { id: { in: assignmentIds } } });
  }
  await prisma.driverOperatorAssociation.deleteMany({
    where: {
      OR: [
        { tvdeOperatorId: { in: createdOperatorIds } },
        { driverProfileId: { in: createdProfileIds } },
      ],
    },
  });
  await prisma.vehicleHistory.deleteMany({ where: { vehicleId: { in: createdVehicleIds } } });
  await prisma.vehicleDocument.deleteMany({ where: { vehicleId: { in: createdVehicleIds } } });
  await prisma.vehicle.deleteMany({ where: { id: { in: createdVehicleIds } } });
  await prisma.driverDocumentRecord.deleteMany({
    where: { driverProfileId: { in: createdProfileIds } },
  });
  await prisma.driverDocument.deleteMany({ where: { driverProfileId: { in: createdProfileIds } } });
  await prisma.driverProfile.deleteMany({ where: { id: { in: createdProfileIds } } });
  await prisma.operatorMember.deleteMany({
    where: { OR: [{ userId: { in: createdUserIds } }, { tvdeOperatorId: { in: createdOperatorIds } }] },
  });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: createdOperatorIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: createdUserIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });

  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
};

async function main(): Promise<number> {
  const owner = await prisma.user.findUnique({
    where: { email: envValue('ownerEmail') },
    select: { id: true },
  });
  const fleetManager = await prisma.user.findUnique({
    where: { email: envValue('fmEmail') },
    select: { id: true },
  });
  const limitedFleetManager = await prisma.user.findUnique({
    where: { email: envValue('fmLimitedEmail') },
    select: { id: true },
  });
  const admin = await prisma.user.findUnique({
    where: { email: envValue('adminEmail') },
    select: { id: true },
  });
  if (!owner || !fleetManager || !limitedFleetManager || !admin) {
    throw new Error('Seed accounts are missing. Run `npm run seed:dev` first.');
  }

  const operator = await prisma.tvdeOperator.findUnique({
    where: { userId: owner.id },
    select: { id: true, status: true },
  });
  if (!operator || operator.status !== 'APPROVED') {
    throw new Error('The seeded Operator must be APPROVED.');
  }

  const membership = await prisma.operatorMember.findFirst({
    where: { userId: fleetManager.id, status: 'ACTIVE', tvdeOperatorId: operator.id },
    select: { permissions: true },
  });
  const requiredPermissions = [
    'ASSIGNMENT_VIEW',
    'ASSIGNMENT_CREATE',
    'ASSIGNMENT_UPDATE',
    'ASSIGNMENT_SUSPEND',
    'ASSIGNMENT_REACTIVATE',
    'ASSIGNMENT_TERMINATE',
  ] as const;
  if (!membership || !requiredPermissions.every((permission) => membership.permissions.includes(permission))) {
    throw new Error('The seeded Fleet Manager needs all Part 8 permissions. Run `npm run seed:dev`.');
  }

  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const serverUrl = `http://127.0.0.1:${port}`;
  const baseUrl = `${serverUrl}/api/v1`;

  try {
    const ownerToken = await login(baseUrl, '/auth/operator/login', envValue('ownerEmail'), envValue('ownerPassword'));
    const fmToken = await login(baseUrl, '/auth/fleet-manager/login', envValue('fmEmail'), envValue('fmPassword'));
    const fmLimitedToken = await login(baseUrl, '/auth/fleet-manager/login', envValue('fmLimitedEmail'), envValue('fmLimitedPassword'));
    const adminToken = await login(baseUrl, '/auth/admin/login', envValue('adminEmail'), envValue('adminPassword'));

    const primaryDriver = await makeDriver('primary-driver', { operatorId: operator.id });
    const secondaryDriver = await makeDriver('secondary-driver', { operatorId: operator.id });
    const primaryVehicle = await makeVehicle({ user: owner, operator });

    const unapprovedVehicle = await makeVehicle({ user: owner, operator }, { approvalStatus: 'PENDING_REVIEW' });
    const expiredInsuranceVehicle = await makeVehicle(
      { user: owner, operator },
      { insuranceExpiryDate: PAST },
    );
    const expiredInspectionVehicle = await makeVehicle(
      { user: owner, operator },
      { inspectionExpiryDate: PAST },
    );
    const expiredTvdeVehicle = await makeVehicle(
      { user: owner, operator },
      { tvdeRegistrationExpiryDate: PAST },
    );

    const expiredLicenceDriver = await makeDriver('expired-licence', {
      operatorId: operator.id,
      licenceExpiresAt: PAST,
    });
    const missingImtDriver = await makeDriver('missing-imt', {
      operatorId: operator.id,
      imt: null,
    });
    const missingDocumentsDriver = await makeDriver('missing-documents', {
      operatorId: operator.id,
      documents: false,
    });
    const unassociatedDriver = await makeDriver('unassociated', {});

    const foreignOperator = await makeOperator('foreign-operator');
    const foreignVehicle = await makeVehicle(foreignOperator);

    setEnv('baseUrl', baseUrl);
    setEnv('serverUrl', serverUrl);
    setEnv('ownerToken', ownerToken);
    setEnv('operatorToken', ownerToken);
    setEnv('fmToken', fmToken);
    setEnv('fleetManagerToken', fmToken);
    setEnv('fmLimitedToken', fmLimitedToken);
    setEnv('adminToken', adminToken);
    setEnv('part8PrimaryDriverProfileId', primaryDriver.profile.id);
    setEnv('part8PrimaryDriverEmail', primaryDriver.user.email ?? '');
    setEnv('part8PrimaryVehicleId', primaryVehicle.id);
    setEnv('part8PrimaryVehiclePlate', primaryVehicle.licensePlate);
    setEnv('part8SeededVehiclePlate', primaryVehicle.licensePlate);
    setEnv('part8SecondaryDriverProfileId', secondaryDriver.profile.id);
    setEnv('part8SecondaryDriverEmail', secondaryDriver.user.email ?? '');
    setEnv('part8SecondaryAssociationId', secondaryDriver.associationId ?? '');
    setEnv('part8SecondaryAssociationActive', secondaryDriver.associationId ? 'true' : 'false');
    setEnv('part8UnapprovedVehicleId', unapprovedVehicle.id);
    setEnv('part8ExpiredInsuranceVehicleId', expiredInsuranceVehicle.id);
    setEnv('part8ExpiredInspectionVehicleId', expiredInspectionVehicle.id);
    setEnv('part8ExpiredTvdeVehicleId', expiredTvdeVehicle.id);
    setEnv('part8ExpiredLicenceDriverProfileId', expiredLicenceDriver.profile.id);
    setEnv('part8MissingImtDriverProfileId', missingImtDriver.profile.id);
    setEnv('part8MissingDocumentsDriverProfileId', missingDocumentsDriver.profile.id);
    setEnv('part8UnassociatedDriverProfileId', unassociatedDriver.profile.id);
    setEnv('part8ForeignVehicleId', foreignVehicle.id);
    setEnv('part8ForeignVehiclePlate', foreignVehicle.licensePlate);
    setEnv('part8SeedAssignmentId', '');
    setEnv('assignmentId', '');
    setEnv('assignmentPreviousId', '');
    setEnv('part8FmAssignmentId', '');
    setEnv('part8AdminAssignmentId', '');
    setEnv('operatorId', operator.id);

    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.writeFileSync(
      TEMP_ENVIRONMENT,
      JSON.stringify(
        { name: 'DeliGo Part 8 Local (generated)', values, _postman_variable_scope: 'environment' },
        null,
        2,
      ) + '\n',
      'utf8',
    );

    console.log(`\nPart 8 Postman workflow (run ${RUN})`);
    console.log(`API: ${baseUrl}`);
    console.log(`Collection: ${COLLECTION}\n`);
    return await runNewman();
  } finally {
    await cleanup();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  }
}

void main()
  .then((code) => {
    if (code !== 0) process.exitCode = code;
    else console.log('\nPart 8 Postman collection passed.\n');
    process.exit(code);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
