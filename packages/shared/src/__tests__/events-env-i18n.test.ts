import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AdminDealPatchSchema,
  AdminItemPatchSchema,
  ApiEnvSchema,
  buildGoogleReviewUrl,
  CursorPaginationQuerySchema,
  DeviceEnrollRequestSchema,
  escapeHtml,
  EventEnvelopeSchema,
  formatVenueDateTime,
  HealthResponseSchema,
  LoginRequestSchema,
  parseEnv,
  parseRoom,
  PinLoginRequestSchema,
  pseudoLocalize,
  ReadyResponseSchema,
  resolveDirectDatabaseUrl,
  resolveTrustProxy,
  resolveWsTransports,
  SyncQuerySchema,
  TotpVerifyRequestSchema,
  translate,
  getLocaleDirection,
  listMessageKeys,
  uuidv7,
} from '../index.js';
import { formatMinorCurrency as formatMinorClient } from '../client.js';

describe('events, env, schemas, and i18n', () => {
  it('parses valid realtime rooms and rejects malformed ones', () => {
    const venueId = uuidv7();
    const stationId = uuidv7();
    const sessionId = uuidv7();
    const tableId = uuidv7();
    const gameId = uuidv7();

    expect(parseRoom(`venue:${venueId}:floor`)).toEqual({
      kind: 'venue_channel',
      venueId,
      channel: 'floor',
    });
    expect(parseRoom(`venue:${venueId}:orders`)).toEqual({
      kind: 'venue_channel',
      venueId,
      channel: 'orders',
    });
    expect(parseRoom(`venue:${venueId}:expo`)).toEqual({
      kind: 'venue_channel',
      venueId,
      channel: 'expo',
    });
    expect(parseRoom(`venue:${venueId}:menu`)).toEqual({
      kind: 'venue_channel',
      venueId,
      channel: 'menu',
    });
    expect(parseRoom(`venue:${venueId}:station:${stationId}`)).toEqual({
      kind: 'station',
      venueId,
      stationId,
    });
    expect(parseRoom(`session:${sessionId}`)).toEqual({ kind: 'session', sessionId });
    expect(parseRoom(`table:${tableId}`)).toEqual({ kind: 'table', tableId });
    expect(parseRoom(`game:${gameId}`)).toEqual({ kind: 'game', gameRoomId: gameId });
    expect(parseRoom('venue:bad:floor')).toBeNull();
  });

  it('validates event envelopes against typed payload schemas', () => {
    const venueId = uuidv7();
    const valid = EventEnvelopeSchema.safeParse({
      id: uuidv7(),
      seq: 1,
      room: `venue:${venueId}:orders`,
      ts: '2026-11-28T12:00:00.000Z',
      venueId,
      v: 1,
      type: 'order.submitted',
      payload: {
        orderId: uuidv7(),
        sessionId: uuidv7(),
        number: '#0001',
        roundNo: 1,
      },
    });
    expect(valid.success).toBe(true);

    const invalid = EventEnvelopeSchema.safeParse({
      id: uuidv7(),
      seq: 1,
      room: `venue:${venueId}:orders`,
      ts: '2026-11-28T12:00:00.000Z',
      venueId,
      v: 1,
      type: 'order.submitted',
      payload: { wrong: true },
    });
    expect(invalid.success).toBe(false);
  });

  it('validates auth and common API schemas', () => {
    expect(
      LoginRequestSchema.parse({ email: 'owner@spiceco.local', password: 'Password123!' }).email,
    ).toBe('owner@spiceco.local');
    expect(PinLoginRequestSchema.parse({ userId: uuidv7(), pin: '1234' }).pin).toBe('1234');
    expect(TotpVerifyRequestSchema.parse({ code: '123456' }).code).toBe('123456');
    expect(
      DeviceEnrollRequestSchema.parse({
        venueId: uuidv7(),
        kind: 'kds',
        name: 'Grill Screen',
      }).kind,
    ).toBe('kds');
    expect(CursorPaginationQuerySchema.parse({}).limit).toBe(25);
    expect(
      SyncQuerySchema.parse({ room: `session:${uuidv7()}` }).sinceSeq,
    ).toBe(0);
    expect(HealthResponseSchema.parse({ status: 'ok', ts: '2026-11-28T12:00:00.000Z' }).status).toBe(
      'ok',
    );
    expect(
      ReadyResponseSchema.parse({
        status: 'degraded',
        ts: '2026-11-28T12:00:00.000Z',
        checks: { postgres: 'up', redis: 'degraded' },
      }).checks.redis,
    ).toBe('degraded');
  });

  it('parses env variables and throws readable errors when missing', () => {
    const valid = parseEnv(ApiEnvSchema, {
      DATABASE_URL: 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      GUEST_SESSION_SECRET: 'c'.repeat(32),
      QR_KEY_ENCRYPTION_KEY: 'd'.repeat(32),
      DATA_ENCRYPTION_KEY: 'e'.repeat(32),
    });
    expect(valid.API_PORT).toBe(4000);
    expect(valid.ALLOW_DEGRADED_REDIS).toBe(false);

    expect(() => parseEnv(ApiEnvSchema, {})).toThrowError(/Invalid environment configuration/);
    expect(() => parseEnv(z.string().min(5), { not: 'a string' })).toThrowError(/<root>/);
    expect(buildGoogleReviewUrl('ChIJ_spice_co')).toContain('placeid=ChIJ_spice_co');
    expect(buildGoogleReviewUrl('   ')).toBeNull();
  });

  it('translates, formats dates in venue timezone, and pseudo-localizes', () => {
    expect(translate('en', 'guest.tableLabel', { table: 'T05' })).toBe('Table T05');
    expect(translate('hi', 'guest.tableLabel', { table: 'T05' })).toBe('टेबल T05');
    expect(translate('en', 'missing.key')).toBe('missing.key');
    expect(formatVenueDateTime('2026-11-28T12:00:00.000Z', 'en-IN', 'Asia/Kolkata')).toContain(
      '2026',
    );
    expect(formatVenueDateTime(new Date('2026-11-28T12:00:00.000Z'), 'en-IN', 'Asia/Kolkata')).toContain(
      '2026',
    );
    expect(pseudoLocalize('Order')).toBe('[!! Órdér !!]');
    expect(getLocaleDirection('ar-SA')).toBe('rtl');
    expect(getLocaleDirection('ur')).toBe('rtl');
    expect(getLocaleDirection('en')).toBe('ltr');
    expect(getLocaleDirection('hi')).toBe('ltr');

    for (const key of listMessageKeys()) {
      const enVal = translate('en', key);
      const hiVal = translate('hi', key);
      expect(enVal.length).toBeGreaterThan(0);
      expect(hiVal.length).toBeGreaterThan(0);
      expect(hiVal).not.toBe(key);
      expect(pseudoLocalize(enVal).length).toBeGreaterThan(enVal.length);
    }
    expect(() => formatMinorClient(12.34, 'INR')).toThrow(RangeError);
    expect(formatMinorClient(12500, 'INR')).toContain('125.00');
    expect(escapeHtml(`<a href="'x'">&</a>`)).toBe('&lt;a href=&quot;&#39;x&#39;&quot;&gt;&amp;&lt;/a&gt;');
    expect(AdminItemPatchSchema.parse({ basePriceMinor: 36000 })).toEqual({ basePriceMinor: 36000 });
    expect(AdminDealPatchSchema.parse({ name: 'Lunch Combo' })).toEqual({ name: 'Lunch Combo' });

    const baseProd = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://app@pooled:6432/tableflow',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      GUEST_SESSION_SECRET: 'c'.repeat(32),
      QR_KEY_ENCRYPTION_KEY: 'd'.repeat(32),
      DATA_ENCRYPTION_KEY: 'e'.repeat(32),
    };
    expect(() => parseEnv(ApiEnvSchema, baseProd)).toThrow(/DATABASE_URL_DIRECT/);
    const okProd = parseEnv(ApiEnvSchema, {
      ...baseProd,
      DATABASE_URL_DIRECT: 'postgresql://admin@direct:5432/tableflow',
    });
    expect(okProd.GUEST_URL_MODE).toBe('path');
    expect(resolveDirectDatabaseUrl(okProd)).toBe('postgresql://admin@direct:5432/tableflow');
    expect(() =>
      parseEnv(ApiEnvSchema, {
        ...baseProd,
        DATABASE_URL_DIRECT: 'postgresql://admin@direct:5432/tableflow',
        STRIPE_SECRET_KEY: 'sk_live_abc123',
      }),
    ).toThrow(/PAYMENTS_LIVE_ACK/);
    expect(
      parseEnv(ApiEnvSchema, {
        ...baseProd,
        DATABASE_URL_DIRECT: 'postgresql://admin@direct:5432/tableflow',
        STRIPE_SECRET_KEY: 'sk_live_abc123',
        PAYMENTS_LIVE_ACK: 'I_HAVE_RUN_A_TEST_PAYMENT',
      }).PAYMENTS_LIVE_ACK,
    ).toBe('I_HAVE_RUN_A_TEST_PAYMENT');
    expect(resolveWsTransports({ NODE_ENV: 'production', STICKY_SESSIONS: false })).toEqual([
      'websocket',
    ]);
    expect(resolveWsTransports({ NODE_ENV: 'production', STICKY_SESSIONS: true })).toEqual([
      'polling',
      'websocket',
    ]);
    expect(resolveTrustProxy('loopback')).toEqual(['127.0.0.1', '::1']);
    const oneHop = resolveTrustProxy('1');
    expect(typeof oneHop).toBe('function');
    if (typeof oneHop === 'function') {
      expect(oneHop('10.0.0.1', 1)).toBe(true);
      expect(oneHop('10.0.0.2', 2)).toBe(false);
    }
    expect(resolveTrustProxy('true')).toBe(true);
  });
});
