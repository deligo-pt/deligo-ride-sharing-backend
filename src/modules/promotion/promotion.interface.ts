export interface ValidatePromoResult {
  discountAmount: number;
  finalEstimatedFare: number;
  promoCodeId: string;
}

export interface RedeemPromoParams {
  promoCodeId: string;
  maxGlobalUses: number;
  userId: string;
  rideId: string;
  discountAmount: number;
}
