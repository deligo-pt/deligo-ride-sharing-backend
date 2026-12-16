import { z } from 'zod';
import { REFERRAL_CODE_MAX_LENGTH } from './auth.constant';
import type { StepUpScopeName } from '../admin/admin-permission-catalogue';
import { normalizePortuguesePhone, PORTUGUESE_PHONE_MESSAGE } from '../../utils/phone';

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
  .regex(/[0-9]/, 'Password must contain at least one number')
  .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character');

export const emailSchema = z.string().trim().toLowerCase().email('Invalid email address');

export const contactNumberSchema = z
  .string()
  .trim()
  .transform((val, ctx) => {
    const phone = normalizePortuguesePhone(val);
    if (!phone) {
      ctx.addIssue({ code: 'custom', message: PORTUGUESE_PHONE_MESSAGE });
      return z.NEVER;
    }
    return phone;
  });

export const referralCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .max(
    REFERRAL_CODE_MAX_LENGTH,
    `Referral code must be at most ${REFERRAL_CODE_MAX_LENGTH} characters`,
  )
  .regex(/^[0-9A-Z-]*$/, 'Referral code may only contain letters, numbers and hyphens')
  .transform((code) => code || undefined)
  .optional();

const contactFields = {
  email: emailSchema.optional(),
  contactNumber: contactNumberSchema.optional(),
};

type ContactFields = { email?: string; contactNumber?: string };

function addContactIssue(
  ctx: z.RefinementCtx,
  message: string,
  path: 'email' | 'contactNumber',
): void {
  ctx.addIssue({ code: 'custom', message, path: [path] });
}

function requireExactlyOneContact(data: ContactFields, ctx: z.RefinementCtx): void {
  if (data.email && data.contactNumber) {
    addContactIssue(ctx, 'Provide either email or contactNumber, not both', 'contactNumber');
  } else if (!data.email && !data.contactNumber) {
    addContactIssue(ctx, 'Either email or contactNumber is required', 'email');
  }
}

export const CustomerAuthRequestSchema = z
  .object({
    ...contactFields,
    referralCode: referralCodeSchema,
  })
  .superRefine((data, ctx) => {
    if (data.email && data.contactNumber) {
      ctx.addIssue({
        code: 'custom',
        message: 'Provide either email or contactNumber, not both',
        path: ['contactNumber'],
      });
    } else if (!data.email && !data.contactNumber) {
      ctx.addIssue({
        code: 'custom',
        message: 'Either email or contactNumber is required',
        path: ['email'],
      });
    }
  });

export type CustomerAuthRequestInput = z.infer<typeof CustomerAuthRequestSchema>;

const CustomerAuthVerifySchema = z
  .object({
    includeRefreshToken: z.boolean().optional(),
    authSessionId: z.string().uuid('Invalid session ID'),
    otp: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'OTP must be 6 digits'),
    ...contactFields,
  })
  .superRefine((data, ctx) => {
    if (data.email && data.contactNumber) {
      ctx.addIssue({
        code: 'custom',
        message: 'Provide either email or contactNumber, not both',
        path: ['contactNumber'],
      });
    } else if (!data.email && !data.contactNumber) {
      ctx.addIssue({
        code: 'custom',
        message: 'Either email or contactNumber is required',
        path: ['email'],
      });
    }
  });

export type CustomerAuthVerifyInput = z.infer<typeof CustomerAuthVerifySchema>;

export const EmailOnlySignupSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  referralCode: referralCodeSchema,
});

export type EmailOnlySignupInput = z.infer<typeof EmailOnlySignupSchema>;

const ResendOtpSchema = z.object({
  authSessionId: z.string().uuid('Invalid signupSessionId format'),
  ...contactFields,
});

export type ResendOtpInput = z.infer<typeof ResendOtpSchema>;

const VerifyOtpSchema = z.object({
  includeRefreshToken: z.boolean().optional(),
  authSessionId: z.string().uuid('Invalid signupSessionId format'),
  email: emailSchema,
  otp: z
    .string()
    .length(6, 'OTP must be exactly 6 digits')
    .regex(/^\d{6}$/, 'OTP must contain only numbers'),
});

export type VerifyOtpInput = z.infer<typeof VerifyOtpSchema>;

const LoginSchema = z
  .object({
    includeRefreshToken: z.boolean().optional(),
    email: emailSchema,
    password: z.string().min(1, 'Password is required'),
    rememberMe: z.boolean().optional().default(false),
  })
  .superRefine(requireExactlyOneContact);

export type LoginInput = z.infer<typeof LoginSchema>;

const ForgetPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email address'),
});

export type ResetPasswordRequestOtpInput = z.infer<typeof ForgetPasswordSchema>;

const ResetPasswordSchema = z.object({
  resetSessionId: z.string().uuid('Invalid reset session ID'),
  otp: z.string(),
  password: passwordSchema,
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: passwordSchema,
});

export type ChangePasswordInput = z.infer<typeof ChangePasswordSchema>;

const SessionIdParamSchema = z.object({
  sessionId: z.string().uuid('Invalid session ID'),
});

const LogoutSchema = z.object({
  refreshToken: z.string().optional(),
  fcmToken: z.string().min(1).optional(),
  clearFcmToken: z.boolean().optional(),
});

export type LogoutInput = z.infer<typeof LogoutSchema>;

const RefreshTokenSchema = z.object({
  includeRefreshToken: z.boolean().optional(),
  refreshToken: z.string().optional(),
});

export type RefreshTokenInput = z.infer<typeof RefreshTokenSchema>;

