/**
 * Part 11, Step 5.5: the EN / PT wording of an expiry reminder, for Push and Email alike.
 *
 * Pure: no clock, database, config or provider. It is given the document kind, why this person is
 * being told, the Lisbon expiry date, the milestone and the language snapshot, and returns strings.
 * It never decides WHETHER to remind or WHO to tell; it only refuses combinations the approved
 * recipient policy can never produce (e.g. an Operator document addressed to a Driver), because
 * copy written for one audience would be wrong for another.
 *
 * Wording rules:
 *  - names the document and shows the Lisbon expiry date as "25 July 2030" / "25 de julho de 2030";
 *  - says "today" / "tomorrow" for milestones 0 and 1 (the body still shows the date);
 *  - never counts days in the title for 7, 15 and 30: those milestones cover a range (10 days left
 *    is milestone 15), so the title states the expiry date;
 *  - Operator onboarding documents and the IMT licence tell the reader to contact Deligo Support:
 *    approved Operators have no renewal-upload workflow, so nothing here says or implies one;
 *  - a Fleet Manager or Operator owner told about a Driver's licence gets no driver name or other
 *    personal data;
 *  - nothing here promises what a reminder prevents (no mention of dispatch or suspension).
 */
import type {
  ExpiryReminderDocumentKind,
  ExpiryReminderRecipientReason,
  PreferredLanguage,
} from '@prisma/client';
import type { ExpiryReminderMilestone } from './expiry-reminder.constant';
import { parseLisbonDate, type LisbonDate } from './expiry-reminder.date';

export interface ExpiryReminderContentInput {
  language: PreferredLanguage;
  documentKind: ExpiryReminderDocumentKind;
  recipientReason: ExpiryReminderRecipientReason;
  expiryLocalDate: LisbonDate;
  milestone: ExpiryReminderMilestone;
}

export interface ExpiryReminderContent {
  language: PreferredLanguage;
  /** Email subject. */
  subject: string;
  /** Email heading. */
  heading: string;
  /** The document's name in this language. */
  documentLabel: string;
  /** The expiry date as written in this language. */
  expiryDateText: string;
  /** Email body, one paragraph per entry. */
  paragraphs: string[];
  /** Plain-text version of the email. */
  text: string;
  /** Push notification title and body (short). */
  push: { title: string; body: string };
}

type Localized = Record<PreferredLanguage, string>;

const DOCUMENT_LABEL: Record<ExpiryReminderDocumentKind, Localized> = {
  DRIVING_LICENCE: { EN: 'Driving Licence', PT: 'Carta de Condução' },
  REPRESENTATIVE_ID_FRONT: {
    EN: 'Representative ID (front)',
    PT: 'Documento de identificação do representante (frente)',
  },
  REPRESENTATIVE_ID_BACK: {
    EN: 'Representative ID (back)',
    PT: 'Documento de identificação do representante (verso)',
  },
  PROOF_OF_REGISTERED_ADDRESS: {
    EN: 'Proof of registered address',
    PT: 'Comprovativo de morada da sede',
  },
  COMPANY_REGISTRATION_CERTIFICATE: {
    EN: 'Company registration certificate',
    PT: 'Certidão de registo da empresa',
  },
  IBAN_PROOF: { EN: 'IBAN proof', PT: 'Comprovativo de IBAN' },
  IMT_LICENCE: { EN: 'IMT TVDE Operator Licence', PT: 'Licença de Operador TVDE (IMT)' },
};

const MONTHS: Record<PreferredLanguage, readonly string[]> = {
  EN: [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ],
  PT: [
    'janeiro',
    'fevereiro',
    'março',
    'abril',
    'maio',
    'junho',
    'julho',
    'agosto',
    'setembro',
    'outubro',
    'novembro',
    'dezembro',
  ],
};

