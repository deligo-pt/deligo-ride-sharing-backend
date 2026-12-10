import { z } from 'zod';
import {
  CUSTOM_REFERRAL_CODE_MAX_LENGTH,
  CUSTOM_REFERRAL_CODE_MIN_LENGTH,
  CUSTOM_REFERRAL_CODE_PATTERN,
  REFERRAL_REWARD_MAX_AMOUNT,
  RESERVED_REFERRAL_CODE_PREFIXES,
} from './referral.constant';

const REFERRAL_STATUSES = [
  'PENDING',
  'QUALIFIED',
  'REWARDED',
  'EXPIRED',
  'VOIDED',
  'LEGACY_NO_REWARD',
] as const;

const page = z.coerce.number().int().min(1).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);

const idParam = z.object({ id: z.string().min(1).max(64) });

// ---------------------------------------------------------------- a user's own referrals

const myList = z.object({
  page,
  limit,
  status: z.enum(REFERRAL_STATUSES).optional(),
});
export type MyReferralListQuery = z.infer<typeof myList>;

// ---------------------------------------------------------------- admin: list and void

const isoDate = (field: string): z.ZodPipe<z.ZodString, z.ZodTransform<Date, string>> =>
  z
    .string()
    .datetime({ message: `${field} must be an ISO 8601 datetime ending in Z` })
    .transform((value) => new Date(value));

const adminList = z
  .object({
    page,
    limit,
    status: z.enum(REFERRAL_STATUSES).optional(),
    refereeRole: z.enum(['CUSTOMER', 'DRIVER', 'TVDE_OPERATOR', 'FLEET_MANAGER']).optional(),
    referrerId: z.string().min(1).max(64).optional(),
    refereeId: z.string().min(1).max(64).optional(),
    /** The code that was used, or part of a referrer's or referee's email. */
    search: z.string().trim().min(2).max(100).optional(),
    createdFrom: isoDate('createdFrom').optional(),
    createdTo: isoDate('createdTo').optional(),
  })
  .refine((q) => !q.createdFrom || !q.createdTo || q.createdFrom <= q.createdTo, {
    message: 'createdFrom must not be after createdTo',
    path: ['createdFrom'],
  });
export type AdminReferralListQuery = z.infer<typeof adminList>;

const voidBody = z.object({
  reason: z
    .string({ error: 'reason is required' })
    .trim()
    .min(3, 'reason must be at least 3 characters')
    .max(500, 'reason must be at most 500 characters'),
});
export type VoidReferralInput = z.infer<typeof voidBody>;

// ---------------------------------------------------------------- admin: program config

const REWARD_MAX = Number(REFERRAL_REWARD_MAX_AMOUNT);

/** Money as a JSON number or a string, never more than 2 decimals, kept as a string from here on. */
const money = (
  field: string,
  max: number,
): z.ZodPipe<
  z.ZodUnion<readonly [z.ZodNumber, z.ZodString]>,
  z.ZodTransform<string, string | number>
> =>
  z
    .union([z.number(), z.string().trim()], { error: `${field} must be a number` })
    .transform((value, ctx) => {
      const text = String(value);
      if (!/^\d{1,7}(\.\d{1,2})?$/.test(text)) {
        ctx.addIssue({
          code: 'custom',
          message: `${field} must be a non-negative amount with at most 2 decimals`,
        });
        return z.NEVER;
      }
      if (Number(text) > max) {
        ctx.addIssue({ code: 'custom', message: `${field} must be at most ${max.toFixed(2)}` });
        return z.NEVER;
      }
      return Number(text).toFixed(2);
    });

const updateConfig = z
  .object({
    isEnabled: z.boolean({ error: 'isEnabled must be true or false' }).optional(),
    referrerRewardAmount: money('referrerRewardAmount', REWARD_MAX).optional(),
    refereeRewardAmount: money('refereeRewardAmount', REWARD_MAX).optional(),
    minQualifyingFare: money('minQualifyingFare', 10000).optional(),
    qualificationWindowDays: z.number().int().min(1).max(365).optional(),
    maxRewardsPerReferrer: z.number().int().min(1).max(10000).optional(),
    rewardCapWindowDays: z.number().int().min(1).max(365).optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Send at least one setting to change',
  });
export type UpdateReferralConfigInput = z.infer<typeof updateConfig>;

// ---------------------------------------------------------------- admin: custom referral code

/** Upper-case and trim first, so "deligo2026 " is the code DELIGO2026. */
const customCode = z
  .string({ error: 'code must be a string, or null to remove the custom code' })
  .trim()
  .toUpperCase()
  .superRefine((code, ctx) => {
    if (
      code.length < CUSTOM_REFERRAL_CODE_MIN_LENGTH ||
      code.length > CUSTOM_REFERRAL_CODE_MAX_LENGTH
    ) {
      ctx.addIssue({
        code: 'custom',
        message: `code must be ${CUSTOM_REFERRAL_CODE_MIN_LENGTH} to ${CUSTOM_REFERRAL_CODE_MAX_LENGTH} characters`,
      });
      return;
    }
    if (!CUSTOM_REFERRAL_CODE_PATTERN.test(code)) {
      ctx.addIssue({
        code: 'custom',
        message:
          'code may only contain letters, numbers and hyphens, and must start and end with a letter or number',
      });
      return;
    }
    const reserved = RESERVED_REFERRAL_CODE_PREFIXES.find((prefix) => code.startsWith(prefix));
    if (reserved) {
      ctx.addIssue({
        code: 'custom',
        message: `code may not start with the reserved prefix ${reserved}`,
      });
    }
  });

const setCustomCode = z.object({ code: customCode.nullable() }).strict();
export type SetCustomCodeInput = z.infer<typeof setCustomCode>;

const userIdParam = z.object({ userId: z.string().min(1).max(64) });

export const ReferralValidation = {
  myList: { query: myList },
  adminList: { query: adminList },
  adminDetail: { params: idParam },
  adminVoid: { params: idParam, body: voidBody },
  updateConfig: { body: updateConfig },
  setCustomCode: { params: userIdParam, body: setCustomCode },
};
