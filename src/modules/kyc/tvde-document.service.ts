import { DocumentVerificationStatus, OperatorStatus, Prisma } from '@prisma/client';
import type { TvdeOperator } from '@prisma/client';
import prisma from '../../config/db';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import {
  DocumentUrls,
  SubmitTvdeDocumentsInput,
  TVDE_DOCUMENT_URL_KEYS,
  TvdeDocumentUrlKey,
  UpsertBusinessDetailsInput,
} from './tvde-document.validation';

type Db = Pick<typeof prisma, 'tvdeOperator' | 'tvdeOperatorDocument'>;
type EditScope = 'business details' | 'documents';
type OperatorEditState = { id: string; status: OperatorStatus };

const UNIQUE_FIELD_MESSAGES: Record<string, string> = {
  companyRegistrationNum: 'This company registration number is already registered',
  nif: 'This NIF is already registered',
  imtLicenceNumber: 'This IMT licence number is already registered',
  userId: 'Business details already exist for this user',
};

const getErrorTarget = (error: Prisma.PrismaClientKnownRequestError): string => {
  const target = error.meta?.target;
  if (typeof target === 'string') return target;
  if (Array.isArray(target)) return target.join(',');
  return '';
};

const uniqueConflictMessage = (error: Prisma.PrismaClientKnownRequestError): string => {
  const target = getErrorTarget(error);
  const field = Object.keys(UNIQUE_FIELD_MESSAGES).find((key) => target.includes(key));
  return field ? UNIQUE_FIELD_MESSAGES[field] : 'A unique value already exists';
};

const assertOperatorEditable = async (
  db: Db,
  operator: OperatorEditState,
  scope: EditScope,
): Promise<void> => {
  if (operator.status === OperatorStatus.DRAFT) return;

  if (operator.status === OperatorStatus.REJECTED) {
    const current = await db.tvdeOperatorDocument.findFirst({
      where: { operatorId: operator.id, isCurrent: true },
      select: { status: true },
    });

    if (current?.status === DocumentVerificationStatus.RESUBMISSION_REQUIRED) return;

    throw new ConflictError(
      `${scope} can be changed after rejection only when a document requires resubmission (current document status: ${current?.status ?? 'NONE'})`,
    );
  }

  throw new ConflictError(`${scope} cannot be changed while the operator is ${operator.status}`);
};

const pickProvided = (input: UpsertBusinessDetailsInput): UpsertBusinessDetailsInput => {
  const changes: UpsertBusinessDetailsInput = {};

  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) {
      Object.assign(changes, { [key]: value });
    }
  }

  return changes;
};

const assertLicenceDates = (
  issuedAt: Date | null | undefined,
  expiresAt: Date | null | undefined,
): void => {
  if (issuedAt && expiresAt && expiresAt <= issuedAt) {
    throw new BadRequestError(
      'licenceExpiresAt must be after licenceIssuedAt',
      undefined,
      'INVALID_LICENCE_DATES',
    );
  }
};

const upsertBusinessDetails = async (
  userId: string,
  input: UpsertBusinessDetailsInput,
): Promise<{ operator: TvdeOperator; created: boolean }> => {
  const changes = pickProvided(input);

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.tvdeOperator.findUnique({
        where: { userId },
        select: { id: true, status: true, licenceIssuedAt: true, licenceExpiresAt: true },
      });

      if (!existing) {
        assertLicenceDates(changes.licenceIssuedAt, changes.licenceExpiresAt);

        const operator = await tx.tvdeOperator.create({
          data: { ...changes, userId, status: OperatorStatus.DRAFT },
        });

        return { operator, created: true };
      }

      await assertOperatorEditable(tx, existing, 'business details');

      const issuedAt =
        changes.licenceIssuedAt !== undefined ? changes.licenceIssuedAt : existing.licenceIssuedAt;
      const expiresAt =
        changes.licenceExpiresAt !== undefined
          ? changes.licenceExpiresAt
          : existing.licenceExpiresAt;
      assertLicenceDates(issuedAt, expiresAt);

      const { count } = await tx.tvdeOperator.updateMany({
        where: { id: existing.id, status: existing.status },
        data: changes,
      });

      if (count === 0) {
        throw new ConflictError('Operator status changed during update. Please retry.');
      }

      const operator = await tx.tvdeOperator.findUniqueOrThrow({
        where: { id: existing.id },
      });

      return { operator, created: false };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictError(uniqueConflictMessage(error));
    }
    throw error;
  }
};

