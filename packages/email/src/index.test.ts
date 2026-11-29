import { describe, expect, it } from 'vitest';
import {
  createEmailProvider,
  decryptAesGcmField,
  type InMemoryEmailProvider,
  ResendEmailProvider,
  signReceiptToken,
  SmtpEmailProvider,
  verifyReceiptToken,
} from './index.js';

describe('EmailProvider & Receipt Tokens', () => {
  it('captures messages in InMemoryEmailProvider and simulates transient failure', async () => {
    const provider = createEmailProvider({
      provider: 'memory',
      from: 'noreply@spiceco.local',
      smtpHost: '127.0.0.1',
      smtpPort: 1025,
    }) as InMemoryEmailProvider;

    provider.failNextSend();
    await expect(
      provider.send({
        to: 'guest@example.com',
        subject: 'Fail',
        html: '<p>x</p>',
        text: 'x',
      }),
    ).rejects.toThrow(/Simulated transient SMTP failure/);

    const res = await provider.send({
      to: 'guest@example.com',
      subject: 'Your receipt',
      html: '<p>Thank you</p>',
      text: 'Thank you',
    });
    expect(res.providerMessageId).toMatch(/^mem_/);
    expect(provider.sent).toHaveLength(1);
  });

  it('handles ResendEmailProvider config guards and HTTP responses + SmtpEmailProvider instantiation', async () => {
    const unconfigured = createEmailProvider({
      provider: 'resend',
      from: 'noreply@spiceco.local',
      smtpHost: '127.0.0.1',
      smtpPort: 1025,
    });
    await expect(
      unconfigured.send({ to: 'a@b.com', subject: 'hi', html: '<p>hi</p>', text: 'hi' }),
    ).rejects.toThrow(/Resend API key/);

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () => new Response(JSON.stringify({ id: 're_msg_1' }), { status: 200 })) as typeof fetch;
      const ok = await new ResendEmailProvider('noreply@spiceco.local', 're_key').send({
        to: 'a@b.com',
        subject: 'Receipt',
        html: '<p>hi</p>',
        text: 'hi',
        attachments: [{ filename: 'r.pdf', contentType: 'application/pdf', content: Buffer.from('pdf') }],
      });
      expect(ok.providerMessageId).toBe('re_msg_1');

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ message: 'Rate limited' }), { status: 429 })) as typeof fetch;
      await expect(
        new ResendEmailProvider('noreply@spiceco.local', 're_key').send({
          to: 'a@b.com',
          subject: 'Receipt',
          html: '<p>hi</p>',
          text: 'hi',
        }),
      ).rejects.toThrow(/Rate limited/);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const smtp = createEmailProvider({
      provider: 'mailpit',
      from: 'noreply@spiceco.local',
      smtpHost: '127.0.0.1',
      smtpPort: 1025,
    });
    expect(smtp).toBeInstanceOf(SmtpEmailProvider);
  });

  it('validates receipt tokens and AES-GCM payload format strictly', () => {
    const receiptId = '019372a1-0000-7000-8000-000000000123';
    const secret = 'receipt-test-secret-min-32-chars-ok!';
    const now = 1_764_320_000_000;
    const tok = signReceiptToken(receiptId, secret, 90, now);
    expect(verifyReceiptToken(tok, secret, now + 1000)).toBe(receiptId);

    expect(() => verifyReceiptToken('bad-token', secret, now)).toThrow(/invalid or expired/);
    expect(() => verifyReceiptToken(`${tok.slice(0, -2)}zz`, secret, now)).toThrow(/invalid or expired/);
    expect(() => verifyReceiptToken(tok, secret, now + 91 * 86_400_000)).toThrow(/expired/);
    expect(() => decryptAesGcmField('bad', Buffer.alloc(32, 1).toString('base64'))).toThrow(/Malformed encrypted field/);
  });
});
