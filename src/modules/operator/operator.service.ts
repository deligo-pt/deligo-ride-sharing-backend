import prisma from '../../config/db';
import { Prisma } from '@prisma/client';
import type { OperatorDocumentType } from '@prisma/client';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { AuthService } from '../auth/auth.service';
import { writeOperatorAudit } from './operator.audit';
import {
  BankDetailsInput,
  BusinessDetailsInput,
  DocumentsInput,
  LicenceDatesInput,
  LocationDetailsInput,
  OperatorUploadInput,
  SubmitOnboardingInput,
} from './operator.validation';
import {
  assertPrivateFiles,
  signStoredFile,
  storePrivateFile,
} from '../../utils/private-file.util';
import {
  EDITABLE_OPERATOR_STATUSES,
  ONBOARDING_DOCUMENT_EXPIRY_FIELDS,
  ONBOARDING_DOCUMENT_FIELDS,
  ONBOARDING_DOCUMENT_FIELD_NAMES,
  REQUIRED_ONBOARDING_DOCUMENT_TYPES,
} from './operator.constant';

/** Current (latest, non-superseded) documents are what onboarding and review look at. */
export const currentDocumentsInclude = {
  where: { isCurrent: true },
  orderBy: { type: 'asc' },
} as const satisfies Prisma.TvdeOperator$documentsArgs;

const operatorNotFound = (): NotFoundError => new NotFoundError('Operator profile');

const assertOnboardingEditable = (status: string): void => {
  if (!(EDITABLE_OPERATOR_STATUSES as readonly string[]).includes(status)) {
    throw new ForbiddenError('Onboarding profile cannot be modified in its current status');
  }
};

const getEditableOperator = async (userId: string) => {
  const operator = await prisma.tvdeOperator.findUnique({ where: { userId } });

  if (!operator) {
    throw operatorNotFound();
  }

  assertOnboardingEditable(operator.status);

  return operator;
};

const sameInstant = (a: Date | null, b: Date | null): boolean =>
  a === null || b === null ? a === b : a.getTime() === b.getTime();

/**
 * A Vehicle may only be created under (attached to) an APPROVED Operator. Every code path that
 * sets `Vehicle.tvdeOperatorId` on a new vehicle has to call this first.
 */
const assertApprovedForVehicles = async (operatorId: string): Promise<void> => {
  const operator = await prisma.tvdeOperator.findUnique({
    where: { id: operatorId },
    select: { status: true },
  });

  if (!operator) {
    throw operatorNotFound();
  }

  if (operator.status !== 'APPROVED') {
    throw new ForbiddenError('Vehicles can only be added to an approved Operator.');
  }
};

const getOnboardingStatus = async (userId: string) => {
  const operator = await prisma.tvdeOperator.findUnique({
    where: { userId },
    include: { documents: currentDocumentsInclude },
  });

  if (!operator) {
    throw operatorNotFound();
  }

  const documentTypes = new Set<OperatorDocumentType>(operator.documents.map((d) => d.type));

  const completedSteps = {
    business: Boolean(
      operator.tradingName && operator.imtLicenceNumber && operator.nif,
    ),
    location: Boolean(
      operator.latitude !== null &&
      operator.longitude !== null &&
      operator.street &&
      operator.postalCode &&
      operator.country,
    ),
    bank: Boolean(operator.accountHolderName && operator.iban),
    documents: Boolean(
      operator.photoUrl && REQUIRED_ONBOARDING_DOCUMENT_TYPES.every((t) => documentTypes.has(t)),
    ),
    submitted: Boolean(
      operator.submittedAt &&
      (operator.status === 'SUBMITTED' ||
        operator.status === 'UNDER_REVIEW' ||
        operator.status === 'APPROVED'),
    ),
  };

  const licenceRenewal = await prisma.operatorLicenceRenewal.findFirst({
    where: { tvdeOperatorId: operator.id },
    orderBy: { submittedAt: 'desc' },
    select: {
      id: true,
      status: true,
      licenceIssuedAt: true,
      licenceExpiresAt: true,
      submittedAt: true,
      reviewedAt: true,
      rejectionReason: true,
    },
  });

  return {
    operator,
    completedSteps,
    licenceRenewal,
  };
};

