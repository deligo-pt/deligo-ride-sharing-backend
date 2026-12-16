/**
 * The URL-based KYC submission, without its retired HTTP route (`POST /kyc/documents` answers 410).
 * Rows written that way still exist and can still be reviewed, so suites keep creating them. Same
 * validation and service as the route had, and the same response shape. Import it after the
 * environment guards: it loads `src/`.
 */
import { ZodError } from 'zod';
import prisma from '../../src/config/db';
import { KycService } from '../../src/modules/kyc/kyc.service';
import { KycValidation } from '../../src/modules/kyc/kyc.validation';

export const legacyKycSubmit = async (userId: string, documents: unknown) => {
  const answer = (status: number, body: Record<string, any>) => ({
    status,
    body,
    text: JSON.stringify(body),
  });
  // The route authorised the role before anything else ran.
  await prisma.user.findUniqueOrThrow({ where: { id: userId, role: 'DRIVER' } });
  try {
    const input = await KycValidation.submitDocuments.body.parseAsync({ documents });
    const document = await KycService.submitAllDocuments(userId, input.documents);
    // Dates as strings, as they arrived over HTTP.
    const message =
      'All 7 KYC documents submitted successfully. Your application is now under review.';
    return answer(201, { data: JSON.parse(JSON.stringify({ message, document })) });
  } catch (err) {
    if (err instanceof ZodError) return answer(422, { message: err.message });
    const failure = err as Error & { statusCode?: number; code?: string };
    if (!failure.statusCode) throw err;
    return answer(failure.statusCode, { message: failure.message, code: failure.code });
  }
};
