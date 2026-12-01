import { headers } from 'next/headers';
import { GuestDiningApp } from '../components/GuestDiningApp';
import type { PublicMenu, PublicVenue } from './guest-api';

export function inferVenueSlugFromHost(hostHeader: string | null, baseDomain?: string): string | null {
  if (hostHeader === null || hostHeader.length === 0) {
    return null;
  }
  const hostname = (hostHeader.split(':')[0] ?? '').trim().toLowerCase();
  if (hostname.length === 0 || hostname === 'localhost' || hostname === '127.0.0.1') {
    return null;
  }
  const normalizedBase = baseDomain?.trim().toLowerCase();
  if (normalizedBase !== undefined && normalizedBase.length > 0 && normalizedBase !== 'localhost') {
    const suffix = `.${normalizedBase}`;
    if (hostname.endsWith(suffix)) {
      const sub = hostname.slice(0, hostname.length - suffix.length);
      if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(sub) && sub !== 'menu' && sub !== 'guest') {
        return sub;
      }
    }
    return null;
  }
  const parts = hostname.split('.');
  const firstLabel = parts[0];
  if (
    parts.length >= 3 &&
    firstLabel !== undefined &&
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(firstLabel) &&
    firstLabel !== 'menu' &&
    firstLabel !== 'guest' &&
    firstLabel !== 'www'
  ) {
    return firstLabel;
  }
  return null;
}

export async function resolveSsrVenueSlug(explicitSlug?: string): Promise<string> {
  if (explicitSlug !== undefined && explicitSlug.trim().length > 0) {
    return decodeURIComponent(explicitSlug.trim());
  }
  const reqHeaders = await headers();
  const hostHeader = reqHeaders.get('x-forwarded-host') ?? reqHeaders.get('host');
  return inferVenueSlugFromHost(hostHeader, process.env['APP_BASE_DOMAIN']) ?? 'spiceco';
}

export async function renderGuestTablePage(params: {
  readonly venueSlug: string;
  readonly tableCode: string;
  readonly qrSig: string;
  readonly lang: string;
}) {
  const apiBase = (
    process.env.API_INTERNAL_URL ??
    process.env.NEXT_PUBLIC_API_URL ??
    'http://localhost:4000'
  ).replace(/\/+$/, '');

  let initialVenue: PublicVenue | null = null;
  let initialMenu: PublicMenu | null = null;
  try {
    const [venueRes, menuRes] = await Promise.all([
      fetch(`${apiBase}/v1/public/venues/${encodeURIComponent(params.venueSlug)}`, { cache: 'no-store' }),
      fetch(
        `${apiBase}/v1/public/venues/${encodeURIComponent(params.venueSlug)}/menu?lang=${encodeURIComponent(params.lang)}`,
        { cache: 'no-store' },
      ),
    ]);
    if (venueRes.ok && menuRes.ok) {
      initialVenue = (await venueRes.json()) as PublicVenue;
      initialMenu = (await menuRes.json()) as PublicMenu;
    }
  } catch {
    // Client-side boot will hydrate catalog if SSR pre-fetch is unavailable
  }

  return (
    <GuestDiningApp
      venueSlug={params.venueSlug}
      tableCode={decodeURIComponent(params.tableCode)}
      qrSig={params.qrSig}
      initialLocale={params.lang}
      initialVenue={initialVenue}
      initialMenu={initialMenu}
    />
  );
}
