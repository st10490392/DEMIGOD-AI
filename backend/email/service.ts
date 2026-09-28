import type { AppConfig } from '../config';
import { AppError } from '../errors';
import type { Logger } from '../logger';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

/** Outbound email. Implementations throw EMAIL_NOT_CONFIGURED rather than silently dropping mail. */
export interface EmailSender {
  readonly id: string;
  readonly configured: boolean;
  send(message: EmailMessage): Promise<void>;
}

export class NotConfiguredEmailSender implements EmailSender {
  readonly id = 'none';
  readonly configured = false;
  async send(): Promise<void> {
    throw new AppError('EMAIL_NOT_CONFIGURED', 'Email is not configured on this server. Contact CodePhantom Technologies support.');
  }
}

/** DEVELOPMENT ONLY: writes emails (including one-time links) to the server log. Refused in production by config. */
export class LogEmailSender implements EmailSender {
  readonly id = 'log';
  readonly configured = true;
  readonly outbox: EmailMessage[] = [];
  constructor(private readonly logger: Logger) {}
  async send(message: EmailMessage): Promise<void> {
    this.outbox.push(message);
    process.stdout.write(`\n--- DEMIGOD DEV EMAIL to ${message.to} ---\nSubject: ${message.subject}\n\n${message.text}\n--- END EMAIL ---\n`);
    this.logger.info('email.logged', { to: message.to, subject: message.subject });
  }
}

type Transport = { sendMail(m: { from: string; to: string; subject: string; text: string }): Promise<unknown> };

export class SmtpEmailSender implements EmailSender {
  readonly id = 'smtp';
  readonly configured = true;
  private transport: Promise<Transport>;

  constructor(
    private readonly config: AppConfig,
    private readonly logger: Logger,
  ) {
    this.transport = import('nodemailer').then((nm) =>
      nm.default.createTransport({
        host: config.SMTP_HOST,
        port: config.SMTP_PORT,
        secure: config.SMTP_SECURE,
        auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD } : undefined,
      }),
    );
  }

  async send(message: EmailMessage): Promise<void> {
    try {
      await (await this.transport).sendMail({ from: this.config.EMAIL_FROM, ...message });
    } catch (e) {
      this.logger.error('email.send_failed', { error: (e as Error).message });
      throw new AppError('SERVICE_UNAVAILABLE', 'Email could not be sent. Try again later.');
    }
  }
}

export function createEmailSender(config: AppConfig, logger: Logger): EmailSender {
  if (config.EMAIL_PROVIDER === 'smtp') return new SmtpEmailSender(config, logger);
  if (config.EMAIL_PROVIDER === 'log') return new LogEmailSender(logger);
  return new NotConfiguredEmailSender();
}
