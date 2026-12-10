export type ProfileData = Record<string, unknown>;

export interface UserWithProfiles {
  id: string;
  email: string | null;
  phone: string | null;
  isEmailVerified: boolean;
  isPhoneVerified: boolean;
  countryCode: string | null;
  preferredLanguage: 'EN' | 'PT' | null;
  referralCode: string;
  profilePicture: string | null;
  firstName: string | null;
  lastName: string | null;
  role: string;
  customerProfile?: ProfileData | null;
  driverProfile?: ProfileData | null;
}

export type ContactType = 'EMAIL' | 'PHONE';

export interface ContactOtpRedisSession {
  flowType: 'CONTACT_VERIFY';
  userId: string;
  type: ContactType;
  value: string;
  otp: { codeHash: string; expiresAt: number };
}
