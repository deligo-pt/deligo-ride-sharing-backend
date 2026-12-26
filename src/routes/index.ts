import { RequestHandler, Router } from 'express';
import { authRouter } from '../modules/auth/auth.route';
import { securityRouter } from '../modules/auth/security.route';
import { userRouter } from '../modules/user/user.route';
import { permissionRouter } from '../modules/permission/permission.route';
import { profileRouter } from '../modules/profile/profile.route';
import { driverRouter } from '../modules/driver/driver.route';
import { adminDriverAccountRouter } from '../modules/driver/admin-driver-account.route';
import {
  adminAssociationRouter,
  driverAssociationRouter,
  operatorAssociationRouter,
} from '../modules/association/association.route';
import { operatorRouter } from '../modules/operator/operator.route';
import {
  adminFleetManagerRouter,
  fleetManagerInvitationRouter,
  fleetManagerMembershipRouter,
  operatorMemberRouter,
} from '../modules/operator-member/operator-member.route';
import {
  driverInvitationRouter,
  operatorDriverInvitationRouter,
} from '../modules/driver-invitation/driver-invitation.route';
import { legacyFleetRouter } from '../modules/operator/operator.legacy';
import { kycRouter } from '../modules/kyc/kyc.route';
import { operatorVehicleRouter, vehicleRouter } from '../modules/vehicle/vehicle.route';
import {
  adminAssignmentRouter,
  operatorAssignmentRouter,
} from '../modules/assignment/assignment.route';
import {
  adminCancellationPolicyRouter,
  adminCancellationRouter,
  adminNoShowRouter,
  adminRefundDisputeRouter,
  adminRefundRouter,
  adminRideRefundRouter,
  customerRefundRouter,
  customerRideCancellationRouter,
  driverRideCancellationRouter,
  fleetCancellationRouter,
  operatorCancellationRouter,
} from '../modules/cancellation-refund/cancellation-refund.route';
import { rideRouter } from '../modules/ride/ride.route';
import { driverRideRouter } from '../modules/ride/driver-ride.route';
import { adminRideRouter } from '../modules/ride/admin-ride.route';
import { driverDispatchRouter } from '../modules/dispatch/driver-dispatch.route';
import { adminDispatchRouter } from '../modules/dispatch/admin-dispatch.route';
import { driverLocationRouter } from '../modules/location/driver-location.route';
import { operatorLocationRouter } from '../modules/location/operator-location.route';
import { fleetManagerLocationRouter } from '../modules/location/fleet-manager-location.route';
import { adminLocationRouter } from '../modules/location/admin-location.route';
import { operatorRideRouter } from '../modules/ride/operator-ride.route';
import { fleetManagerRideRouter } from '../modules/ride/fleet-manager-ride.route';
import { promotionRouter } from '../modules/promotion/promotion.route';
import { reviewRouter } from '../modules/review/review.route';
import { supportRouter } from '../modules/support/support.route';
import { safetyRouter } from '../modules/safety/safety.route';
import { notificationRouter } from '../modules/notification/notification.route';
import { analyticsRouter } from '../modules/analytics/analytics.route';
import { financeRouter } from '../modules/finance/finance.route';
import { adminPricingRouter } from '../modules/pricing/admin-pricing.route';
import { pricingCustomerRouter } from '../modules/pricing/pricing.customer.route';
import { uploadRouter } from '../modules/upload/upload.route';
import { driverDocumentRouter } from '../modules/driver-document/driver-document.route';
import { driverRegistrationRouter } from '../modules/driver-registration/driver-registration.route';
import {
  adminReferralRouter,
  adminUserReferralRouter,
  referralRouter,
} from '../modules/referral/referral.route';
import { adminLedgerRouter, adminWalletRouter, walletRouter } from '../modules/wallet/wallet.route';
import {
  adminEarningPolicyRouter,
  adminEarningRouter,
  driverEarningRouter,
  operatorEarningPolicyRouter,
  operatorEarningRouter,
} from '../modules/earning/earning.route';
import {
  adminPayoutDestinationRouter,
  adminPayoutRouter,
  driverPayoutDestinationRouter,
  driverPayoutRouter,
  operatorPayoutRouter,
  payoutWebhookRouter,
} from '../modules/payout/payout.route';
import {
  adminOperatorAgreementRouter,
  adminOperatorDestinationRouter,
  adminOperatorFinanceRouter,
  adminOperatorRevenueRouter,
  adminOperatorSettlementRouter,
  fleetFinanceRouter,
  operatorFinanceRouter,
  operatorSettlementWebhookRouter,
} from '../modules/operator-finance/operator-finance.route';
import { configRouter } from '../modules/settings/setting.route';
import {
  adminEligibilityRouter,
  operatorEligibilityRouter,
} from '../modules/eligibility/eligibility.route';
import { customerRouter } from '../modules/customer/customer.route';
import { adminCustomerRouter } from '../modules/customer/admin-customer.route';

import { approvalRouter } from '../modules/approvals/approval.route';
import { adminSettingRouter } from '../modules/settings/setting.admin.route';
import { paymentMethodRouter, paymentRouter } from '../modules/payment/payment.route';
import { paymentWebhookRouter } from '../modules/payment/webhook.route';
import { adminPaymentRouter } from '../modules/payment/admin-payment.route';

interface ModuleRoute {
  path: string;
  route: Router;
  middlewares?: RequestHandler[];
}

