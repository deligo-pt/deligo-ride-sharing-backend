/**
 * Compatibility facade for existing Ride module imports.
 *
 * The single authoritative pricing engine lives in `src/modules/pricing/pricing.service.ts`
 * (Part 16 §4.3). No fare formulas are duplicated here.
 */
export { PricingService } from '../pricing/pricing.service';
export type {
  FareBreakdown,
  PromoDiscountTerms,
  ZoneSurcharge,
} from '../pricing/pricing.interface';
