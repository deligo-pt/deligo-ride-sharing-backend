import { AppError } from '../../utils/errors';

export const ConfigErrors = {
  /** A critical setting has no usable value. The dependent operation must be refused. */
  unsetCritical: (key: string) =>
    new AppError('A required platform setting is not configured', 503, 'CONFIG_UNSET_CRITICAL', {
      key,
    }),
  notSet: (key: string) =>
    new AppError('A platform setting is not configured', 503, 'CONFIG_VALUE_NOT_SET', { key }),
  unavailable: (key: string) =>
    new AppError('Platform settings are temporarily unavailable', 503, 'CONFIG_UNAVAILABLE', {
      key,
    }),
  unknownKey: (key: string) =>
    new AppError('Unknown setting', 404, 'CONFIG_KEY_NOT_FOUND', { key }),
  invalidValue: (key: string, problem: string) =>
    new AppError(`Invalid value for ${key}: ${problem}`, 422, 'CONFIG_VALUE_INVALID', {
      key,
      problem,
    }),
};
