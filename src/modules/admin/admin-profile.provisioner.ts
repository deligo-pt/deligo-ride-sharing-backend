import type { AccessLabel, AdminDepartment, AdminOnboardingStatus } from '@prisma/client';
import { Prisma } from '@prisma/client';

/**
 * AdminProfileProvisioner (Admin & Super Admin spec 2.1 rule 4, 3.2 step 5.1).
 *
 * Every administrator `User` gets exactly one `AdminProfile`, created in the same transaction as the
 * User. The insert is `ON CONFLICT ("userId") DO NOTHING`, so a repeated call (a retried request, the
 * bootstrap command run twice, a seed re-run) is a no-op that returns the existing profile.
 *
 * The profile stores no contact data and no credential: those live on `User` (spec 2.1 rule 2).
 */

export interface ProvisionAdminProfileInput {
  userId: string;
  /** The role the new User holds. Decides the default department and access label. */
  role: 'ADMIN' | 'SUPER_ADMIN';
  displayName?: string | null;
  /** Label only. No authorization decision reads it. Defaults by role. */
  department?: AdminDepartment;
  jobTitle?: string | null;
  /** Null for the bootstrap command. */
  createdByUserId?: string | null;
  accessLabel?: AccessLabel | null;
  assignedRegion?: string | null;
  onboardingStatus?: AdminOnboardingStatus;
}

export interface ProvisionedAdminProfile {
  id: string;
  /** False when the profile already existed and nothing was written. */
  created: boolean;
}

/** SUPER_ADMIN -> platform administration; an ADMIN with the SUPPORT label -> support; else operations. */
export const defaultDepartmentFor = (
  role: 'ADMIN' | 'SUPER_ADMIN',
  accessLabel: AccessLabel | null | undefined,
): AdminDepartment => {
  if (role === 'SUPER_ADMIN') return 'PLATFORM_ADMINISTRATION';
  return accessLabel === 'SUPPORT' ? 'SUPPORT' : 'OPERATIONS';
};

const ensure = async (
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  input: ProvisionAdminProfileInput,
): Promise<ProvisionedAdminProfile> => {
  const accessLabel =
    input.accessLabel !== undefined
      ? input.accessLabel
      : input.role === 'SUPER_ADMIN'
        ? null
        : 'SUPPORT';
  const department = input.department ?? defaultDepartmentFor(input.role, accessLabel);
  const onboardingStatus = input.onboardingStatus ?? 'INVITED';

  const inserted = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    INSERT INTO "admin_profiles"
      ("id", "userId", "accessLabel", "assignedRegion", "displayName", "department", "jobTitle",
       "onboardingStatus", "createdByUserId", "createdAt", "updatedAt")
    VALUES
      (gen_random_uuid()::text, ${input.userId}, ${accessLabel}::"AccessLabel", ${input.assignedRegion ?? null},
       ${input.displayName ?? null}, ${department}::"AdminDepartment", ${input.jobTitle ?? null},
       ${onboardingStatus}::"AdminOnboardingStatus", ${input.createdByUserId ?? null}, now(), now())
    ON CONFLICT ("userId") DO NOTHING
    RETURNING "id"
  `);
  if (inserted.length > 0) return { id: inserted[0].id, created: true };

  const existing = await tx.$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT "id" FROM "admin_profiles" WHERE "userId" = ${input.userId}`,
  );
  return { id: existing[0].id, created: false };
};

export const AdminProfileProvisioner = { ensure };
