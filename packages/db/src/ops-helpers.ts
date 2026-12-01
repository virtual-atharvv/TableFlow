import { createHash, randomUUID } from 'node:crypto';

export interface BootstrapTenantInput {
  readonly email: string;
  readonly password: string;
  readonly ownerName: string;
  readonly tenantName: string;
  readonly venueSlug: string;
  readonly venueName: string;
  readonly currency: string;
  readonly timezone: string;
  readonly country: string;
  readonly forceResetPassword: boolean;
}

/** Generate a UUIDv7-ordered unique identifier without external deps. */
export function generateId(): string {
  const bytes = Buffer.from(randomUUID().replace(/-/g, ''), 'hex');
  const nowMs = BigInt(Date.now());
  bytes[0] = Number((nowMs >> 40n) & 0xffn);
  bytes[1] = Number((nowMs >> 32n) & 0xffn);
  bytes[2] = Number((nowMs >> 24n) & 0xffn);
  bytes[3] = Number((nowMs >> 16n) & 0xffn);
  bytes[4] = Number((nowMs >> 8n) & 0xffn);
  bytes[5] = Number(nowMs & 0xffn);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const h = bytes.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Normalize an arbitrary string into a URL-safe venue slug matching ^[a-z0-9-]+$. */
export function normalizeVenueSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/** Parse CLI flags of shape --key value or --flag into a key/value map. */
export function parseCliArgs(argv: readonly string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined || !token.startsWith('--')) {
      continue;
    }
    const eqIdx = token.indexOf('=');
    if (eqIdx > 2) {
      out[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

/** Validate operator-provided tenant + owner bootstrap inputs before touching DB. */
export function validateBootstrapInput(
  args: Record<string, string | boolean>,
  env: Record<string, string | undefined>,
  defaults: {
    readonly defaultTenantName?: string;
    readonly defaultVenueName?: string;
    readonly defaultVenueSlug?: string;
  } = {},
): BootstrapTenantInput {
  const str = (cliKey: string, envKey: string, fallback?: string): string => {
    const cliVal = args[cliKey];
    if (typeof cliVal === 'string' && cliVal.trim().length > 0) {
      return cliVal.trim();
    }
    const envVal = env[envKey];
    if (envVal !== undefined && envVal.trim().length > 0) {
      return envVal.trim();
    }
    return fallback ?? '';
  };

  const email = str('email', 'BOOTSTRAP_OWNER_EMAIL').toLowerCase();
  const password = str('password', 'BOOTSTRAP_OWNER_PASSWORD');
  const ownerName = str('name', 'BOOTSTRAP_OWNER_NAME', 'Venue Owner');
  const tenantName = str('tenant-name', 'BOOTSTRAP_TENANT_NAME', defaults.defaultTenantName);
  const venueName = str('venue-name', 'BOOTSTRAP_VENUE_NAME', defaults.defaultVenueName ?? tenantName);
  const rawSlug = str('venue-slug', 'BOOTSTRAP_VENUE_SLUG', defaults.defaultVenueSlug ?? venueName);
  const venueSlug = normalizeVenueSlug(rawSlug);
  const currency = str('currency', 'BOOTSTRAP_CURRENCY', 'USD').toUpperCase();
  const timezone = str('timezone', 'BOOTSTRAP_TIMEZONE', 'UTC');
  const country = str('country', 'BOOTSTRAP_COUNTRY', 'US').toUpperCase();
  const forceResetPassword =
    args['force-reset'] === true || env['BOOTSTRAP_FORCE_RESET'] === 'true';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Valid owner --email (or BOOTSTRAP_OWNER_EMAIL) is required.');
  }
  if (password.length < 12) {
    throw new Error('Owner --password (or BOOTSTRAP_OWNER_PASSWORD) must be at least 12 characters.');
  }
  if (tenantName.length < 2) {
    throw new Error('--tenant-name (or BOOTSTRAP_TENANT_NAME) must be at least 2 characters.');
  }
  if (venueSlug.length < 2) {
    throw new Error('--venue-slug (or BOOTSTRAP_VENUE_SLUG) must normalize to at least 2 characters.');
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error('--currency (or BOOTSTRAP_CURRENCY) must be a 3-letter ISO code (e.g. USD, INR, EUR).');
  }
  if (!/^[A-Z]{2}$/.test(country)) {
    throw new Error('--country (or BOOTSTRAP_COUNTRY) must be a 2-letter ISO code (e.g. US, IN, GB).');
  }

  return {
    email,
    password,
    ownerName,
    tenantName,
    venueSlug,
    venueName,
    currency,
    timezone,
    country,
    forceResetPassword,
  };
}

/** Check password against HIBP Pwned Passwords k-anonymity range API when enabled. */
export async function checkBootstrapPasswordNotPwned(
  password: string,
  enabled: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  if (!enabled) {
    return;
  }
  const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  const res = await fetchFn(`https://api.pwnedpasswords.com/range/${prefix}`, {
    headers: { 'add-padding': 'true', 'user-agent': 'tableflow-ops-bootstrap' },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    throw new Error(`HIBP Pwned Passwords lookup failed with status ${res.status}`);
  }
  const body = await res.text();
  for (const line of body.split('\n')) {
    const [hashSuffix, countStr] = line.trim().split(':');
    if (hashSuffix?.toUpperCase() === suffix && Number(countStr ?? '0') > 0) {
      throw new Error('Password appears in known data breaches (HIBP). Choose a unique passphrase.');
    }
  }
}
