import type { NextFunction, Request, Response } from 'express';
import { PaymentErrors } from './payment.errors';
import { containsForbiddenCardFields } from './payment.util';

export const rejectSensitiveCardFields = (
  req: Request,
  _res: Response,
  next: NextFunction,
): void => {
  if (containsForbiddenCardFields(req.body)) {
    next(PaymentErrors.sensitiveCardDataForbidden());
    return;
  }
  next();
};