export const moduleRoutes: ModuleRoute[] = [
  { path: '/auth', route: authRouter },
  { path: '/security', route: securityRouter },
  { path: '/config', route: configRouter },
  { path: '/users', route: permissionRouter },
  { path: '/users', route: userRouter },
  { path: '/profile', route: profileRouter },
  { path: '/customers', route: customerRouter },
  { path: '/admin/customers', route: adminCustomerRouter },
  { path: '/admin/drivers', route: adminDriverAccountRouter },
  { path: '/drivers/me', route: driverAssociationRouter },
  { path: '/drivers', route: driverRouter },
  { path: '/driver/location', route: driverLocationRouter },
  { path: '/driver/earnings', route: driverEarningRouter },
  { path: '/driver/payouts', route: driverPayoutRouter },
  { path: '/driver/payout-destinations', route: driverPayoutDestinationRouter },
  { path: '/operator/driver-earnings', route: operatorEarningRouter },
  { path: '/operator/earning-policies', route: operatorEarningPolicyRouter },
  { path: '/operator/driver-payouts', route: operatorPayoutRouter },
  { path: '/operator/finance', route: operatorFinanceRouter },
  { path: '/operator/cancellations', route: operatorCancellationRouter },
  { path: '/operator/drivers', route: operatorLocationRouter },
  { path: '/fleet-manager/drivers', route: fleetManagerLocationRouter },
  { path: '/operator/vehicles', route: operatorVehicleRouter },
  { path: '/operator/assignments', route: operatorAssignmentRouter },
  { path: '/operator/driver-eligibility', route: operatorEligibilityRouter },
  { path: '/operator', route: operatorMemberRouter },
  { path: '/operator', route: operatorDriverInvitationRouter },
  { path: '/operator', route: operatorAssociationRouter },
  { path: '/operator', route: operatorRouter },
  { path: '/admin/assignments', route: adminAssignmentRouter },
  { path: '/admin/referrals', route: adminReferralRouter },
  { path: '/admin/users', route: adminUserReferralRouter },
  { path: '/admin/driver-eligibility', route: adminEligibilityRouter },
  { path: '/admin/earnings', route: adminEarningRouter },
  { path: '/admin/earning-policies', route: adminEarningPolicyRouter },
  { path: '/admin/payouts', route: adminPayoutRouter },
  { path: '/admin/payout-destinations', route: adminPayoutDestinationRouter },
  { path: '/admin/operators', route: adminOperatorFinanceRouter },
  { path: '/admin/operator-revenue', route: adminOperatorRevenueRouter },
  { path: '/admin/operator-settlements', route: adminOperatorSettlementRouter },
  { path: '/admin/operator-settlement-destinations', route: adminOperatorDestinationRouter },
  { path: '/admin/operator-agreements', route: adminOperatorAgreementRouter },
  { path: '/admin/cancellation-policies', route: adminCancellationPolicyRouter },
  { path: '/admin/cancellations', route: adminCancellationRouter },
  { path: '/admin/no-shows', route: adminNoShowRouter },
  { path: '/admin/refunds', route: adminRefundRouter },
  { path: '/admin/refund-disputes', route: adminRefundDisputeRouter },
  { path: '/admin', route: adminLocationRouter },
  { path: '/associations', route: adminAssociationRouter },
  { path: '/admin/fleet-managers', route: adminFleetManagerRouter },
  { path: '/fleet-manager-invitations', route: fleetManagerInvitationRouter },
  { path: '/driver-invitations', route: driverInvitationRouter },
  { path: '/fleet/finance', route: fleetFinanceRouter },
  { path: '/fleet/cancellations', route: fleetCancellationRouter },
  { path: '/fleet', route: legacyFleetRouter },
  { path: '/kyc', route: kycRouter },
  { path: '/vehicles', route: vehicleRouter },
  { path: '/driver/dispatch', route: driverDispatchRouter },
  { path: '/driver/rides', route: driverRideCancellationRouter },
  { path: '/driver/rides', route: driverRideRouter },
  { path: '/admin/dispatch', route: adminDispatchRouter },
  { path: '/admin/rides', route: adminRideRefundRouter },
  { path: '/admin/rides', route: adminRideRouter },
  { path: '/admin/approvals', route: approvalRouter },
  { path: '/admin/settings', route: adminSettingRouter },
  { path: '/admin/pricing', route: adminPricingRouter },
  { path: '/admin/payments', route: adminPaymentRouter },
  { path: '/admin/wallets', route: adminWalletRouter },
  { path: '/admin/ledger', route: adminLedgerRouter },
  { path: '/payments', route: paymentRouter },
  { path: '/payment-methods', route: paymentMethodRouter },
  { path: '/webhooks/payments', route: paymentWebhookRouter },
  { path: '/webhooks/payouts', route: payoutWebhookRouter },
  { path: '/webhooks/operator-settlements', route: operatorSettlementWebhookRouter },
  { path: '/operator/rides', route: operatorRideRouter },
  { path: '/fleet-manager/memberships', route: fleetManagerMembershipRouter },
  { path: '/fleet-manager/rides', route: fleetManagerRideRouter },
  { path: '/rides', route: customerRideCancellationRouter },
  { path: '/rides', route: rideRouter },
  { path: '/refunds', route: customerRefundRouter },
  { path: '/promotions', route: promotionRouter },
  { path: '/reviews', route: reviewRouter },
  { path: '/support', route: supportRouter },
  { path: '/safety', route: safetyRouter },
  { path: '/notifications', route: notificationRouter },
  { path: '/analytics', route: analyticsRouter },
  { path: '/finances', route: financeRouter },
  { path: '/pricing', route: pricingCustomerRouter },
  { path: '/upload', route: uploadRouter },
  { path: '/driver-documents', route: driverDocumentRouter },
  { path: '/driver-registrations', route: driverRegistrationRouter },
  { path: '/referrals', route: referralRouter },
  { path: '/wallet', route: walletRouter },
];

const router: Router = Router();

moduleRoutes.forEach(({ path, route, middlewares = [] }) => {
  router.use(path, ...middlewares, route);
});

export default router;
