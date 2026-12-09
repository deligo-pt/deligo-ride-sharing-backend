/**
 * Part 11, Step 5.5: the EN / PT reminder wording and the email template
 * (expiry-reminder.content.ts, expiry-reminder.email-template.ts, templates/emails/expiry-reminder.ejs).
 *
 * Pure: no database, Redis, network, .env or config import.
 *
 *   npm run test:expiry-reminder-content
 */
import assert from 'node:assert/strict';
import {
  EXPIRY_REMINDER_MILESTONES,
  type ExpiryReminderMilestone,
} from '../src/modules/expiry-reminder/expiry-reminder.constant';
import {
  buildExpiryReminderContent,
  buildExpiryReminderPushData,
  formatExpiryDate,
  type ExpiryReminderContentInput,
} from '../src/modules/expiry-reminder/expiry-reminder.content';
import { renderExpiryReminderEmailHtml } from '../src/modules/expiry-reminder/expiry-reminder.email-template';
import {
  evaluateExpiryReminder,
  getReminderMilestone,
  type LisbonDate,
} from '../src/modules/expiry-reminder/expiry-reminder.date';

let passed = 0;
const failures: string[] = [];
const test = async (name: string, fn: () => Promise<void> | void): Promise<void> => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`  ✗ ${name}\n    ${error instanceof Error ? error.message : String(error)}`);
  }
};

type Input = ExpiryReminderContentInput;
const DATE = '2030-07-25' as LisbonDate;
const make = (overrides: Partial<Input>): Input => ({
  language: 'EN',
  documentKind: 'DRIVING_LICENCE',
  recipientReason: 'DRIVER_SELF',
  expiryLocalDate: DATE,
  milestone: 15,
  ...overrides,
});

/** Every (kind, reason) pair the approved recipient policy can produce. */
const OPERATOR_DOCS = [
  'REPRESENTATIVE_ID_FRONT',
  'REPRESENTATIVE_ID_BACK',
  'PROOF_OF_REGISTERED_ADDRESS',
  'COMPANY_REGISTRATION_CERTIFICATE',
  'IBAN_PROOF',
] as const;
const POLICY_PAIRS: Array<Pick<Input, 'documentKind' | 'recipientReason'>> = [
  { documentKind: 'DRIVING_LICENCE', recipientReason: 'DRIVER_SELF' },
  { documentKind: 'DRIVING_LICENCE', recipientReason: 'FLEET_MANAGER' },
  { documentKind: 'DRIVING_LICENCE', recipientReason: 'OPERATOR_OWNER' },
  ...OPERATOR_DOCS.map((documentKind) => ({
    documentKind,
    recipientReason: 'OPERATOR_OWNER' as const,
  })),
  { documentKind: 'IMT_LICENCE', recipientReason: 'OPERATOR_OWNER' },
  { documentKind: 'IMT_LICENCE', recipientReason: 'FLEET_MANAGER' },
];

const allText = (content: ReturnType<typeof buildExpiryReminderContent>): string =>
  [content.subject, content.heading, content.text, content.push.title, content.push.body].join(
    '\n',
  );