const updateBusinessDetails = async (userId: string, input: BusinessDetailsInput) => {
  const operator = await getEditableOperator(userId);

  try {
    return await prisma.tvdeOperator.update({
      where: { id: operator.id },
      data: {
        tradingName: input.tradingName,
        legalCompanyName: input.legalCompanyName || null,
        imtLicenceNumber: input.imtLicenceNumber,
        nif: input.nif,
        contactEmail: input.contactEmail || null,
        contactPhone: input.contactPhone || null,
        // IMT licence dates are deliberately NOT writable here: an Admin records/renews them
        // (PATCH /kyc/operators/:id/licence-expiry) or approves an approved Operator's request made
        // through PATCH /operator/licence. Onboarding ignores them even when a client sends them.
      },
    });
  } catch (err: unknown) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const target = (err.meta?.target as string[])?.join(', ') || 'imtLicenceNumber or nif';
      throw new ConflictError(`An operator with this ${target} already exists`);
    }
    throw err;
  }
};

/**
 * Asks for new IMT licence dates to be recorded. Only an APPROVED Operator may ask, and nothing
 * changes until an Admin approves the request: eligibility keeps reading the dates on the Operator
 * row. A newer request replaces one that is still pending.
 */
const requireOperatorId = async (userId: string): Promise<string> => {
  const operator = await prisma.tvdeOperator.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (!operator) throw operatorNotFound();
  return operator.id;
};

const uploadDocumentFile = async (
  userId: string,
  file: { buffer: Buffer; mimetype: string },
  { documentType }: OperatorUploadInput,
) => {
  const operatorId = await requireOperatorId(userId);
  const stored = await storePrivateFile({
    scope: 'operator-documents',
    ownerId: operatorId,
    category: documentType,
    userId,
    file,
  });
  return { ...stored, documentType };
};

const createDocumentDownloadUrl = async (userId: string, documentId: string) => {
  const document = await prisma.tvdeOperatorDocument.findFirst({
    where: { id: documentId, operator: { userId } },
    select: { operatorId: true, fileUrl: true },
  });
  if (!document) throw new NotFoundError('Document file');
  return signStoredFile('operator-documents', document.operatorId, document.fileUrl);
};

const updateLicenceDates = async (userId: string, input: LicenceDatesInput) => {
  if (input.documentKey !== undefined) {
    await assertPrivateFiles('operator-documents', await requireOperatorId(userId), {
      documentKey: input.documentKey,
    });
  }

  return await prisma.$transaction(async (tx) => {
    // The same lock suspension takes, so the status read below cannot change before the commit.
    await AuthService.lockUserSessions(tx, userId);
    const operator = await tx.tvdeOperator.findUnique({
      where: { userId },
      select: {
        id: true,
        status: true,
        imtLicenceNumber: true,
        licenceIssuedAt: true,
        licenceExpiresAt: true,
      },
    });

    if (!operator) {
      throw operatorNotFound();
    }
    if (operator.status !== 'APPROVED') {
      throw new ForbiddenError('Only an approved Operator can request a licence renewal.');
    }
    if (!operator.imtLicenceNumber) {
      throw new BadRequestError('Add the IMT licence number before recording its validity dates.');
    }

    const issuedAt = input.licenceIssuedAt
      ? new Date(input.licenceIssuedAt)
      : operator.licenceIssuedAt;
    const expiresAt = new Date(input.licenceExpiresAt);

    if (issuedAt && expiresAt.getTime() <= issuedAt.getTime()) {
      throw new BadRequestError('The IMT licence expiry date must be after its issue date.');
    }

    await tx.operatorLicenceRenewal.updateMany({
      where: { tvdeOperatorId: operator.id, status: 'PENDING' },
      data: { status: 'SUPERSEDED' },
    });
    const request = await tx.operatorLicenceRenewal.create({
      data: {
        tvdeOperatorId: operator.id,
        licenceIssuedAt: issuedAt,
        licenceExpiresAt: expiresAt,
        documentUrl: input.documentKey ?? null,
        submittedById: userId,
      },
    });
    await writeOperatorAudit(tx, {
      tvdeOperatorId: operator.id,
      action: 'LICENCE_RENEWAL_SUBMITTED',
      actorId: userId,
      actorRole: 'TVDE_OPERATOR',
      metadata: {
        renewalId: request.id,
        requestedIssuedAt: issuedAt?.toISOString() ?? null,
        requestedExpiresAt: expiresAt.toISOString(),
        currentExpiresAt: operator.licenceExpiresAt?.toISOString() ?? null,
        hasDocument: Boolean(input.documentKey),
      },
    });

    return request;
  });
};

