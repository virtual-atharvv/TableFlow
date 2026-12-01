import type { ApiEnv } from '@tableflow/shared';

function parseOriginList(env: ApiEnv): string[] {
  const extra =
    env.CORS_ALLOWED_ORIGINS !== undefined
      ? env.CORS_ALLOWED_ORIGINS.split(',')
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : [];
  return [env.GUEST_PUBLIC_URL, env.CONSOLE_PUBLIC_URL, ...extra];
}

export function isAllowedCorsOrigin(origin: string | undefined, env: ApiEnv): boolean {
  if (origin === undefined || origin.length === 0) {
    return false;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  for (const allowed of parseOriginList(env)) {
    try {
      const parsedAllowed = new URL(allowed);
      if (parsedAllowed.origin === parsedOrigin.origin) {
        return true;
      }
    } catch {
      // ignore malformed optional entry
    }
  }

  if (env.GUEST_URL_MODE === 'subdomain') {
    let guestUrl: URL;
    try {
      guestUrl = new URL(env.GUEST_PUBLIC_URL);
    } catch {
      return false;
    }
    const baseDomain =
      env.APP_BASE_DOMAIN !== 'localhost' ? env.APP_BASE_DOMAIN.toLowerCase() : guestUrl.hostname.toLowerCase();
    const host = parsedOrigin.hostname.toLowerCase();
    const expectedPort = guestUrl.port;
    if (parsedOrigin.protocol !== guestUrl.protocol || parsedOrigin.port !== expectedPort) {
      return false;
    }
    if (host === baseDomain) {
      return true;
    }
    const suffix = `.${baseDomain}`;
    if (host.endsWith(suffix)) {
      const subLabel = host.slice(0, host.length - suffix.length);
      return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(subLabel);
    }
  }

  return false;
}
