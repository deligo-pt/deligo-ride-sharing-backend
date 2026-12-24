/**
 * Loads every module that owns a gated action, so each has registered its executor. Imported by
 * whatever can decide or close a request: the approval routes and the expiry worker.
 */
import '../cancellation-refund/refund.approval';
import '../earning/earning.approval';
import '../operator-finance/operator-finance.approval';
import '../payment/refund.approval';
import '../payout/payout.approval';
import '../permission/permission.service';
import '../pricing/pricing.config.service';
import '../ride/ride.termination.service';
import '../settings/setting.change.service';
import '../wallet/wallet.adjustment.service';