const pickUrls = (source: Partial<Record<TvdeDocumentUrlKey, string | null>>): DocumentUrls => {
  const out: DocumentUrls = {};
  for (const key of TVDE_DOCUMENT_URL_KEYS) {
    const value = source[key];
    if (value) out[key] = value;
  }
  return out;
};

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const findOperatorOrThrow = async (db: Db, userId: string) => {
  const operator = await db.tvdeOperator.findUnique({
    where: { userId },
    select: { id: true, status: true },
  });

  if (!operator) {
    throw new NotFoundError('Business details must be submitted before managing documents');
  }

  return operator;
};

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const submitDocuments = async (userId: string, input: SubmitTvdeDocumentsInput) => {
  const { issuedAt, expiresAt, ...incoming } = input;
  const incomingUrls = pickUrls(incoming);

  try {
    return await prisma.$transaction(async (tx) => {
      const operator = await findOperatorOrThrow(tx, userId);
      await assertOperatorEditable(tx, operator, 'documents');

      const current = await tx.tvdeOperatorDocument.findFirst({
        where: { operatorId: operator.id, isCurrent: true },
      });

      const latest = await tx.tvdeOperatorDocument.aggregate({
        where: { operatorId: operator.id },
        _max: { version: true },
      });

      await tx.tvdeOperatorDocument.updateMany({
        where: { operatorId: operator.id, isCurrent: true },
        data: { isCurrent: false, status: DocumentVerificationStatus.SUPERSEDED },
      });

      const document = await tx.tvdeOperatorDocument.create({
        data: {
          operatorId: operator.id,
          version: (latest._max.version ?? 0) + 1,
          isCurrent: true,
          status: DocumentVerificationStatus.SUBMITTED,
          uploadedById: userId,
          submittedAt: new Date(),
          issuedAt: issuedAt ?? current?.issuedAt ?? null,
          expiresAt: expiresAt ?? current?.expiresAt ?? null,
          ...pickUrls(current ?? {}),
          ...incomingUrls,
        },
      });

      let operatorStatus: OperatorStatus = operator.status;

      if (operator.status === OperatorStatus.REJECTED) {
        const { count } = await tx.tvdeOperator.updateMany({
          where: { id: operator.id, status: OperatorStatus.REJECTED },
          data: { status: OperatorStatus.DRAFT },
        });

        if (count === 0) {
          throw new ConflictError('Operator status changed during submission. Please retry.');
        }

        operatorStatus = OperatorStatus.DRAFT;
      }

      return { document, operatorStatus };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictError('Another document submission is in progress. Please retry.');
    }
    throw error;
  }
};

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const getCurrentDocuments = async (userId: string) => {
  const operator = await findOperatorOrThrow(prisma, userId);

  const document = await prisma.tvdeOperatorDocument.findFirst({
    where: { operatorId: operator.id, isCurrent: true },
  });

  return { operatorStatus: operator.status, document };
};

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const getDocumentHistory = async (userId: string) => {
  const operator = await findOperatorOrThrow(prisma, userId);

  return prisma.tvdeOperatorDocument.findMany({
    where: { operatorId: operator.id },
    orderBy: { version: 'desc' },
    take: 50,
  });
};

export const TvdeOperatorService = {
  upsertBusinessDetails,
  submitDocuments,
  getCurrentDocuments,
  getDocumentHistory,
};
