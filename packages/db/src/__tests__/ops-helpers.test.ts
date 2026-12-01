import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkBootstrapPasswordNotPwned,
  generateId,
  normalizeVenueSlug,
  parseCliArgs,
  validateBootstrapInput,
} from '../ops-helpers.js';

describe('@tableflow/db production ops helpers', () => {
  it('parses CLI flags and validates bootstrap owner/tenant inputs strictly', () => {
    const args = parseCliArgs([
      '--email',
      'Owner@Bistro.example',
      '--password',
      'StrongPassphrase#2026',
      '--tenant-name',
      'Bistro Group',
      '--venue-name',
      'Bistro Downtown!',
      '--currency',
      'inr',
      '--country',
      'in',
      '--timezone',
      'Asia/Kolkata',
    ]);

    const parsed = validateBootstrapInput(args, {});
    expect(parsed.email).toBe('owner@bistro.example');
    expect(parsed.venueSlug).toBe('bistro-downtown');
    expect(parsed.currency).toBe('INR');
    expect(parsed.country).toBe('IN');
    expect(parsed.forceResetPassword).toBe(false);
    expect(generateId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('rejects weak passwords, invalid emails, and breached HIBP hashes', async () => {
    expect(() =>
      validateBootstrapInput({ email: 'bad', password: 'short', 'tenant-name': 'Co' }, {}),
    ).toThrow(/email/i);
    expect(() =>
      validateBootstrapInput(
        { email: 'ok@co.test', password: 'short', 'tenant-name': 'Co' },
        {},
      ),
    ).toThrow(/12 characters/);

    expect(normalizeVenueSlug('  Cafe & Grill #1  ')).toBe('cafe-grill-1');

    const breached = 'Password12345!';
    const suffix = createHash('sha1').update(breached).digest('hex').toUpperCase().slice(5);
    await expect(
      checkBootstrapPasswordNotPwned(breached, true, (async () =>
        new Response(`${suffix}:99\r\n`, { status: 200 })) as unknown as typeof fetch),
    ).rejects.toThrow(/breaches/i);
  });
});
