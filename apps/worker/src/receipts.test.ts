import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { createPgPool } from '@tableflow/db';
import { InMemoryEmailProvider } from '@tableflow/email';
import { processQueuedReceipts } from './receipts.js';

type WorkerPool = ReturnType<typeof createPgPool>;

function encryptTestEmail(email: string, b64Key: string): string {
  const key = Buffer.from(b64Key, 'base64').subarray(0, 32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(email, 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}

describe('worker receipt dispatcher & retry backoff', () => {
  it('sends queued HTML+PDF receipts and handles transient failures with exponential backoff up to max attempts', async () => {
    const keyB64 = Buffer.alloc(32, 9).toString('base64');
    const encEmail = encryptTestEmail('guest@spiceco.local', keyB64);

    let currentStatus = 'queued';
    let currentAttempts = 7;

    const fakeClient = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM receipts') && sql.includes("status = 'queued'")) {
          return {
            rows: [
              {
                id: '019372a1-0000-7000-8000-000000000901',
                tenant_id: '019372a1-0000-7000-8000-000000000001',
                venue_id: '019372a1-0000-7000-8000-000000000010',
                session_id: '019372a1-0000-7000-8000-000000000401',
                payment_id: '019372a1-0000-7000-8000-000000000801',
                email_enc: encEmail,
                attempts: currentAttempts,
              },
            ],
          };
        }
        if (sql.includes('FROM receipts r')) {
          return {
            rows: [
              {
                id: '019372a1-0000-7000-8000-000000000901',
                receipt_number: 'RCP-20261128-TEST01',
                locale: 'en',
                status: currentStatus,
                created_at: new Date('2026-11-28T12:00:00Z'),
                sent_at: null,
                session_id: '019372a1-0000-7000-8000-000000000401',
                venue_name: 'Spice & Co.',
                venue_address: '14 MG Marg',
                tax_ids: { gstin: '09AABCS1429B1Z5' },
                receipt_footer: 'Thank you',
                currency: 'INR',
                timezone: 'Asia/Kolkata',
                google_place_id: null,
                table_code: 'T01',
                table_label: 'Table 1',
                bill_id: '019372a1-0000-7000-8000-000000000701',
                subtotal_minor: '10000',
                discount_minor: '0',
                service_charge_minor: '0',
                tax_minor: '500',
                tip_minor: '0',
                rounding_minor: '0',
                total_minor: '10500',
                paid_minor: '10500',
              },
            ],
          };
        }
        if (sql.includes('FROM bill_lines')) {
          return {
            rows: [{ description: 'Paneer Tikka', qty: 1, amount_minor: '10000', tax_minor: '500' }],
          };
        }
        if (sql.includes('FROM payments')) {
          return { rows: [] };
        }
        if (sql.includes('UPDATE receipts') && sql.includes('SET attempts')) {
          currentAttempts = Number(params?.[1] ?? 0);
          currentStatus = typeof params?.[3] === 'string' ? params[3] : 'queued';
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('UPDATE receipts') && sql.includes("status = 'sent'")) {
          currentStatus = 'sent';
          return { rows: [], rowCount: 1 };
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };

    const fakePool = {
      connect: vi.fn(async () => fakeClient),
    } as unknown as WorkerPool;

    const provider = new InMemoryEmailProvider();
    provider.failNextSend();

    // Attempt 8 fails -> marks receipt failed permanently with exponential backoff
    const failRun = await processQueuedReceipts(fakePool, {
      dataEncryptionKey: keyB64,
      tokenSecret: 'test-token-secret-32-chars-12345',
      guestPublicUrl: 'http://localhost:3000',
      emailProvider: provider,
      maxAttempts: 8,
    });
    expect(failRun.failed).toBe(1);
    expect(currentStatus).toBe('failed');
    expect(currentAttempts).toBe(8);

    // Retry success delivers HTML + %PDF-1.4 attachment and sets status = 'sent'
    currentStatus = 'queued';
    currentAttempts = 0;
    const okRun = await processQueuedReceipts(fakePool, {
      dataEncryptionKey: keyB64,
      tokenSecret: 'test-token-secret-32-chars-12345',
      guestPublicUrl: 'http://localhost:3000',
      emailProvider: provider,
    });
    expect(okRun.sent).toBe(1);
    expect(currentStatus).toBe('sent');
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]?.attachments?.[0]?.contentType).toBe('application/pdf');
  });

  it('handles missing receipts, null bill_id, Hindi locale with captured payments, and non-exhausted retry backoff', async () => {
    const keyB64 = Buffer.alloc(32, 9).toString('base64');
    const encEmail = encryptTestEmail('hi@spiceco.local', keyB64);
    let mode: 'missing' | 'hi_with_payments' | 'null_bill' = 'hi_with_payments';
    let lastStatus = 'queued';

    const client = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM receipts') && sql.includes("status = 'queued'")) {
          return {
            rows: [
              {
                id: '019372a1-0000-7000-8000-000000000902',
                tenant_id: '019372a1-0000-7000-8000-000000000001',
                venue_id: '019372a1-0000-7000-8000-000000000010',
                session_id: '019372a1-0000-7000-8000-000000000402',
                payment_id: null,
                email_enc: encEmail,
                attempts: 0,
              },
            ],
          };
        }
        if (sql.includes('FROM receipts r')) {
          if (mode === 'missing') {
            return { rows: [] };
          }
          return {
            rows: [
              {
                id: '019372a1-0000-7000-8000-000000000902',
                receipt_number: 'RCP-HI-01',
                locale: 'hi',
                status: 'queued',
                created_at: new Date('2026-11-28T12:00:00Z'),
                sent_at: mode === 'null_bill' ? new Date('2026-11-28T12:05:00Z') : null,
                session_id: '019372a1-0000-7000-8000-000000000402',
                venue_name: 'Spice & Co.',
                venue_address: null,
                tax_ids: null,
                receipt_footer: null,
                currency: 'INR',
                timezone: 'Asia/Kolkata',
                google_place_id: 'ChIJTest',
                table_code: 'T02',
                table_label: 'Table 2',
                bill_id: mode === 'null_bill' ? null : '019372a1-0000-7000-8000-000000000702',
                subtotal_minor: null,
                discount_minor: null,
                service_charge_minor: null,
                tax_minor: null,
                tip_minor: null,
                rounding_minor: null,
                total_minor: null,
                paid_minor: null,
              },
            ],
          };
        }
        if (sql.includes('FROM bill_lines')) {
          return { rows: [] };
        }
        if (sql.includes('FROM payments')) {
          return {
            rows: [
              { method: 'cash', amount_minor: '5000', tip_minor: '500', captured_at: null },
            ],
          };
        }
        if (sql.includes('UPDATE receipts') && sql.includes('SET attempts')) {
          lastStatus = typeof params?.[3] === 'string' ? params[3] : 'queued';
          return { rows: [] };
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    const pool = { connect: vi.fn(async () => client) } as unknown as WorkerPool;

    // Non-Error string rejection -> retried: 1 (not failed)
    const throwingProvider = new InMemoryEmailProvider();
    throwingProvider.send = vi
      .fn()
      .mockRejectedValueOnce('string-failure') as unknown as typeof throwingProvider.send;
    const retryRes = await processQueuedReceipts(pool, {
      dataEncryptionKey: keyB64,
      tokenSecret: 'test-token-secret-32-chars-12345',
      guestPublicUrl: 'http://localhost:3000/',
      emailProvider: throwingProvider,
    });
    expect(retryRes.retried).toBe(1);
    expect(lastStatus).toBe('queued');

    // Null bill_id branch
    mode = 'null_bill';
    const provider2 = new InMemoryEmailProvider();
    const okNullBill = await processQueuedReceipts(pool, {
      dataEncryptionKey: keyB64,
      tokenSecret: 'test-token-secret-32-chars-12345',
      guestPublicUrl: 'http://localhost:3000',
      emailProvider: provider2,
    });
    expect(okNullBill.sent).toBe(1);

    // Missing receipt branch
    mode = 'missing';
    const emptyRun = await processQueuedReceipts(pool, {
      dataEncryptionKey: keyB64,
      tokenSecret: 'test-token-secret-32-chars-12345',
      guestPublicUrl: 'http://localhost:3000',
      emailProvider: provider2,
    });
    expect(emptyRun.processed).toBe(0);
  });
});