/** `2030-07-25` -> "25 July 2030" / "25 de julho de 2030". The date is a calendar date, not an instant. */
export const formatExpiryDate = (date: LisbonDate, language: PreferredLanguage): string => {
  const [year, month, day] = parseLisbonDate(date).split('-').map(Number) as [
    number,
    number,
    number,
  ];
  const monthName = MONTHS[language][month - 1];
  return language === 'PT' ? `${day} de ${monthName} de ${year}` : `${day} ${monthName} ${year}`;
};

const OPERATOR_DOCUMENT_KINDS: readonly ExpiryReminderDocumentKind[] = [
  'REPRESENTATIVE_ID_FRONT',
  'REPRESENTATIVE_ID_BACK',
  'PROOF_OF_REGISTERED_ADDRESS',
  'COMPANY_REGISTRATION_CERTIFICATE',
  'IBAN_PROOF',
];

type Audience = 'DRIVER' | 'FLEET_OF_DRIVER' | 'OPERATOR_DOCUMENT' | 'IMT_LICENCE';

/** The wording family for a kind and reason; throws for pairs the recipient policy never makes. */
const audienceOf = (
  kind: ExpiryReminderDocumentKind,
  reason: ExpiryReminderRecipientReason,
): Audience => {
  if (kind === 'DRIVING_LICENCE') {
    if (reason === 'DRIVER_SELF') return 'DRIVER';
    return 'FLEET_OF_DRIVER'; // the Operator owner (fallback) or a Fleet Manager
  }
  if (kind === 'IMT_LICENCE' && (reason === 'OPERATOR_OWNER' || reason === 'FLEET_MANAGER')) {
    return 'IMT_LICENCE';
  }
  if (OPERATOR_DOCUMENT_KINDS.includes(kind) && reason === 'OPERATOR_OWNER') {
    return 'OPERATOR_DOCUMENT';
  }
  throw new RangeError(`No expiry reminder wording for ${kind} addressed to ${reason}`);
};

/** "on 25 July 2030" / "today (25 July 2030)" / "tomorrow (25 July 2030)". */
const whenPhrase = (
  milestone: ExpiryReminderMilestone,
  dateText: string,
  language: PreferredLanguage,
): string => {
  if (language === 'PT') {
    if (milestone === 0) return `hoje (${dateText})`;
    if (milestone === 1) return `amanhã (${dateText})`;
    return `em ${dateText}`;
  }
  if (milestone === 0) return `today (${dateText})`;
  if (milestone === 1) return `tomorrow (${dateText})`;
  return `on ${dateText}`;
};

/** The title's timing: "today" / "tomorrow" for 0 and 1, otherwise the date, never a day count. */
const titleWhen = (
  milestone: ExpiryReminderMilestone,
  dateText: string,
  language: PreferredLanguage,
): string => {
  if (milestone === 0) return language === 'PT' ? 'hoje' : 'today';
  if (milestone === 1) return language === 'PT' ? 'amanhã' : 'tomorrow';
  return whenPhrase(milestone, dateText, language);
};

interface Copy {
  /** Subject / push title: names the document and when it expires. */
  title: (label: string, when: string) => string;
  /** The sentence stating what expires and when. */
  statement: (label: string, whenOn: string) => string;
  /** What to do. */
  action: string;
  heading: (label: string) => string;
}

