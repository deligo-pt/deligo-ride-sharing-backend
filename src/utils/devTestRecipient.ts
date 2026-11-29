import { config } from '../config';

const DEV_TEST_EMAIL = /^[^@\s]+@deligo\.test$/i;
const DEV_TEST_PHONE = /^\+35191000000\d$/;

export const isDevTestRecipient = (recipient: string | null | undefined): boolean => {
  if (!config.isExplicitDevelopment || !recipient) return false;

  return DEV_TEST_EMAIL.test(recipient) || DEV_TEST_PHONE.test(recipient);
};
