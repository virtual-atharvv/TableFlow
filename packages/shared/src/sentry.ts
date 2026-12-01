const SENSITIVE_KEY_RE =
  /^(authorization|cookie|set-cookie|x-guest-token|x-device-token|password|pin|pinHash|secret|token|accessToken|refreshToken|email|guestEmail|phone|rawBody|qrKey|k|signature|stripeSignature|razorpaySignature)$/i;

/** Parse a Sentry DSN into envelope endpoint URL and auth header metadata. */
export function parseSentryDsn(
  dsn: string,
): { readonly envelopeUrl: string; readonly sentryKey: string; readonly projectId: string } | null {
  try {
    const parsed = new URL(dsn);
    const sentryKey = decodeURIComponent(parsed.username);
    const projectId = parsed.pathname.replace(/^\/+/, '').split('/').filter(Boolean).pop();
    if (sentryKey.length === 0 || projectId === undefined || projectId.length === 0) {
      return null;
    }
    const basePath = parsed.pathname.replace(new RegExp(`/?${projectId}/?$`), '');
    const envelopeUrl = `${parsed.protocol}//${parsed.host}${basePath}/api/${projectId}/envelope/`;
    return { envelopeUrl, sentryKey, projectId };
  } catch {
    return null;
  }
}

/** Recursively redact PII, auth headers, query secrets (?k=), and credentials from Sentry payloads. */
export function scrubSentryValue(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    return '[TRUNCATED]';
  }
  if (typeof value === 'string') {
    return value
      .replace(/([?&](?:k|token|sig|secret|password)=)[^&\s]+/gi, '$1[REDACTED]')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]');
  }
  if (Array.isArray(value)) {
    return value.map((entry) => scrubSentryValue(entry, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : scrubSentryValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Check whether an HTTP path should return 503 during MAINTENANCE_MODE. */
export function isMaintenanceBlockedRequest(url: string): boolean {
  const path = url.split('?')[0] ?? url;
  if (
    path === '/healthz' ||
    path === '/readyz' ||
    path === '/metrics' ||
    path.startsWith('/v1/ops') ||
    path.startsWith('/v1/admin') ||
    path.startsWith('/v1/auth') ||
    path.startsWith('/v1/webhooks')
  ) {
    return false;
  }
  return true;
}

/** Report an unhandled exception to Sentry Envelope API with PII scrubbed. Best-effort, never throws. */
export async function reportSentryException(input: {
  readonly dsn: string | undefined;
  readonly environment?: string | undefined;
  readonly service: string;
  readonly error: unknown;
  readonly route?: string | undefined;
  readonly correlationId?: string | undefined;
  readonly traceId?: string | undefined;
  readonly fetchFn?: typeof fetch | undefined;
}): Promise<boolean> {
  if (input.dsn === undefined || input.dsn.trim().length === 0) {
    return false;
  }
  const parsed = parseSentryDsn(input.dsn.trim());
  if (parsed === null) {
    return false;
  }

  const errObj = input.error instanceof Error ? input.error : new Error(String(input.error));
  const eventId = crypto.randomUUID().replace(/-/g, '');
  const envelopeHeader = JSON.stringify({
    event_id: eventId,
    sent_at: new Date().toISOString(),
  });
  const itemHeader = JSON.stringify({ type: 'event' });
  const payload = scrubSentryValue({
    event_id: eventId,
    timestamp: Math.floor(Date.now() / 1000),
    level: 'error',
    platform: 'node',
    environment: input.environment ?? 'production',
    server_name: input.service,
    tags: {
      service: input.service,
      ...(input.route !== undefined ? { route: input.route } : {}),
      ...(input.correlationId !== undefined ? { correlationId: input.correlationId } : {}),
      ...(input.traceId !== undefined ? { traceId: input.traceId } : {}),
    },
    exception: {
      values: [
        {
          type: errObj.name,
          value: errObj.message,
        },
      ],
    },
  });

  const body = `${envelopeHeader}\n${itemHeader}\n${JSON.stringify(payload)}\n`;
  try {
    const fetcher = input.fetchFn ?? fetch;
    const res = await fetcher(parsed.envelopeUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-sentry-envelope',
        'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${parsed.sentryKey}, sentry_client=tableflow/0.1.0`,
      },
      body,
      signal: AbortSignal.timeout(2500),
    });
    return res.ok;
  } catch {
    return false;
  }
}
