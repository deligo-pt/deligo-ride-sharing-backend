import axios from 'axios';
import { config } from '../config';
import { callProvider } from '../infrastructure/providers/provider.client';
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

const ACCEPTED_STATUSES = new Set(['accepted', 'scheduled']);

export class SmsDeliveryError extends AppError {
  constructor() {
    super('Failed to send SMS. Please try again.', 502, 'SMS_DELIVERY_FAILED');
  }
}

export async function sendBulkGateSms(phone: string, message: string): Promise<void> {
  if (isDevTestRecipient(phone)) {
    console.info(`[SMS SKIPPED – dev test number] → ${phone}`);
    return;
  }

  const { applicationId, applicationToken } = config.bulkgate;

  if (!applicationId || !applicationToken) {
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

  let body: BulkGateResponse | undefined;
  try {
    const response = await callProvider({ provider: 'BULKGATE_SMS', operation: 'send' }, () =>
      axios.post<BulkGateResponse>(BULKGATE_API_URL, payload, {
        headers: { 'Content-Type': 'application/json' },
        timeout: 10_000,
      }),
    );
    body = response.data;
  } catch (err: unknown) {
    const status = axios.isAxiosError(err) ? (err.response?.status ?? 'no-response') : 'unknown';
    console.error(`[SMS] ❌ BulkGate request failed | status=${status}`);
    throw new SmsDeliveryError();
  }

  const status = body?.data?.status;
  if (!status || !ACCEPTED_STATUSES.has(status)) {
    const reason = status && /^[a-z_]{1,40}$/.test(status) ? status : 'unrecognised response';
    console.error(`[SMS] ❌ BulkGate did not accept the message | ${reason}`);
    throw new SmsDeliveryError();
  }
}