const GoogleLoginSchema = z.object({
  includeRefreshToken: z.boolean().optional(),
  idToken: z.string().min(1, 'Google ID token is required'),
  referralCode: referralCodeSchema,
  preferredLanguage: z.enum(['EN', 'PT']).optional().default('EN'),
  rememberMe: z.boolean().optional().default(true),
});

export type GoogleLoginInput = z.infer<typeof GoogleLoginSchema>;

const FacebookLoginSchema = z.object({
  includeRefreshToken: z.boolean().optional(),
  accessToken: z.string().min(1, 'Facebook access token is required'),
  referralCode: referralCodeSchema,
  preferredLanguage: z.enum(['EN', 'PT']).optional().default('EN'),
  rememberMe: z.boolean().optional().default(true),
});

export type FacebookLoginInput = z.infer<typeof FacebookLoginSchema>;

const AppleLoginSchema = z.object({
  includeRefreshToken: z.boolean().optional(),
  idToken: z.string().min(1, 'Apple ID token is required'),
  user: z
    .object({
      firstName: z.string().trim().optional(),
      lastName: z.string().trim().optional(),
    })
    .optional(),
  referralCode: referralCodeSchema,
  preferredLanguage: z.enum(['EN', 'PT']).optional().default('EN'),
  rememberMe: z.boolean().optional().default(true),
});

export type AppleLoginInput = z.infer<typeof AppleLoginSchema>;

const CreateAdminSchema = z.object({
  firstName: z.string().min(1, 'First name is required').trim(),
  lastName: z.string().min(1, 'Last name is required').trim(),
  email: z.string().email('Invalid email address').toLowerCase().trim(),
  role: z.enum(['ADMIN', 'SUPER_ADMIN']).default('ADMIN'),
  /** Why the account is being created. Written to the audit log. */
  reason: z.string().trim().min(3).max(500),
});

export type CreateAdminInput = z.infer<typeof CreateAdminSchema>;

const ResendAdminInviteSchema = z.object({
  email: emailSchema,
});

const SetAdminPasswordSchema = z.object({
  token: z.string().min(1, 'Invitation token is required').trim(),
  password: passwordSchema,
});

export type SetAdminPasswordInput = z.infer<typeof SetAdminPasswordSchema>;

const STEP_UP_SCOPES = [
  'ACCOUNT_SECURITY_CHANGE',
  'SENSITIVE_PROFILE_UPDATE',
  'HIGH_VALUE_REFUND_APPROVAL',
  'FINANCIAL_ADJUSTMENT',
  'GLOBAL_PRICING_CONFIG_CHANGE',
  'ADMIN_PERMISSION_CHANGE',
  'PRIVILEGED_ACCOUNT_DEACTIVATION',
  'PLATFORM_CONFIG_CHANGE',
  'PAYOUT_SETTLEMENT_APPROVAL',
  'AUDIT_LOG_EXPORT',
  'SENSITIVE_DATA_ACCESS',
] as const satisfies readonly StepUpScopeName[];

const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'The code has 6 digits');
const mfaTokenSchema = z.string().trim().min(20).max(200);

const MfaLoginSchema = z.union([
  z.object({ mfaChallengeToken: mfaTokenSchema, code: totpCodeSchema }).strict(),
  z
    .object({ mfaChallengeToken: mfaTokenSchema, recoveryCode: z.string().trim().min(16).max(40) })
    .strict(),
]);

const StepUpSchema = z.object({
  scope: z.enum(STEP_UP_SCOPES),
  method: z.literal('TOTP').default('TOTP'),
  code: totpCodeSchema,
});

const MfaSetupSchema = z.object({
  mfaEnrollmentToken: mfaTokenSchema.optional(),
  method: z.literal('TOTP').default('TOTP'),
});

const MfaVerifySchema = z.object({
  mfaEnrollmentToken: mfaTokenSchema.optional(),
  code: totpCodeSchema,
});

export type MfaLoginInput = z.infer<typeof MfaLoginSchema>;
export type StepUpInput = z.infer<typeof StepUpSchema>;
export type MfaSetupInput = z.infer<typeof MfaSetupSchema>;
export type MfaVerifyInput = z.infer<typeof MfaVerifySchema>;

export const AuthValidation = {
  mfaLogin: { body: MfaLoginSchema },
  stepUp: { body: StepUpSchema },
  mfaSetup: { body: z.preprocess((value) => value ?? {}, MfaSetupSchema) },
  mfaVerify: { body: MfaVerifySchema },
  CustomerAuthRequestSchema: { body: CustomerAuthRequestSchema },
  CustomerAuthVerifySchema: { body: CustomerAuthVerifySchema },
  emailOnlySignup: { body: EmailOnlySignupSchema },
  resendOtp: { body: ResendOtpSchema },
  verifyOtp: { body: VerifyOtpSchema },
  login: { body: LoginSchema },
  ForgetPassword: { body: ForgetPasswordSchema },
  resetPassword: { body: ResetPasswordSchema },
  changePassword: { body: ChangePasswordSchema },
  sessionIdParam: { params: SessionIdParamSchema },
  googleLogin: { body: GoogleLoginSchema },
  facebookLogin: { body: FacebookLoginSchema },
  appleLogin: { body: AppleLoginSchema },
  createAdmin: { body: CreateAdminSchema },
  resendAdminInvite: { body: ResendAdminInviteSchema },
  setAdminPassword: { body: SetAdminPasswordSchema },
  refreshToken: { body: z.preprocess((value) => value ?? {}, RefreshTokenSchema) },
  logout: { body: z.preprocess((value) => value ?? {}, LogoutSchema) },
};
