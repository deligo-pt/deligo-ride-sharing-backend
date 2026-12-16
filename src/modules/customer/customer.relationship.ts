import type { ContactCreateDto } from './customer.validation';

type Relationship = ContactCreateDto['relationship'];

const WORDS: Record<string, Relationship> = {
  SPOUSE_OR_PARTNER: 'SPOUSE_OR_PARTNER',
  SPOUSE: 'SPOUSE_OR_PARTNER',
  PARTNER: 'SPOUSE_OR_PARTNER',
  WIFE: 'SPOUSE_OR_PARTNER',
  HUSBAND: 'SPOUSE_OR_PARTNER',
  PARENT: 'PARENT',
  MOTHER: 'PARENT',
  FATHER: 'PARENT',
  CHILD: 'CHILD',
  SON: 'CHILD',
  DAUGHTER: 'CHILD',
  SIBLING: 'SIBLING',
  BROTHER: 'SIBLING',
  SISTER: 'SIBLING',
  FRIEND: 'FRIEND',
  COLLEAGUE: 'COLLEAGUE',
  COWORKER: 'COLLEAGUE',
};

/** The relationship code behind the free text the older `/support` route takes. */
export const relationshipOf = (text: string): Relationship =>
  WORDS[
    text
      .trim()
      .toUpperCase()
      .replace(/[\s-]+/g, '_')
  ] ?? 'OTHER';
