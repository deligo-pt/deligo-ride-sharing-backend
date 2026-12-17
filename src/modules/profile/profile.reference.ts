import prisma from '../../config/db';

/**
 * The reference code each account shows, by its role. Only Customers, Drivers and TVDE Operators have
 * one; every other role is null.
 */
const findReferenceCodes = async (
  users: ReadonlyArray<{ id: string; role: string }>,
): Promise<Map<string, string>> => {
  const idsOf = (...roles: string[]): string[] =>
    users.filter((user) => roles.includes(user.role)).map((user) => user.id);

  const customers = idsOf('CUSTOMER');
  const drivers = idsOf('DRIVER');
  const operators = idsOf('TVDE_OPERATOR');

  const codes = new Map<string, string>();

  if (customers.length > 0) {
    const rows = await prisma.customerProfile.findMany({
      where: { userId: { in: customers } },
      select: { userId: true, customerReference: true },
    });
    for (const row of rows) codes.set(row.userId, row.customerReference);
  }
  if (drivers.length > 0) {
    const rows = await prisma.driverProfile.findMany({
      where: { userId: { in: drivers } },
      select: { userId: true, driverReference: true },
    });
    for (const row of rows) if (row.userId) codes.set(row.userId, row.driverReference);
  }
  if (operators.length > 0) {
    const rows = await prisma.tvdeOperator.findMany({
      where: { userId: { in: operators } },
      select: { userId: true, operatorReference: true },
    });
    for (const row of rows) codes.set(row.userId, row.operatorReference);
  }

  return codes;
};

const findReferenceCode = async (user: { id: string; role: string }): Promise<string | null> =>
  (await findReferenceCodes([user])).get(user.id) ?? null;

export const ProfileReference = { findReferenceCode, findReferenceCodes };
