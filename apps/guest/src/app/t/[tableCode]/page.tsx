import { GuestDiningApp } from '../../../components/GuestDiningApp';
import type { PublicMenu, PublicVenue } from '../../../lib/guest-api';

export const dynamic = 'force-dynamic';

export default async function TablePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ tableCode: string }>;
  readonly searchParams: Promise<{ venue?: string; k?: string; lang?: string }>;
}) {
  const { tableCode } = await params;
  const sp = await searchParams;
  const venueSlug = sp.venue ?? 'spiceco';
  const lang = sp.lang ?? 'en';
  const apiBase = (
    process.env.API_INTERNAL_URL ??
    process.env.NEXT_PUBLIC_API_URL ??
    'http://localhost:4000'
  ).replace(/\/+$/, '');

  let initialVenue: PublicVenue | null = null;
  let initialMenu: PublicMenu | null = null;
  try {
    const [venueRes, menuRes] = await Promise.all([
      fetch(`${apiBase}/v1/public/venues/${encodeURIComponent(venueSlug)}`, { cache: 'no-store' }),
      fetch(
        `${apiBase}/v1/public/venues/${encodeURIComponent(venueSlug)}/menu?lang=${encodeURIComponent(lang)}`,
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
      venueSlug={venueSlug}
      tableCode={decodeURIComponent(tableCode)}
      qrSig={sp.k ?? ''}
      initialLocale={lang}
      initialVenue={initialVenue}
      initialMenu={initialMenu}
    />
  );
}
