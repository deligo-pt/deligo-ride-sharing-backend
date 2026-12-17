import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';
import { PricingQuoteService } from './pricing.quote.service';
import type { EstimateFareQuoteDto } from './pricing.quote.validation';

const estimate = catchAsync(async (req, res) => {
  const userId = req.user!.id;
  const input = req.body as EstimateFareQuoteDto;
  const result = await PricingQuoteService.estimate(userId, input);
  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Fare estimate calculated successfully',
    data: {
      quotes: result.quotes.map((quote) => PricingQuoteService.presentQuote(quote)),
    },
  });
});

const getQuote = catchAsync(async (req, res) => {
  const quote = await PricingQuoteService.getQuoteForCustomer(
    req.user!.id,
    String(req.params.quoteId),
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Fare quote retrieved successfully',
    data: { quote },
  });
});

const acceptQuote = catchAsync(async (req, res) => {
  const quote = await PricingQuoteService.acceptQuoteForCustomer(
    req.user!.id,
    String(req.params.quoteId),
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Fare quote accepted successfully',
    data: { quote },
  });
});

export const PricingCustomerController = { estimate, getQuote, acceptQuote };
