import type { Response } from 'express';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse, type TMeta } from '../../utils/sendResponse';
import { DriverRegistrationService } from './driver-registration.service';
import type {
  CompleteRegistrationInput,
  ListRegistrationsQuery,
  SaveRegistrationInput,
} from './driver-registration.validation';

/** Every response here carries personal data. */
const send = <T>(res: Response, message: string, data: T, meta?: TMeta): void => {
  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, { statusCode: 200, success: true, message, meta, data });
};

const getMine = catchAsync(async (req, res) => {
  send(res, 'Registration retrieved', await DriverRegistrationService.getMine(req.user!.id));
});

const saveMine = catchAsync(async (req, res) => {
  const result = await DriverRegistrationService.saveMine(
    req.user!.id,
    req.body as SaveRegistrationInput,
  );
  send(res, 'Registration draft saved', result);
});

const submitMine = catchAsync(async (req, res) => {
  const result = await DriverRegistrationService.submitMine(req.user!.id);
  send(
    res,
    result.outcome === 'UNCHANGED'
      ? 'Registration was already submitted'
      : 'Registration submitted',
    result,
  );
});

const cancelMine = catchAsync(async (req, res) => {
  const result = await DriverRegistrationService.cancelMine(req.user!.id);
  send(
    res,
    result.outcome === 'UNCHANGED'
      ? 'Registration was already cancelled'
      : 'Registration cancelled',
    result,
  );
});

const list = catchAsync(async (req, res) => {
  const { items, meta } = await DriverRegistrationService.list(
    req.query as unknown as ListRegistrationsQuery,
  );
  send(res, 'Registrations retrieved', { items }, meta);
});

const getOne = catchAsync(async (req, res) => {
  send(
    res,
    'Registration retrieved',
    await DriverRegistrationService.getOne(req.params.id as string),
  );
});

const complete = catchAsync(async (req, res) => {
  const result = await DriverRegistrationService.complete(
    req.auth!,
    req.params.id as string,
    (req.body as CompleteRegistrationInput)?.reason,
  );
  send(
    res,
    result.outcome === 'UNCHANGED'
      ? 'Registration was already completed'
      : 'Registration completed',
    result,
  );
});

export const DriverRegistrationController = {
  getMine,
  saveMine,
  submitMine,
  cancelMine,
  list,
  getOne,
  complete,
};
