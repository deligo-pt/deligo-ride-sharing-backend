import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { WalletQueryService } from './wallet.query.service';
import type { MyTransactionsQuery } from './wallet.validation';

const getMyWallet = catchAsync(async (req, res) => {
  const wallet = await WalletQueryService.getMyWallet(req.user!.id);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Wallet retrieved successfully',
    data: wallet,
  });
});

const listMyTransactions = catchAsync(async (req, res) => {
  const { transactions, meta } = await WalletQueryService.listMyTransactions(
    req.user!.id,
    req.query as unknown as MyTransactionsQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Wallet transactions retrieved successfully',
    meta,
    data: { transactions },
  });
});

export const WalletController = { getMyWallet, listMyTransactions };
