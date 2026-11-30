import { describe, expect, it, vi } from 'vitest';
import type { createPgPool } from '@tableflow/db';
import { InMemoryEmailProvider } from '@tableflow/email';
import { sendDailySummaryReports } from './reports.js';
import { runRetentionSweep } from './retention.js';

type WorkerPool = ReturnType<typeof createPgPool>;

describe('worker expiry/GDPR retention and daily summary report jobs', () => {
  it('expires idle open sessions, purges expired idempotency keys, and anonymizes 24-month inactive guest PII', async () => {
    const queries: string[] = [];
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('UPDATE table_sessions s')) {
          return {
            rowCount: 1,
            rows: [{ id: '019372a1-0000-7000-8000-000000000401', table_id: '019372a1-0000-7000-8000-000000000031' }],
          };
        }
        if (sql.includes('DELETE FROM idempotency_keys')) {
          return { rowCount: 3, rows: [] };
        }
        if (sql.includes('UPDATE guest_profiles')) {
          return { rowCount: 2, rows: [] };
        }
        if (sql.includes('UPDATE receipts')) {
          return { rowCount: 4, rows: [] };
        }
        return { rowCount: 1, rows: [] };
      }),
    };

    const fakePool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql: string) => {
          if (typeof sql === 'string' && /^(BEGIN|COMMIT|ROLLBACK|SELECT set_config)/.test(sql)) {
            return { rows: [] };
          }
          return fakeClient.query(sql);
        }),
        release: vi.fn(),
      })),
    } as unknown as WorkerPool;

    const stats = await runRetentionSweep(fakePool, {
      idleTimeoutHours: 24,
      anonymizeInactiveMonths: 24,
      now: new Date('2026-11-30T10:00:00.000Z'),
    });

    expect(stats).toEqual({
      expiredSessions: 1,
      purgedIdempotencyKeys: 3,
      anonymizedProfiles: 2,
      scrubbedReceiptEmails: 4,
    });
    expect(queries.some((q) => q.includes('UPDATE tables') && q.includes("status = 'free'"))).toBe(true);
    expect(queries.some((q) => q.includes('UPDATE guest_profiles') && q.includes('email_enc = NULL'))).toBe(true);
  });

  it('generates and sends daily operational summary emails to active managers and owners', async () => {
    const emailProvider = new InMemoryEmailProvider();
    let callCount = 0;

    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        callCount += 1;
        if (sql.includes('FROM venues')) {
          return {
            rows: [
              {
                id: '019372a1-0000-7000-8000-000000000010',
                tenant_id: '019372a1-0000-7000-8000-000000000001',
                name: 'Spice & Co.',
                currency: 'INR',
                timezone: 'Asia/Kolkata',
              },
            ],
          };
        }
        if (sql.includes('gross_sales_minor')) {
          return { rows: [{ orders_count: '18', gross_sales_minor: '420000' }] };
        }
        if (sql.includes('captured_minor')) {
          return { rows: [{ captured_minor: '395000', tip_minor: '25000' }] };
        }
        if (sql.includes('walkout_count')) {
          return { rows: [{ walkout_count: '1', walkout_minor: '12500' }] };
        }
        if (sql.includes('avg_rating')) {
          return { rows: [{ cnt: '6', avg_rating: '4.67' }] };
        }
        if (sql.includes('FROM memberships m')) {
          return {
            rows: [{ email: 'owner@spiceco.local' }, { email: 'manager@spiceco.local' }],
          };
        }
        return { rows: [] };
      }),
    };

    const fakePool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql: string) => {
          if (typeof sql === 'string' && /^(BEGIN|COMMIT|ROLLBACK|SELECT set_config)/.test(sql)) {
            return { rows: [] };
          }
          return fakeClient.query(sql);
        }),
        release: vi.fn(),
      })),
    } as unknown as WorkerPool;

    const stats = await sendDailySummaryReports(fakePool, {
      emailProvider,
      now: new Date('2026-11-30T23:55:00.000Z'),
    });

    expect(callCount).toBeGreaterThanOrEqual(6);
    expect(stats).toEqual({ venuesProcessed: 1, emailsSent: 2, failed: 0 });
    expect(emailProvider.sent).toHaveLength(2);
    expect(emailProvider.sent[0]?.subject).toContain('Daily Summary (2026-11-30)');
    expect(emailProvider.sent[0]?.text).toContain('Orders: 18');
    expect(emailProvider.sent[0]?.text).toContain('Walk-outs: 1');
  });

  it('covers empty retention sweeps, single-venue scope, zero recipients, null aggregates, and send failures', async () => {
    const emptyPool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql: string) => {
          if (typeof sql === 'string' && /^(BEGIN|COMMIT|ROLLBACK|SELECT set_config)/.test(sql)) {
            return { rows: [] };
          }
          return { rows: [] };
        }),
        release: vi.fn(),
      })),
    } as unknown as WorkerPool;

    const emptyStats = await runRetentionSweep(emptyPool);
    expect(emptyStats).toEqual({
      expiredSessions: 0,
      purgedIdempotencyKeys: 0,
      anonymizedProfiles: 0,
      scrubbedReceiptEmails: 0,
    });

    // Venue with zero active managers/owners
    const noRecipientsPool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql: string) => {
          if (typeof sql === 'string' && /^(BEGIN|COMMIT|ROLLBACK|SELECT set_config)/.test(sql)) {
            return { rows: [] };
          }
          if (sql.includes('FROM venues')) {
            return {
              rows: [
                {
                  id: '019372a1-0000-7000-8000-000000000010',
                  tenant_id: '019372a1-0000-7000-8000-000000000001',
                  name: 'Spice & Co.',
                  currency: 'INR',
                  timezone: 'Asia/Kolkata',
                },
              ],
            };
          }
          return { rows: [] };
        }),
        release: vi.fn(),
      })),
    } as unknown as WorkerPool;

    const failingProvider = {
      name: 'memory' as const,
      send: vi.fn(async () => {
        throw new Error('SMTP 550 mailbox unavailable');
      }),
    };

    const skippedRes = await sendDailySummaryReports(noRecipientsPool, {
      emailProvider: failingProvider,
      venueId: '019372a1-0000-7000-8000-000000000010',
      hours: 12,
    });
    expect(skippedRes).toEqual({ venuesProcessed: 1, emailsSent: 0, failed: 0 });

    // Venue with active recipient but failing email provider -> increments failed count safely
    const failSendPool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql: string) => {
          if (typeof sql === 'string' && /^(BEGIN|COMMIT|ROLLBACK|SELECT set_config)/.test(sql)) {
            return { rows: [] };
          }
          if (sql.includes('FROM venues')) {
            return {
              rows: [
                {
                  id: '019372a1-0000-7000-8000-000000000010',
                  tenant_id: '019372a1-0000-7000-8000-000000000001',
                  name: 'Spice & Co.',
                  currency: 'INR',
                  timezone: 'Asia/Kolkata',
                },
              ],
            };
          }
          if (sql.includes('FROM memberships m')) {
            return { rows: [{ email: 'owner@spiceco.local' }] };
          }
          return { rows: [] };
        }),
        release: vi.fn(),
      })),
    } as unknown as WorkerPool;

    const failRes = await sendDailySummaryReports(failSendPool, {
      emailProvider: failingProvider,
      venueId: '019372a1-0000-7000-8000-000000000010',
    });
    expect(failRes).toEqual({ venuesProcessed: 1, emailsSent: 0, failed: 1 });
  });
});
