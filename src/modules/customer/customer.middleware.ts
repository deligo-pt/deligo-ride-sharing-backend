import type { NextFunction, Request, Response } from 'express';
import type { CustomerAccountStatus } from '@prisma/client';
import prisma from '../../config/db';
import { customerError } from './customer.errors';
import { OPERATION_MATRIX, type CustomerOperation } from './customer.validation-service';

/**
 * Layer 4 status gate for customer routes. Callers of other roles pass through: they are not acting
 * as Customers.
 */
export function requireCustomer(
  allowed: readonly CustomerAccountStatus[],
  options: { required?: boolean } = {},
) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (req.user?.role !== 'CUSTOMER') return next();
      const row = await prisma.customerProfile.findUnique({
        where: { userId: req.user.id },
        select: { id: true, accountStatus: true },
      });
      if (!row) {
        if (options.required) {
          throw customerError('CUSTOMER_NOT_FOUND', 'Customer profile not found.');
        }
        return next();
      }
      if (row.accountStatus === 'DELETED_ANONYMIZED') {
        throw customerError('CUSTOMER_ANONYMIZED', 'This customer account no longer exists.');
      }
      if (!allowed.includes(row.accountStatus)) {
        throw customerError(
          'CUSTOMER_NOT_ACTIVE',
          'Your customer account does not allow this at the moment.',
          { status: [row.accountStatus] },
        );
      }
      req.customerId = row.id;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requireCustomerFor = (operation: CustomerOperation) =>
  requireCustomer(OPERATION_MATRIX[operation]);
