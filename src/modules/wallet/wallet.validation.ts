import { z } from 'zod';

const transactions = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  type: z.enum(['REFERRAL_REWARD', 'ADJUSTMENT']).optional(),
});
export type MyTransactionsQuery = z.infer<typeof transactions>;

export const WalletValidation = {
  transactions: { query: transactions },
};
