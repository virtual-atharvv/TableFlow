import nodemailer from 'nodemailer';
import { AppError, ErrorCode, uuidv7 } from '@tableflow/shared';

export interface EmailAttachment {
  readonly filename: string;
  readonly contentType: string;
  readonly content: Buffer | string;
}

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly attachments?: readonly EmailAttachment[] | undefined;
}

export interface EmailSendResult {
  readonly providerMessageId: string;
}

export interface EmailProvider {
  readonly name: 'mailpit' | 'resend' | 'postmark' | 'memory';
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export class InMemoryEmailProvider implements EmailProvider {
  readonly name = 'memory' as const;
  readonly sent: EmailMessage[] = [];
  private shouldFailNext = false;

  failNextSend(): void {
    this.shouldFailNext = true;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (this.shouldFailNext) {
      this.shouldFailNext = false;
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Simulated transient SMTP failure',
      });
    }
    this.sent.push(message);
    return { providerMessageId: `mem_${uuidv7()}` };
  }
}

interface MailTransportLike {
  sendMail(mailOptions: {
    from: string;
    to: string;
    subject: string;
    html: string;
    text: string;
    attachments?: Array<{
      filename: string;
      contentType: string;
      content: Buffer | string;
    }>;
  }): Promise<unknown>;
}

export class SmtpEmailProvider implements EmailProvider {
  readonly name = 'mailpit' as const;
  private readonly transporter: MailTransportLike;

  constructor(
    private readonly from: string,
    host: string,
    port: number,
  ) {
    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: false,
    });
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const info = await this.transporter.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text,
      ...(message.attachments !== undefined
        ? {
            attachments: message.attachments.map((a) => ({
              filename: a.filename,
              contentType: a.contentType,
              content: a.content,
            })),
          }
        : {}),
    });
    const messageId =
      typeof info === 'object' &&
      info !== null &&
      'messageId' in info &&
      typeof info.messageId === 'string'
        ? info.messageId
        : uuidv7();
    return { providerMessageId: messageId };
  }
}

export class ResendEmailProvider implements EmailProvider {
  readonly name = 'resend' as const;

  constructor(
    private readonly from: string,
    private readonly apiKey: string,
  ) {}

  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (this.apiKey.length === 0) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 503,
        message: 'Resend API key is not configured',
      });
    }
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(message.attachments !== undefined
          ? {
              attachments: message.attachments.map((a) => ({
                filename: a.filename,
                content: Buffer.isBuffer(a.content)
                  ? a.content.toString('base64')
                  : Buffer.from(a.content, 'utf8').toString('base64'),
              })),
            }
          : {}),
      }),
    });
    const json = (await res.json()) as { id?: string; message?: string };
    if (!res.ok || json.id === undefined) {
      throw new AppError({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        httpStatus: 502,
        message: json.message ?? 'Resend API delivery failed',
      });
    }
    return { providerMessageId: json.id };
  }
}

export function createEmailProvider(config: {
  readonly provider: 'mailpit' | 'resend' | 'postmark' | 'memory';
  readonly from: string;
  readonly smtpHost: string;
  readonly smtpPort: number;
  readonly resendApiKey?: string | undefined;
}): EmailProvider {
  if (config.provider === 'memory') {
    return new InMemoryEmailProvider();
  }
  if (config.provider === 'resend') {
    return new ResendEmailProvider(config.from, config.resendApiKey ?? '');
  }
  return new SmtpEmailProvider(config.from, config.smtpHost, config.smtpPort);
}

export * from './receipt.js';
export * from './token.js';
