import nodemailer from 'nodemailer';
import { uuidv7 } from '@tableflow/shared';

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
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

  async send(message: EmailMessage): Promise<EmailSendResult> {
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
