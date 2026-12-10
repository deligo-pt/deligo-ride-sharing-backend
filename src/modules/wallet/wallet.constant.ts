import { Prisma } from '@prisma/client';

/** Every wallet is in euro: the business is in Portugal. A wallet in another currency is refused. */
export const WALLET_CURRENCY = 'EUR';

/** `Decimal(12, 2)`: two decimal places and ten integer digits. */
export const WALLET_AMOUNT_SCALE = 2;
export const WALLET_MAX_AMOUNT = new Prisma.Decimal('9999999999.99');

export const INSUFFICIENT_WALLET_BALANCE_MESSAGE = 'Insufficient wallet balance';