const updateLocationDetails = async (userId: string, input: LocationDetailsInput) => {
  const operator = await getEditableOperator(userId);

  return await prisma.tvdeOperator.update({
    where: { id: operator.id },
    data: {
      latitude: input.latitude,
      longitude: input.longitude,
      street: input.street,
      city: input.city || null,
      district: input.district || null,
      state: input.state || null,
      postalCode: input.postalCode,
      country: input.country,
    },
  });
};

const updateBankDetails = async (userId: string, input: BankDetailsInput) => {
  const operator = await getEditableOperator(userId);

  return await prisma.tvdeOperator.update({
    where: { id: operator.id },
    data: {
      accountHolderName: input.accountHolderName,
      iban: input.iban,
    },
  });
};

/**
 * Stores each provided document as a new version of its type. The previous current version is
 * kept as history (SUPERSEDED), so nothing the Operator uploaded is lost.
 *
 * A document that supports an expiry (see ONBOARDING_DOCUMENT_EXPIRY_FIELDS) gets a new version when
 * its file changes or when a different expiry is supplied. An expiry on its own (no URL) applies to
 * the file already on record. A new file never inherits the old file's expiry: if none is supplied
 * it is stored as null. An unchanged file with an omitted or equal expiry creates nothing.
 */
const updateDocuments = async (userId: string, input: DocumentsInput) => {
  const operator = await getEditableOperator(userId);
  await assertPrivateFiles(
    'operator-documents',
    operator.id,
    Object.fromEntries(ONBOARDING_DOCUMENT_FIELD_NAMES.map((field) => [field, input[field]])),
  );

  return await prisma.$transaction(async (tx) => {
    // The status above was read without a lock. Take the lock suspension and the KYC decisions take
    // (the user row, then the Operator row, the same order as they use), and check again under it,
    // so a status change that commits first cannot be written over.
    await AuthService.lockUserSessions(tx, userId);
    const locked = await tx.tvdeOperator.findUniqueOrThrow({
      where: { id: operator.id },
      select: { status: true },
    });
    assertOnboardingEditable(locked.status);

    if (input.photoUrl !== undefined) {
      await tx.tvdeOperator.update({
        where: { id: operator.id },
        data: { photoUrl: input.photoUrl },
      });
    }

    for (const field of ONBOARDING_DOCUMENT_FIELD_NAMES) {
      const type = ONBOARDING_DOCUMENT_FIELDS[field];
      const expiryField =
        field in ONBOARDING_DOCUMENT_EXPIRY_FIELDS
          ? ONBOARDING_DOCUMENT_EXPIRY_FIELDS[field as keyof typeof ONBOARDING_DOCUMENT_EXPIRY_FIELDS]
          : undefined;
      const suppliedKey = input[field];
      const suppliedExpiry = expiryField ? input[expiryField] : undefined;
      if (suppliedKey === undefined && suppliedExpiry === undefined) continue;

      const latest = await tx.tvdeOperatorDocument.findFirst({
        where: { operatorId: operator.id, type },
        orderBy: { version: 'desc' },
        select: { version: true, isCurrent: true, fileUrl: true, expiresAt: true },
      });
      const current = latest?.isCurrent ? latest : null;

      if (suppliedKey === undefined && !current) {
        throw new BadRequestError(
          `Cannot set ${expiryField}: no ${field} document is on file yet. Upload the document first.`,
          { field },
        );
      }

      // The column holds a storage key (a URL only in rows written before private storage).
      const fileUrl = suppliedKey ?? (current as NonNullable<typeof current>).fileUrl;
      const fileChanged = !current || current.fileUrl !== fileUrl;
      const requestedExpiry = suppliedExpiry === undefined ? undefined : new Date(suppliedExpiry);
      const expiresAt = requestedExpiry ?? (fileChanged ? null : (current?.expiresAt ?? null));

      if (current && !fileChanged && sameInstant(expiresAt, current.expiresAt)) continue;

      await tx.tvdeOperatorDocument.updateMany({
        where: { operatorId: operator.id, type, isCurrent: true },
        data: { isCurrent: false, status: 'SUPERSEDED' },
      });

      await tx.tvdeOperatorDocument.create({
        data: {
          operatorId: operator.id,
          type,
          fileUrl,
          version: (latest?.version ?? 0) + 1,
          uploadedById: userId,
          // Only documents that support an expiry ever get one written; the IMT row is left alone.
          ...(expiryField ? { expiresAt } : {}),
        },
      });
    }

    return tx.tvdeOperator.findUniqueOrThrow({
      where: { id: operator.id },
      include: { documents: currentDocumentsInclude },
    });
  });
};

