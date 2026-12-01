import { renderGuestTablePage, resolveSsrVenueSlug } from '../../../lib/table-page-ssr';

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
  const venueSlug = await resolveSsrVenueSlug(sp.venue);
  return renderGuestTablePage({
    venueSlug,
    tableCode,
    qrSig: sp.k ?? '',
    lang: sp.lang ?? 'en',
  });
}
