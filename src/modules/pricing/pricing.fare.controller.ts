import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';
import { PricingFinalFareService } from './pricing.final.service';

const getRideFare = catchAsync(async (req, res) => {
  const fare = await PricingFinalFareService.getRideFareForViewer(
    {
      id: req.user!.id,
      role: req.user!.role,
      operatorId: req.operatorId,
    },
    String(req.params.rideId),
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride fare retrieved successfully',
    data: { fare },
  });
});

export const PricingFareController = { getRideFare };
