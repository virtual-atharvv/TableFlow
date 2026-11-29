import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PublicReceiptView } from '@tableflow/shared';
import {
  decryptAesGcmField,
  generateReceiptPdfBuffer,
  InMemoryEmailProvider,
  renderReceiptEmail,
  signReceiptToken,
  verifyReceiptToken,
} from './index.js';

function makeSampleReceipt(locale: 'en' | 'hi'): PublicReceiptView {
  return {
    receiptId: '019372a1-0000-7000-8000-000000000901',
    receiptNumber: 'RCP-20261128-AB12CD',
    venueName: 'Spice & Co. — Hazratganj',
    venueAddress: '14 Mahatma Gandhi Marg, Lucknow',
    taxIds: { gstin: '09AABCS1429B1Z5' },
    receiptFooter: 'Thank you for dining with us!',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    locale,
    tableCode: 'T01',
    tableLabel: 'Table 1',
    issuedAt: '2026-11-28T14:30:00.000Z',
    status: 'sent',
    subtotalMinor: 34500,
    discountMinor: 500,
    serviceChargeMinor: 0,
    taxMinor: 1700,
    tipMinor: 1000,
    roundingMinor: 0,
    totalMinor: 36700,
    paidMinor: 36700,
    lines: [
      {
        description: 'Smoked Paneer <Tikka>',
        qty: 1,
        amountMinor: 34500,
        taxMinor: 1700,
      },
    ],
    payments: [
      {
        method: 'upi',
        amountMinor: 35700,
        tipMinor: 1000,
        capturedAt: '2026-11-28T14:30:00.000Z',
      },
    ],
    googleReviewUrl: 'https://search.google.com/local/writereview?placeid=ChIJ_test_123',
  };
}

describe('Receipt Email & PDF Rendering', () => {
  it('renders localized EN & HI HTML, plain-text fallback, XSS-escaped items, and valid PDF buffer', async () => {
    const enRendered = renderReceiptEmail(makeSampleReceipt('en'), 'https://tableflow.local/r/tok1');
    expect(enRendered.subject).toContain('Your Receipt · Spice & Co.');
    expect(enRendered.html).toContain('color-scheme');
    expect(enRendered.html).toContain('Smoked Paneer &lt;Tikka&gt;');
    expect(enRendered.html).not.toContain('<Tikka>');
    expect(enRendered.html).toContain('GSTIN: 09AABCS1429B1Z5');
    expect(enRendered.text).toContain('Receipt #: RCP-20261128-AB12CD');
    expect(enRendered.text).toContain('View Online Receipt & Leave Feedback: https://tableflow.local/r/tok1');
    expect(enRendered.attachment.contentType).toBe('application/pdf');
    expect(enRendered.attachment.filename).toBe('receipt-RCP-20261128-AB12CD.pdf');

    const pdfStr = Buffer.isBuffer(enRendered.attachment.content)
      ? enRendered.attachment.content.toString('utf8')
      : enRendered.attachment.content;
    expect(pdfStr.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfStr.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(pdfStr).toContain('GSTIN: 09AABCS1429B1Z5');

    const hiRendered = renderReceiptEmail(makeSampleReceipt('hi'), 'https://tableflow.local/r/tok1');
    expect(hiRendered.subject).toContain('आपकी रसीद');
    expect(hiRendered.html).toContain('कुल राशि');
    expect(hiRendered.text).toContain('ऑनलाइन रसीद देखें और रेटिंग दें');

    const provider = new InMemoryEmailProvider();
    const sent = await provider.send({
      to: 'guest@example.com',
      subject: enRendered.subject,
      html: enRendered.html,
      text: enRendered.text,
      attachments: [enRendered.attachment],
    });
    expect(sent.providerMessageId).toMatch(/^mem_/);
    expect(provider.sent[0]?.attachments).toHaveLength(1);
    expect(generateReceiptPdfBuffer(makeSampleReceipt('en')).byteLength).toBeGreaterThan(200);
  });

  it('signs and verifies 90-day receipt tokens and decrypts AES-256-GCM fields safely', () => {
    const receiptId = '019372a1-0000-7000-8000-000000000901';
    const secret = 'test-receipt-hmac-secret-32-chars';
    const token = signReceiptToken(receiptId, secret, 90, 1_700_000_000_000);
    expect(verifyReceiptToken(token, secret, 1_700_000_100_000)).toBe(receiptId);
    expect(() => verifyReceiptToken(`${token}x`, secret, 1_700_000_100_000)).toThrow();
    expect(() => verifyReceiptToken(token, secret, 1_700_000_000_000 + 91 * 86_400_000)).toThrow();

    const key = Buffer.alloc(32, 7).toString('base64');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.alloc(32, 7), iv);
    const enc = Buffer.concat([cipher.update('diner@example.com', 'utf8'), cipher.final()]);
    const packed = `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
    expect(decryptAesGcmField(packed, key)).toBe('diner@example.com');
  });

  it('renders service charge, rounding, inclusive/zero-discount modes, and optional fields across EN & HI', () => {
    const base = makeSampleReceipt('en');
    const inclusiveEn: PublicReceiptView = {
      ...base,
      venueAddress: null,
      receiptFooter: null,
      discountMinor: 0,
      serviceChargeMinor: 1725,
      tipMinor: 0,
      roundingMinor: -25,
      totalMinor: 36200,
      paidMinor: 36200,
      googleReviewUrl: null,
    };

    const enOut = renderReceiptEmail(inclusiveEn, 'https://tableflow.local/r/tok2');
    expect(enOut.html).toContain('Service Charge');
    expect(enOut.html).toContain('Rounding');
    expect(enOut.html).not.toContain('Discount');
    expect(enOut.text).toContain('Service Charge');
    expect(enOut.text).not.toContain('Discount:');

    const hiOut = renderReceiptEmail({ ...inclusiveEn, locale: 'hi' }, 'https://tableflow.local/r/tok2');
    expect(hiOut.html).toContain('सेवा शुल्क');
    expect(hiOut.html).toContain('राउंडिंग');
    expect(hiOut.text).toContain('सेवा शुल्क');
    expect(hiOut.html).toMatchSnapshot();
    expect(enOut.html).toMatchSnapshot();
  });
});
