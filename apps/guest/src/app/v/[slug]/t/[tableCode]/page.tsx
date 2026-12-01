import { renderGuestTablePage } from '../../../../../lib/table-page-ssr';

export const dynamic = 'force-dynamic';

export default async function VenuePathTablePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string; tableCode: string }>;
  readonly searchParams: Promise<{ k?: string; lang?: string }>;
}) {
  const { slug, tableCode } = await params;
  const sp = await searchParams;
  return renderGuestTablePage({
    venueSlug: decodeURIComponent(slug),
    tableCode,
    qrSig: sp.k ?? '',
    lang: sp.lang ?? 'en',
  });
}
