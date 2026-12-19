declare const idBrand: unique symbol;

type Branded<Tag extends string> = string & { readonly [idBrand]: Tag };

export type UserId = Branded<'UserId'>;
export type CustomerId = Branded<'CustomerId'>;
export type DriverId = Branded<'DriverId'>;

export const asUserId = (value: string): UserId => value as UserId;
export const asCustomerId = (value: string): CustomerId => value as CustomerId;
export const asDriverId = (value: string): DriverId => value as DriverId;
