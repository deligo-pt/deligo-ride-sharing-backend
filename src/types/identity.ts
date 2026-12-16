/**
 * Identity contract (ADR-001, ADR-002).
 *
 * Three different identifiers all look like a UUID string. Mixing them up is silent at runtime and
 * has already produced Redis keys that disagree with the database. Services that cross a module
 * boundary use these branded types so the compiler refuses the mix-up.
 *
 *  - `UserId`      `User.id`. The account. Used for authentication, sessions and audit attribution.
 *  - `CustomerId`  `CustomerProfile.id`. The Customer role profile (ADR-001: `customerId`).
 *  - `DriverId`    `DriverProfile.id`. The Driver role profile (ADR-002: `driverId`).
 *
 * The physical tables stay `CustomerProfile` and `DriverProfile`; the names above are the service
 * and API vocabulary.
 */
declare const idBrand: unique symbol;

type Branded<Tag extends string> = string & { readonly [idBrand]: Tag };

export type UserId = Branded<'UserId'>;
export type CustomerId = Branded<'CustomerId'>;
export type DriverId = Branded<'DriverId'>;

/** The only places that may mint a branded id are the ones that read it from the database. */
export const asUserId = (value: string): UserId => value as UserId;
export const asCustomerId = (value: string): CustomerId => value as CustomerId;
export const asDriverId = (value: string): DriverId => value as DriverId;
