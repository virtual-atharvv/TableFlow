import type { LeaderboardEntry } from '@tableflow/shared';

function getApiUrl(): string {
  return (process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4000').replace(/\/+$/, '');
}

export default async function VenueTvLeaderboardPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ venue?: string }>;
}) {
  const sp = await searchParams;
  const venueSlug = sp.venue ?? 'spiceco';
  let entries: LeaderboardEntry[] = [];
  try {
    const res = await fetch(`${getApiUrl()}/v1/public/venues/${encodeURIComponent(venueSlug)}/leaderboard`, {
      cache: 'no-store',
    });
    if (res.ok) {
      const json = (await res.json()) as { entries: LeaderboardEntry[] };
      entries = json.entries;
    }
  } catch {
    entries = [];
  }

  return (
    <main style={{ minHeight: '100vh', backgroundColor: '#0f172a', color: '#f8fafc', padding: '32px', fontFamily: 'system-ui, sans-serif' }}>
      <div style={{ maxWidth: '720px', margin: '0 auto', display: 'grid', gap: '16px' }}>
        <h1 style={{ margin: 0 }}>Live Table Leaderboard · {venueSlug}</h1>
        {entries.length === 0 ? (
          <p style={{ color: '#94a3b8' }}>No scores recorded yet today. Scan your table QR to play!</p>
        ) : (
          <ol style={{ display: 'grid', gap: '10px', paddingLeft: '24px', fontSize: '1.1rem' }}>
            {entries.map((e) => (
              <li key={e.id} style={{ padding: '12px 16px', backgroundColor: '#1e293b', borderRadius: '10px', display: 'flex', justifyContent: 'space-between' }}>
                <span>
                  <strong>{e.participantLabel}</strong> · {e.gameType}
                </span>
                <span>{e.score} pts</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </main>
  );
}
