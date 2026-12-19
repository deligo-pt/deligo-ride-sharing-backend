import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';
import { PaymentWebhookService } from './webhook.service';

const receiveWebhook = catchAsync(async (req, res) => {
  const rawBody =
    req.rawBody ??
    Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}), 'utf8');
  const ack = await PaymentWebhookService.processWebhook(
    String(req.params.provider),
    rawBody,
    req.headers,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: ack.duplicate ? 'Webhook already processed' : 'Webhook processed',
    data: ack,
  });
});

export const PaymentWebhookController = { receiveWebhook };
