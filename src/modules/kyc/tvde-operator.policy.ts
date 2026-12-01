import { DocumentVerificationStatus, OperatorStatus } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { ConflictError } from '../../utils/errors';

export type EditScope = 'business details' | 'documents';

type OperatorEditState = { id: string; status: OperatorStatus };

export const assertOperatorEditable = async (
  tx: Prisma.TransactionClient,
  operator: OperatorEditState,
  scope: EditScope,
): Promise<void> => {
  if (operator.status === OperatorStatus.DRAFT) return;

  if (operator.status === OperatorStatus.REJECTED) {
    const current = await tx.tvdeOperatorDocument.findFirst({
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
