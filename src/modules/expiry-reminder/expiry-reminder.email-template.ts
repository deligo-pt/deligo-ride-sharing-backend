/**
 * Part 11, Step 5.5: renders an expiry reminder's email HTML from its content.
 *
 * Follows the existing EJS conventions (a per-message template wrapped by `layout.ejs`, the
 * language passed as `preferredLanguage`, the same templates-directory lookup as EmailService) but
 * does not import EmailService: that module opens an SMTP transport and reads config when loaded.
 * The wording lives in expiry-reminder.content.ts; the only file added to the templates folder is
 * `expiry-reminder.ejs`, and the existing templates are untouched. Every value is interpolated with
 * `<%= %>`, which HTML-escapes it. `footerYear` pins the layout's copyright year, so that a retry
 * in a new year renders the same HTML under the same idempotency key.
 */
import ejs from 'ejs';
import fs from 'fs';
import path from 'path';
import type { ExpiryReminderContent } from './expiry-reminder.content';

const TEMPLATE = 'expiry-reminder.ejs';
const LAYOUT = 'layout.ejs';

const resolveTemplatesDir = (): string => {
  const candidates = [
    path.join(__dirname, '../../templates/emails'),
    path.join(process.cwd(), 'src/templates/emails'),
    path.join(process.cwd(), 'dist/templates/emails'),
  ];
  return (
    candidates.find((dir) => fs.existsSync(path.join(dir, TEMPLATE))) ??
    path.join(process.cwd(), 'src/templates/emails')
  );
};

export const renderExpiryReminderEmailHtml = async (
  content: Pick<
    ExpiryReminderContent,
    'language' | 'subject' | 'heading' | 'documentLabel' | 'expiryDateText' | 'paragraphs'
  >,
  footerYear?: number,
): Promise<string> => {
  const dir = resolveTemplatesDir();
  const templatePath = path.join(dir, TEMPLATE);
  const layoutPath = path.join(dir, LAYOUT);

  const data = {
    preferredLanguage: content.language,
    heading: content.heading,
    documentLabel: content.documentLabel,
    expiryDateText: content.expiryDateText,
    paragraphs: content.paragraphs,
  };

  const inner = ejs.render(await fs.promises.readFile(templatePath, 'utf-8'), data, {
    filename: templatePath,
  });
  return ejs.render(
    await fs.promises.readFile(layoutPath, 'utf-8'),
    { ...data, body: inner, subject: content.subject, footerYear },
    { filename: layoutPath },
  );
};
