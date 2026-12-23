/**
 * Drives the private document endpoints over HTTP for the activation and cleanup tests. Import it
 * after './driver-document-upload-test-env': it loads `src/`.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type {
  DriverDocumentFileRole,
  DriverDocumentType,
  Prisma,
  User as UserRow,
} from '@prisma/client';
import prisma from '../../src/config/db';
import { config } from '../../src/config';
import { mkDriver, mkSession, type DriverFixture, type DriverFixtureOptions } from './kyc-fixtures';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

export const ALL_TYPES: DriverDocumentType[] = [
  'DRIVING_LICENCE',
  'IDENTITY_DOCUMENT',
  'DRIVER_SELFIE',
  'PROOF_OF_ADDRESS',
  'TAX_ID',
];

export const api = { base: '' };

export const tokenFor = async (user: User): Promise<string> =>
  jwt.sign(
    {
      sub: user.id,
      role: user.role,
      sessionId: await mkSession(user.id),
      jti: crypto.randomUUID(),
      iatMs: Date.now(),
    },
    config.jwt.accessSecret,
    { algorithm: 'HS256', expiresIn: 600 },
  );

export const call = async (method: string, path: string, token: string, body?: unknown) => {
  const isForm = body instanceof FormData;
  const res = await fetch(`${api.base}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body && !isForm ? { 'content-type': 'application/json' } : {}),
    },
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as any;
  return { status: res.status, body: json, text: JSON.stringify(json) };
};

export const ok = async (method: string, path: string, token: string, body?: unknown) => {
  const res = await call(method, path, token, body);
  assert.ok(res.status < 300, `${method} ${path} -> ${res.status} ${res.text}`);
  return res.body.data;
};

export interface Driver extends DriverFixture {
  token: string;
}

export const newDriver = async (): Promise<Driver> => {
  const fixture = await mkDriver({ documentStatus: null });
  return { ...fixture, token: await tokenFor(fixture.user) };
};

export const upload = async (
  d: Driver,
  type: DriverDocumentType,
  role: DriverDocumentFileRole,
): Promise<string> => {
  const form = new FormData();
  form.append('documentType', type);
  form.append('role', role);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  form.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'a.jpg');
  return (await ok('POST', '/driver-documents/uploads', d.token, form)).storageKey;
};

export const privateBody = async (
  d: Driver,
  type: DriverDocumentType,
  extra: Record<string, string> = {},
) => {
  const sides: DriverDocumentFileRole[] =
    type === 'DRIVING_LICENCE' || type === 'IDENTITY_DOCUMENT' ? ['FRONT', 'BACK'] : ['SINGLE'];
  return {
    documentType: type,
    ...(type === 'DRIVING_LICENCE' ? { expiresAt: '2031-12-31T00:00:00Z' } : {}),
    ...extra,
    files: await Promise.all(
      sides.map(async (role) => ({ role, storageKey: await upload(d, type, role) })),
    ),
  };
};

export const submit = async (
  d: Driver,
  type: DriverDocumentType,
  extra: Record<string, string> = {},
) => ok('POST', '/driver-documents', d.token, await privateBody(d, type, extra));

export const legacyUrlOf = (profileId: string, name: string): string =>
  `https://files.example.test/${profileId}/${name}`;

/** A driver as they were before document versions existed: a full legacy row and no records. */
export const legacyDriver = async (
  options: DriverFixtureOptions,
  row: Prisma.DriverDocumentUncheckedUpdateInput = {},
): Promise<Driver> => {
  const fixture = await mkDriver(options);
  const id = fixture.profileId;
  const expiresAt = new Date('2031-12-31T00:00:00Z');
  await prisma.driverDocument.update({
    where: { driverProfileId: id },
    data: {
      drivingLicenseUrl: legacyUrlOf(id, 'licence'),
      drivingLicenseExpiresAt: expiresAt,
      nationalIdUrl: legacyUrlOf(id, 'id'),
      nationalIdExpiresAt: expiresAt,
      driverSelfieUrl: legacyUrlOf(id, 'selfie'),
      proofOfAddressUrl: legacyUrlOf(id, 'address'),
      taxIdUrl: legacyUrlOf(id, 'tax'),
      ...row,
    },
  });
  return { ...fixture, token: await tokenFor(fixture.user) };
};
