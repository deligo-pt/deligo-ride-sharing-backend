import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import ejs from 'ejs';
import path from 'path';
import fs from 'fs';
import { config } from '../config';
import { redactContacts } from './redact';

export interface SendEmailOptions<T = Record<string, unknown>> {
  to: string;
  subject: string;
  template: string;
  data: T;
}

export interface EmailResult {
  success: boolean;
  messageId?: string;
  error?: string;
}

function resolveTemplatesDir(): string {
  const possiblePaths = [
    path.join(__dirname, '../templates/emails'),
    path.join(process.cwd(), 'src/templates/emails'),
    path.join(process.cwd(), 'dist/templates/emails'),
  ];

  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      return p;
    }
  }

  return path.join(process.cwd(), 'src/templates/emails');
}

class EmailService {
  private transporter: Transporter;
  private templatesDir: string;

  constructor() {
    this.templatesDir = resolveTemplatesDir();

    this.transporter = nodemailer.createTransport({
      pool: true,
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: {
        user: config.smtp.user,
        pass: config.smtp.pass,
      },
      maxConnections: 5,
      maxMessages: 100,
    });

    if (!config.isTest && config.smtp.user && config.smtp.pass) {
      this.transporter.verify((error) => {
        if (!error) {
          console.info('✅ [EmailService] SMTP Transporter ready');
        } else if (config.isDevelopment) {
          // One line: placeholder credentials are normal locally, and a failed send still logs.
          const code = (error as NodeJS.ErrnoException).code ?? 'unknown error';
          console.info(
            `ℹ️ [EmailService] SMTP check failed (${code}): emails will not send. Fix SMTP_*, or leave SMTP_USER and SMTP_PASS empty to print emails here.`,
          );
        } else {
          console.warn('⚠️ [EmailService] SMTP verification warning:', error.message);
        }
      });
    }
  }

  private getTemplatesDir(): string {
    if (!fs.existsSync(this.templatesDir)) {
      this.templatesDir = resolveTemplatesDir();
    }
    return this.templatesDir;
  }

  public async renderTemplate<T extends Record<string, unknown>>(
    templateName: string,
    data: T,
    subject: string,
  ): Promise<string> {
    const activeTemplatesDir = this.getTemplatesDir();
    const templateFileName = templateName.endsWith('.ejs') ? templateName : `${templateName}.ejs`;
    const templatePath = path.join(activeTemplatesDir, templateFileName);
    const layoutPath = path.join(activeTemplatesDir, 'layout.ejs');

    if (!fs.existsSync(templatePath)) {
      throw new Error(`Email template not found: ${templatePath}`);
    }

    const templateContent = await fs.promises.readFile(templatePath, 'utf-8');
    const innerHtml = ejs.render(templateContent, data, { filename: templatePath });

    if (fs.existsSync(layoutPath)) {
      const layoutContent = await fs.promises.readFile(layoutPath, 'utf-8');
      return ejs.render(
        layoutContent,
        { ...data, body: innerHtml, subject },
        { filename: layoutPath },
      );
    }

    return innerHtml;
  }

  public async sendEmail<T extends Record<string, unknown>>(
    options: SendEmailOptions<T>,
  ): Promise<EmailResult> {
    try {
      const html = await this.renderTemplate(options.template, options.data, options.subject);

      const fromAddress = config.email.fromAddress || 'noreply@deligo.com';
      const fromName = config.email.fromName || 'Deligo Ride';
      const from = `"${fromName}" <${fromAddress}>`;

      if (!config.smtp.user || !config.smtp.pass) {
        // Template data holds sign-in codes and invite links, so only an explicit development
        // server may print it. Anywhere else, an unconfigured mailer is a delivery failure.
        if (!config.isExplicitDevelopment) {
          console.error(`[EmailService] ❌ SMTP is not configured [template=${options.template}]`);
          return { success: false, error: 'Email service is not configured' };
        }

        console.info(
          `[EmailService DEV FALLBACK] → To: ${options.to} | Subject: ${options.subject}`,
        );
        console.info(
          `[EmailService DEV Content preview]: Template: ${options.template}, Data:`,
          options.data,
        );
        return { success: true, messageId: 'dev-mock-id' };
      }

      const info = await this.transporter.sendMail({
        from,
        to: options.to,
        subject: options.subject,
        html,
      });

      return { success: true, messageId: info.messageId };
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      console.error(
        `[EmailService] ❌ Failed to send email [template=${options.template}]:`,
        redactContacts(errorMessage),
      );
      return { success: false, error: errorMessage };
    }
  }
}

export const emailService = new EmailService();

export async function sendEmail<T extends Record<string, unknown>>(
  options: SendEmailOptions<T>,
): Promise<EmailResult> {
  return emailService.sendEmail(options);
}
