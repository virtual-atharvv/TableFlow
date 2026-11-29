import { GuestDiningApp } from '../../../components/GuestDiningApp';

export default async function TablePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ tableCode: string }>;
  readonly searchParams: Promise<{ venue?: string; k?: string; lang?: string }>;
}) {
  const { tableCode } = await params;
  const sp = await searchParams;
  return (
    <GuestDiningApp
      venueSlug={sp.venue ?? 'spiceco'}
      tableCode={decodeURIComponent(tableCode)}
      qrSig={sp.k ?? ''}
      initialLocale={sp.lang ?? 'en'}
    />
  );
}
