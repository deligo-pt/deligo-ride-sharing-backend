import { validateCriticalSettings } from './config.provider';

let ready = true;

/** false when this process started with a critical setting that is unset or invalid. */
export const settingsReady = (): boolean => ready;

/** Seeds missing settings. In production an unusable critical setting stops the process. */
export const initializeSettings = async (strict: boolean): Promise<void> => {
  const unusable = await validateCriticalSettings();
  ready = unusable.length === 0;
  if (ready) {
    console.info('✅ Platform settings ready');
    return;
  }
  const message = `Critical platform settings are unset or invalid: ${unusable.join(', ')}`;
  if (strict) throw new Error(message);
  console.warn(`⚠️  ${message}. The operations that need them will be refused.`);
};
