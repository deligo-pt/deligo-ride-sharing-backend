import axios from 'axios';
import { config } from '../config';
import { AppError } from './errors';
import { isDevTestRecipient } from './devTestRecipient';

const BULKGATE_API_URL = 'https://portal.bulkgate.com/api/1.0/simple/transactional';

interface BulkGatePayload {
  application_id: string;
  application_token: string;
  number: string;
  text: string;
  country?: string;
}

/** https://www.bulkgate.com/en/docs/simple-api/simple-transactional/: success is nested in `data`. */
interface BulkGateResponse {
  data?: { status?: string; sms_id?: string };
}

/** Statuses meaning BulkGate took the message for delivery. */
const ACCEPTED_STATUSES = new Set(['accepted', 'scheduled']);

export class SmsDeliveryError extends AppError {
  constructor() {
    super('Failed to send SMS. Please try again.', 502, 'SMS_DELIVERY_FAILED');
  }
}

/** Resolves only when BulkGate accepted the message; otherwise throws `SmsDeliveryError`. */
export async function sendBulkGateSms(phone: string, message: string): Promise<void> {
  if (isDevTestRecipient(phone)) {
    console.info(`[SMS SKIPPED – dev test number] → ${phone}`);
    return;
  }

  const { applicationId, applicationToken } = config.bulkgate;

  if (!applicationId || !applicationToken) {
    // Message text can hold sign-in codes, so only an explicit development server may print it.
    if (config.isExplicitDevelopment) {
      console.info(`[SMS FALLBACK – development only] → ${phone} | ${message}`);
      return;
    }
    console.error('[SMS] ❌ BulkGate is not configured');
    throw new SmsDeliveryError();
  }

  const payload: BulkGatePayload = {
    application_id: applicationId,
    application_token: applicationToken,
    number: phone.replace(/^\+/, ''),
    text: message,
  };

  // Provider response bodies and request errors are never logged: either can echo the message
  // text or the application token.
  let body: BulkGateResponse | undefined;
  try {
    const response = await axios.post<BulkGateResponse>(BULKGATE_API_URL, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 10_000,
    });
    body = response.data;
  } catch (err: unknown) {
    const status = axios.isAxiosError(err) ? (err.response?.status ?? 'no-response') : 'unknown';
    console.error(`[SMS] ❌ BulkGate request failed | status=${status}`);
    throw new SmsDeliveryError();
  }

  const status = body?.data?.status;
  if (!status || !ACCEPTED_STATUSES.has(status)) {
    // Only a status-like word is echoed, never free text from the provider.
    const reason = status && /^[a-z_]{1,40}$/.test(status) ? status : 'unrecognised response';
    console.error(`[SMS] ❌ BulkGate did not accept the message | ${reason}`);
    throw new SmsDeliveryError();
  }

}