const submitOnboarding = async (userId: string, input: SubmitOnboardingInput) => {
  const operator = await getEditableOperator(userId);

  const documents = await prisma.tvdeOperatorDocument.findMany({
    where: { operatorId: operator.id, isCurrent: true },
    select: { type: true },
  });
  const documentTypes = new Set<OperatorDocumentType>(documents.map((d) => d.type));
  const now = new Date();

  const missingFields: string[] = [];
  if (!operator.tradingName) missingFields.push('tradingName');
  if (!operator.imtLicenceNumber) missingFields.push('imtLicenceNumber');
  if (!operator.nif) missingFields.push('nif');
  if (operator.latitude === null || operator.latitude === undefined) missingFields.push('latitude');
  if (operator.longitude === null || operator.longitude === undefined)
    missingFields.push('longitude');
  if (!operator.street) missingFields.push('street');
  if (!operator.postalCode) missingFields.push('postalCode');
  if (!operator.country) missingFields.push('country');
  if (!operator.accountHolderName) missingFields.push('accountHolderName');
  if (!operator.iban) missingFields.push('iban');
  if (!operator.photoUrl) missingFields.push('photoUrl');
  for (const field of ONBOARDING_DOCUMENT_FIELD_NAMES) {
    if (!documentTypes.has(ONBOARDING_DOCUMENT_FIELDS[field])) missingFields.push(field);
  }

  if (missingFields.length > 0) {
    throw new BadRequestError(
      `Cannot submit onboarding. Missing required fields: ${missingFields.join(', ')}`,
    );
  }

  if (operator.licenceExpiresAt && operator.licenceExpiresAt.getTime() <= now.getTime()) {
    throw new BadRequestError(
      'The IMT licence expiry date must be in the future before submitting onboarding.',
    );
  }
  if (
    operator.licenceIssuedAt &&
    operator.licenceExpiresAt &&
    operator.licenceExpiresAt.getTime() <= operator.licenceIssuedAt.getTime()
  ) {
    throw new BadRequestError('The IMT licence expiry date must be after its issue date.');
  }

  await assertPrivateFiles('operator-documents', operator.id, {
    signatureKey: input.signatureKey,
  });
  const isRepresentative = input.signerType === 'AUTHORIZED_REPRESENTATIVE';

  return await prisma.$transaction(async (tx) => {
    // Documents that were rejected earlier go back into review together with the resubmission.
    await tx.tvdeOperatorDocument.updateMany({
      where: {
        operatorId: operator.id,
        isCurrent: true,
        status: { in: ['REJECTED', 'RESUBMISSION_REQUIRED'] },
      },
      data: {
        status: 'SUBMITTED',
        reviewedAt: null,
        reviewedById: null,
        rejectionReason: null,
      },
    });

    return tx.tvdeOperator.update({
      where: { id: operator.id },
      data: {
        signerType: input.signerType,
        representativeName: isRepresentative ? input.representativeName || null : null,
        representativeIdNumber: isRepresentative ? input.representativeIdNumber || null : null,
        signatureUrl: input.signatureKey,
        termsAcceptedAt: now,
        privacyAcceptedAt: now,
        submittedAt: now,
        status: 'SUBMITTED',
        rejectionReason: null,
      },
    });
  });
};

export const OperatorService = {
  getEditableOperator,
  assertApprovedForVehicles,
  getOnboardingStatus,
  updateBusinessDetails,
  updateLicenceDates,
  updateLocationDetails,
  updateBankDetails,
  updateDocuments,
  submitOnboarding,
  uploadDocumentFile,
  createDocumentDownloadUrl,
};