const COPY: Record<PreferredLanguage, Record<Audience, Copy>> = {
  EN: {
    DRIVER: {
      title: (label, when) => `${label} expires ${when}`,
      statement: (label, whenOn) => `Your ${label} expires ${whenOn}.`,
      action:
        'Please renew it before the expiry date and keep your Deligo documents up to date. If you need help, contact Deligo Support.',
      heading: (label) => `Your ${label} is about to expire`,
    },
    FLEET_OF_DRIVER: {
      title: (label, when) => `A driver's ${label} expires ${when}`,
      statement: (label, whenOn) =>
        `The ${label} of a driver associated with your operation expires ${whenOn}.`,
      action:
        'Please remind the driver to renew it before the expiry date. If you need help, contact Deligo Support.',
      heading: (label) => `A driver's ${label} is about to expire`,
    },
    OPERATOR_DOCUMENT: {
      title: (label, when) => `${label} expires ${when}`,
      statement: (label, whenOn) => `The ${label} on file for your company expires ${whenOn}.`,
      action: 'To renew or update it, please contact Deligo Support.',
      heading: (label) => `Your company's ${label} is about to expire`,
    },
    IMT_LICENCE: {
      title: (label, when) => `${label} expires ${when}`,
      statement: (label, whenOn) => `The ${label} of your company expires ${whenOn}.`,
      action: 'To renew or update it, please contact Deligo Support.',
      heading: (label) => `Your company's ${label} is about to expire`,
    },
  },
  PT: {
    DRIVER: {
      title: (label, when) => `${label} expira ${when}`,
      statement: (label, whenOn) => `A sua ${label} expira ${whenOn}.`,
      action:
        'Renove-a antes da data de expiração e mantenha os seus documentos da Deligo atualizados. Se precisar de ajuda, contacte o Suporte da Deligo.',
      heading: (label) => `A sua ${label} está prestes a expirar`,
    },
    FLEET_OF_DRIVER: {
      title: (label, when) => `${label} de um motorista expira ${when}`,
      statement: (label, whenOn) =>
        `A ${label} de um motorista associado à sua operação expira ${whenOn}.`,
      action:
        'Lembre o motorista de a renovar antes da data de expiração. Se precisar de ajuda, contacte o Suporte da Deligo.',
      heading: (label) => `A ${label} de um motorista está prestes a expirar`,
    },
    OPERATOR_DOCUMENT: {
      title: (label, when) => `${label} expira ${when}`,
      statement: (label, whenOn) =>
        `O documento «${label}» registado para a sua empresa expira ${whenOn}.`,
      action: 'Para o renovar ou atualizar, contacte o Suporte da Deligo.',
      heading: (label) => `Um documento da sua empresa está prestes a expirar: ${label}`,
    },
    IMT_LICENCE: {
      title: (label, when) => `${label} expira ${when}`,
      statement: (label, whenOn) => `A ${label} da sua empresa expira ${whenOn}.`,
      action: 'Para a renovar ou atualizar, contacte o Suporte da Deligo.',
      heading: (label) => `A ${label} da sua empresa está prestes a expirar`,
    },
  },
};

export const buildExpiryReminderContent = (
  input: ExpiryReminderContentInput,
): ExpiryReminderContent => {
  const { language, documentKind, recipientReason, expiryLocalDate, milestone } = input;
  const audience = audienceOf(documentKind, recipientReason);
  const copy = COPY[language][audience];

  const documentLabel = DOCUMENT_LABEL[documentKind][language];
  const expiryDateText = formatExpiryDate(expiryLocalDate, language);
  const title = copy.title(documentLabel, titleWhen(milestone, expiryDateText, language));
  const statement = copy.statement(documentLabel, whenPhrase(milestone, expiryDateText, language));
  const heading = copy.heading(documentLabel);
  const paragraphs = [statement, copy.action];

  return {
    language,
    subject: title,
    heading,
    documentLabel,
    expiryDateText,
    paragraphs,
    text: [heading, ...paragraphs].join('\n\n'),
    push: { title, body: `${statement} ${copy.action}` },
  };
};

/**
 * Machine-readable push `data`: lets the app route the tap. Values are strings (FCM) and carry no
 * personal data: a kind, a date and a milestone.
 */
export const buildExpiryReminderPushData = (
  input: Pick<ExpiryReminderContentInput, 'documentKind' | 'expiryLocalDate' | 'milestone'>,
): Record<string, string> => ({
  type: 'EXPIRY_REMINDER',
  documentKind: input.documentKind,
  expiryDate: input.expiryLocalDate,
  milestone: String(input.milestone),
});
