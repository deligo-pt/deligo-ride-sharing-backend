import { EmailOnlySignupInput } from './auth.validation';

export type SignupInput = EmailOnlySignupInput;

export type CustomerSignupInput = {
  referralCode?: string | undefined;
  email?: string | undefined;
  contactNumber?: string | undefined;
};

/** The sign-in and signup flows. */
export type SignInFlowType = 'CUSTOMER' | 'DRIVER' | 'FLEET_MANAGER' | 'TVDE_OPERATOR';

/** Which flow created an OTP session. Only that flow may use it. */
export type OtpFlowType = SignInFlowType | 'CONTACT_VERIFY';

export interface CustomerSignupRedisSession {
  payload: {
    email?: string;
    contactNumber?: string;
    referralCode: string | null;
    referrerId: string | null;
    role: 'CUSTOMER' | 'DRIVER' | 'FLEET_MANAGER' | 'TVDE_OPERATOR';
  };
  otp: {
    codeHash: string;
    channel: 'EMAIL' | 'PHONE';
    expiresAt: number;
  };
  resendCount: number;
  lastSentAt: number;
}

export interface SignupRedisSession {
  // flowType: SignInFlowType;
  payload: {
    email?: string;
    contactNumber?: string;
    passwordHash: string;
    referralCode: string | null;
    referrerId: string | null;
    role: 'CUSTOMER' | 'DRIVER' | 'FLEET_MANAGER' | 'TVDE_OPERATOR';
  };
  otp: {
    codeHash: string;
    channel: 'EMAIL' | 'PHONE';
    expiresAt: number;
  };
  resendCount: number;
  lastSentAt: number;
}

export interface ClientInfo {
  userAgent?: string;
  ipAddress?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface SanitizedUser {
  id: string;
  email: string | null;
  phone: string | null;
  firstName: string | null;
  lastName: string | null;
  role: string;
  status: string;
  profilePicture: string | null;
  preferredLanguage: string | null;
  referralCode: string;
  isEmailVerified: boolean;
  isPhoneVerified: boolean;
  createdAt: Date;
}

export interface SocialUserProfile {
  provider: 'GOOGLE' | 'FACEBOOK' | 'APPLE';
  providerAccountId: string;
  email: string | null;
  isEmailVerified: boolean;
  firstName: string | null;
  lastName: string | null;
  profilePicture: string | null;
}

export interface SocialAuthOptions {
  referralCode?: string | null;
  preferredLanguage?: 'EN' | 'PT';
  rememberMe?: boolean;
}

export interface GooglePayload {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
}

export interface ResetPasswordPayload {
  email: string;
}

export interface ResetOtpSession {
  userId: string;
  otpHash: string;
  channel: 'EMAIL';
  target: string;
}

/** Where one kind of one-time-code session is kept, for the guess limit and single use. */
export interface OtpSessionStore {
  sessionKey: (sessionId: string) => string;
  /** Counter of guesses, kept apart from the session so that rewriting the session cannot reset it. */
  attemptsKey: (sessionId: string) => string;
  /** Must be at least as long as a session lives, or the counter could expire first. */
  attemptsTtlSeconds: number;
  lockedMessage: string;
}

/** The wording a one-time code is delivered with. */
export interface OtpMessage {
  /** Email subject. */
  subject: string;
  /** Email template name in src/templates/emails. */
  template: string;
  language: 'EN' | 'PT';
  sms: (code: string, expiryMinutes: number) => string;
}