const main = async (): Promise<void> => {
  console.log('\nDate formatting');

  await test('EN and PT, single- and double-digit days, every month', () => {
    assert.equal(formatExpiryDate('2030-07-25' as LisbonDate, 'EN'), '25 July 2030');
    assert.equal(formatExpiryDate('2030-07-25' as LisbonDate, 'PT'), '25 de julho de 2030');
    assert.equal(formatExpiryDate('2031-01-01' as LisbonDate, 'EN'), '1 January 2031');
    assert.equal(formatExpiryDate('2031-03-05' as LisbonDate, 'PT'), '5 de março de 2031');
    assert.equal(formatExpiryDate('2030-12-31' as LisbonDate, 'PT'), '31 de dezembro de 2030');
    const en = Array.from({ length: 12 }, (_, i) =>
      formatExpiryDate(`2030-${String(i + 1).padStart(2, '0')}-10` as LisbonDate, 'EN'),
    );
    assert.equal(new Set(en).size, 12);
  });

  await test('the date is a calendar date: no timezone shift, impossible dates rejected', () => {
    // Leap day and the DST-change days print as written.
    assert.equal(formatExpiryDate('2032-02-29' as LisbonDate, 'EN'), '29 February 2032');
    assert.equal(formatExpiryDate('2030-03-31' as LisbonDate, 'EN'), '31 March 2030');
    assert.equal(formatExpiryDate('2030-10-27' as LisbonDate, 'PT'), '27 de outubro de 2030');
    for (const bad of ['2030-02-30', '2030-13-01', '2030-7-5', 'tomorrow', '']) {
      assert.throws(() => formatExpiryDate(bad as LisbonDate, 'EN'), RangeError, bad);
    }
  });

  console.log('\nCoverage: EN and PT for every approved reminder');

  await test('every policy pair builds in EN and PT for every milestone', () => {
    for (const pair of POLICY_PAIRS) {
      for (const language of ['EN', 'PT'] as const) {
        for (const milestone of EXPIRY_REMINDER_MILESTONES) {
          const content = buildExpiryReminderContent(make({ ...pair, language, milestone }));
          assert.equal(content.language, language);
          for (const value of [
            content.subject,
            content.heading,
            content.text,
            content.push.title,
            content.push.body,
          ]) {
            assert.ok(value.trim().length > 0);
            assert.ok(!/undefined|null|\[object|\$\{/.test(value), value);
          }
          assert.equal(content.paragraphs.length, 2);
        }
      }
    }
  });

  await test('the three categories: the document is named in the right language', () => {
    const expect: Array<[Pick<Input, 'documentKind' | 'recipientReason'>, string, string]> = [
      [
        { documentKind: 'DRIVING_LICENCE', recipientReason: 'DRIVER_SELF' },
        'Driving Licence',
        'Carta de Condução',
      ],
      [
        { documentKind: 'REPRESENTATIVE_ID_FRONT', recipientReason: 'OPERATOR_OWNER' },
        'Representative ID (front)',
        'Documento de identificação do representante (frente)',
      ],
      [
        { documentKind: 'REPRESENTATIVE_ID_BACK', recipientReason: 'OPERATOR_OWNER' },
        'Representative ID (back)',
        'Documento de identificação do representante (verso)',
      ],
      [
        { documentKind: 'PROOF_OF_REGISTERED_ADDRESS', recipientReason: 'OPERATOR_OWNER' },
        'Proof of registered address',
        'Comprovativo de morada da sede',
      ],
      [
        { documentKind: 'COMPANY_REGISTRATION_CERTIFICATE', recipientReason: 'OPERATOR_OWNER' },
        'Company registration certificate',
        'Certidão de registo da empresa',
      ],
      [
        { documentKind: 'IBAN_PROOF', recipientReason: 'OPERATOR_OWNER' },
        'IBAN proof',
        'Comprovativo de IBAN',
      ],
      [
        { documentKind: 'IMT_LICENCE', recipientReason: 'OPERATOR_OWNER' },
        'IMT TVDE Operator Licence',
        'Licença de Operador TVDE (IMT)',
      ],
    ];
    for (const [pair, en, pt] of expect) {
      const english = buildExpiryReminderContent(make({ ...pair, language: 'EN' }));
      const portuguese = buildExpiryReminderContent(make({ ...pair, language: 'PT' }));
      assert.equal(english.documentLabel, en);
      assert.equal(portuguese.documentLabel, pt);
      assert.ok(allText(english).includes(en), `EN ${pair.documentKind}`);
      assert.ok(allText(portuguese).includes(pt), `PT ${pair.documentKind}`);
    }
  });

  await test('the expiry date appears, formatted for the language, in email and push', () => {
    for (const pair of POLICY_PAIRS) {
      const en = buildExpiryReminderContent(make({ ...pair, language: 'EN' }));
      const pt = buildExpiryReminderContent(make({ ...pair, language: 'PT' }));
      assert.equal(en.expiryDateText, '25 July 2030');
      assert.equal(pt.expiryDateText, '25 de julho de 2030');
      assert.ok(en.text.includes('25 July 2030') && en.push.body.includes('25 July 2030'));
      assert.ok(
        pt.text.includes('25 de julho de 2030') && pt.push.body.includes('25 de julho de 2030'),
      );
    }
  });

  await test('30, 15 and 7: the title states the expiry date, never a day count, for every audience', () => {
    for (const pair of POLICY_PAIRS) {
      for (const milestone of [30, 15, 7] as const) {
        const en = buildExpiryReminderContent(make({ ...pair, milestone }));
        const pt = buildExpiryReminderContent(make({ ...pair, milestone, language: 'PT' }));
        assert.ok(en.push.title.endsWith(' expires on 25 July 2030'), en.push.title);
        assert.ok(pt.push.title.endsWith(' expira em 25 de julho de 2030'), pt.push.title);
        for (const content of [en, pt]) {
          assert.equal(content.subject, content.push.title);
          assert.doesNotMatch(content.push.title, /\b(days|dias)\b/);
        }
      }
    }
    const subject = (language: 'EN' | 'PT', milestone: ExpiryReminderMilestone): string =>
      buildExpiryReminderContent(make({ language, milestone })).subject;
    for (const milestone of [30, 15, 7] as const) {
      assert.equal(subject('EN', milestone), 'Driving Licence expires on 25 July 2030');
      assert.equal(subject('PT', milestone), 'Carta de Condução expira em 25 de julho de 2030');
    }
  });

  await test('1 and 0: the title still says tomorrow and today, in both languages', () => {
    const subject = (language: 'EN' | 'PT', milestone: ExpiryReminderMilestone): string =>
      buildExpiryReminderContent(make({ language, milestone })).subject;
    assert.equal(subject('EN', 1), 'Driving Licence expires tomorrow');
    assert.equal(subject('EN', 0), 'Driving Licence expires today');
    assert.equal(subject('PT', 1), 'Carta de Condução expira amanhã');
    assert.equal(subject('PT', 0), 'Carta de Condução expira hoje');
  });

  await test('the body is unchanged for every milestone', () => {
    const statements = (language: 'EN' | 'PT'): string[] =>
      EXPIRY_REMINDER_MILESTONES.map(
        (milestone) => buildExpiryReminderContent(make({ language, milestone })).paragraphs[0],
      );
    assert.deepEqual(statements('EN'), [
      'Your Driving Licence expires today (25 July 2030).',
      'Your Driving Licence expires tomorrow (25 July 2030).',
      'Your Driving Licence expires on 25 July 2030.',
      'Your Driving Licence expires on 25 July 2030.',
      'Your Driving Licence expires on 25 July 2030.',
    ]);
    assert.deepEqual(statements('PT'), [
      'A sua Carta de Condução expira hoje (25 de julho de 2030).',
      'A sua Carta de Condução expira amanhã (25 de julho de 2030).',
      'A sua Carta de Condução expira em 25 de julho de 2030.',
      'A sua Carta de Condução expira em 25 de julho de 2030.',
      'A sua Carta de Condução expira em 25 de julho de 2030.',
    ]);
    const content = buildExpiryReminderContent(make({}));
    assert.equal(content.heading, 'Your Driving Licence is about to expire');
    assert.equal(content.push.body, content.paragraphs.join(' '));
  });

  await test('milestones are unchanged, and a catch-up title shows the Lisbon expiry date', () => {
    assert.deepEqual([31, 30, 16, 15, 10, 8, 7, 2, 1, 0, -1].map(getReminderMilestone), [
      null,
      30,
      30,
      15,
      15,
      15,
      7,
      7,
      1,
      0,
      null,
    ]);
    // 23:30 UTC on 24 July is already 25 July in Lisbon (summer time); ten days remain.
    const evaluation = evaluateExpiryReminder(
      new Date('2030-07-24T23:30:00.000Z'),
      new Date('2030-07-15T09:00:00.000Z'),
    );
    assert.equal(evaluation.daysRemaining, 10);
    assert.equal(evaluation.milestone, 15);
    const content = buildExpiryReminderContent(
      make({ expiryLocalDate: evaluation.expiryDate, milestone: 15 }),
    );
    assert.equal(content.push.title, 'Driving Licence expires on 25 July 2030');
  });

  console.log('\nOperator reminders: Contact Support, no renewal workflow');

  await test('Operator documents and the IMT licence say to contact Support, in both languages', () => {
    for (const pair of POLICY_PAIRS.filter((p) => p.documentKind !== 'DRIVING_LICENCE')) {
      const en = buildExpiryReminderContent(make({ ...pair, language: 'EN' }));
      const pt = buildExpiryReminderContent(make({ ...pair, language: 'PT' }));
      for (const text of [en.text, en.push.body]) assert.match(text, /contact Deligo Support/);
      for (const text of [pt.text, pt.push.body])
        assert.match(text, /contacte o Suporte da Deligo/);
    }
  });

  await test('no text claims or implies an upload / in-app renewal, or promises what a reminder prevents', () => {
    const forbidden =
      /upload|submit|re-?send|in the app|through the app|via the app|open the app|click|link|portal|dashboard|carregar|submeter|enviar|na aplicação|na app|através da app|abra a app|clique|suspen|dispatch|despach|block|bloque|prevent|evit/i;
    for (const pair of POLICY_PAIRS) {
      for (const language of ['EN', 'PT'] as const) {
        for (const milestone of EXPIRY_REMINDER_MILESTONES) {
          const text = allText(buildExpiryReminderContent(make({ ...pair, language, milestone })));
          assert.doesNotMatch(
            text,
            forbidden,
            `${pair.documentKind}/${pair.recipientReason}/${language}: ${text}`,
          );
        }
      }
    }
  });

  await test('Operator wording never addresses a Driver, and a Fleet Manager only gets the IMT licence', () => {
    for (const documentKind of OPERATOR_DOCS) {
      for (const recipientReason of ['DRIVER_SELF', 'FLEET_MANAGER'] as const) {
        assert.throws(
          () => buildExpiryReminderContent(make({ documentKind, recipientReason })),
          RangeError,
        );
      }
    }
    assert.throws(
      () =>
        buildExpiryReminderContent(
          make({ documentKind: 'IMT_LICENCE', recipientReason: 'DRIVER_SELF' }),
        ),
      RangeError,
    );
  });

  console.log('\nDriver licence audience and privacy');

  await test('a Driver is addressed directly; a Fleet Manager or owner is told about "a driver" with no personal data', () => {
    const self = buildExpiryReminderContent(make({ recipientReason: 'DRIVER_SELF' }));
    assert.match(self.paragraphs[0], /^Your Driving Licence expires/);
    for (const recipientReason of ['FLEET_MANAGER', 'OPERATOR_OWNER'] as const) {
      const fleet = buildExpiryReminderContent(make({ recipientReason }));
      assert.match(fleet.paragraphs[0], /driver associated with your operation/);
      assert.match(fleet.subject, /^A driver's Driving Licence expires/);
      const pt = buildExpiryReminderContent(make({ recipientReason, language: 'PT' }));
      assert.match(pt.paragraphs[0], /motorista associado à sua operação/);
    }
  });

  await test('the content takes no personal input and the push data carries only kind, date and milestone', () => {
    assert.deepEqual(Object.keys(make({})).sort(), [
      'documentKind',
      'expiryLocalDate',
      'language',
      'milestone',
      'recipientReason',
    ]);
    assert.deepEqual(
      buildExpiryReminderPushData(make({ documentKind: 'IMT_LICENCE', milestone: 7 })),
      {
        type: 'EXPIRY_REMINDER',
        documentKind: 'IMT_LICENCE',
        expiryDate: '2030-07-25',
        milestone: '7',
      },
    );
  });

  await test('no wording is shared by accident: EN and PT differ everywhere', () => {
    for (const pair of POLICY_PAIRS) {
      const en = buildExpiryReminderContent(make({ ...pair, language: 'EN' }));
      const pt = buildExpiryReminderContent(make({ ...pair, language: 'PT' }));
      assert.notEqual(en.subject, pt.subject);
      assert.notEqual(en.heading, pt.heading);
      assert.notEqual(en.push.body, pt.push.body);
    }
  });

  console.log('\nEmail HTML');

  await test('renders through the shared layout in EN and PT with the right lang, label and date', async () => {
    for (const pair of POLICY_PAIRS) {
      for (const language of ['EN', 'PT'] as const) {
        const content = buildExpiryReminderContent(make({ ...pair, language }));
        const html = await renderExpiryReminderEmailHtml(content);
        assert.match(html, language === 'PT' ? /<html lang="pt-PT">/ : /<html lang="en">/);
        assert.match(html, /DELI<span class="logo-accent">GO<\/span>/); // the existing layout
        assert.ok(
          html.includes(`<title>${content.subject.replace(/'/g, '&#39;')}</title>`),
          'subject in <title>',
        );
        assert.ok(html.includes(content.documentLabel.replace(/'/g, '&#39;')));
        assert.ok(html.includes(content.expiryDateText));
        assert.ok(html.includes(language === 'PT' ? 'Data de expiração' : 'Expiry date'));
        for (const paragraph of content.paragraphs) {
          assert.ok(
            html.includes(paragraph.replace(/'/g, '&#39;').replace(/"/g, '&#34;')),
            paragraph,
          );
        }
      }
    }
  });

  await test('Operator email HTML carries the Contact Support instruction and no renewal-upload instruction', async () => {
    const html = await renderExpiryReminderEmailHtml(
      buildExpiryReminderContent(
        make({ documentKind: 'IBAN_PROOF', recipientReason: 'OPERATOR_OWNER' }),
      ),
    );
    assert.match(html, /contact Deligo Support/);
    assert.doesNotMatch(html, /upload|<a\s|href=|<form|<button/i);
    const pt = await renderExpiryReminderEmailHtml(
      buildExpiryReminderContent(
        make({ documentKind: 'IMT_LICENCE', recipientReason: 'FLEET_MANAGER', language: 'PT' }),
      ),
    );
    assert.match(pt, /contacte o Suporte da Deligo/);
    assert.doesNotMatch(pt, /carregar|<a\s|href=/i);
  });

  await test('every interpolated value is HTML-escaped (no markup or script injection)', async () => {
    const hostile = `<script>alert(1)</script> "q" 'a' & <img src=x onerror=alert(1)>`;
    const html = await renderExpiryReminderEmailHtml({
      language: 'EN',
      subject: hostile,
      heading: hostile,
      documentLabel: hostile,
      expiryDateText: hostile,
      paragraphs: [hostile, hostile],
    });
    assert.doesNotMatch(html, /<script>alert|<img src=x/);
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(html.includes('&amp;'));
    assert.ok(!html.includes('"q"'), 'quotes escaped');
  });

  await test('the plain-text version has the same content, no markup', () => {
    const content = buildExpiryReminderContent(
      make({ documentKind: 'COMPANY_REGISTRATION_CERTIFICATE', recipientReason: 'OPERATOR_OWNER' }),
    );
    assert.doesNotMatch(content.text, /<|>/);
    assert.ok(content.text.startsWith(content.heading));
    for (const paragraph of content.paragraphs) assert.ok(content.text.includes(paragraph));
  });

  await test('an unknown milestone value is never invented: the type is the approved set', () => {
    assert.deepEqual([...EXPIRY_REMINDER_MILESTONES], [0, 1, 7, 15, 30]);
  });
};

main()
  .catch((error) => {
    failures.push('fatal');
    console.error(error);
  })
  .finally(() => {
    console.log(`\n${passed} passed, ${failures.length} failed`);
    if (failures.length) {
      console.error(`Failed: ${failures.join(', ')}`);
      process.exit(1);
    }
  });
