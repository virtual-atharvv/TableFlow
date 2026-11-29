import { formatMinorCurrency } from '@tableflow/shared/client';
import type { PublicReceiptView } from '@tableflow/shared';

function getApiUrl(): string {
  return (process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4000').replace(/\/+$/, '');
}

export default async function PublicReceiptPage({
  params,
}: {
  readonly params: Promise<{ readonly token: string }>;
}) {
  const { token } = await params;
  let receipt: PublicReceiptView | null = null;
  try {
    const res = await fetch(`${getApiUrl()}/v1/r/${encodeURIComponent(token)}`, {
      cache: 'no-store',
    });
    if (res.ok) {
      receipt = (await res.json()) as PublicReceiptView;
    }
  } catch {
    receipt = null;
  }

  if (receipt === null) {
    return (
      <main style={{ maxWidth: '560px', margin: '48px auto', padding: '16px', fontFamily: 'system-ui, sans-serif' }}>
        <h1>Receipt Unavailable</h1>
        <p>This receipt link is invalid or has expired after 90 days.</p>
      </main>
    );
  }

  return (
    <main style={{ maxWidth: '560px', margin: '32px auto', padding: '20px', fontFamily: 'system-ui, sans-serif', display: 'grid', gap: '16px' }}>
      <header>
        <h1 style={{ margin: 0 }}>{receipt.venueName}</h1>
        <p style={{ margin: '4px 0', color: '#475569' }}>
          Receipt #{receipt.receiptNumber} · {receipt.tableLabel} ({receipt.tableCode})
        </p>
        {Object.entries(receipt.taxIds).map(([k, v]) => (
          <p key={k} style={{ margin: 0, fontSize: '0.85rem', color: '#64748b' }}>
            {k.toUpperCase()}: {v}
          </p>
        ))}
      </header>
      <section style={{ borderTop: '1px solid #cbd5e1', paddingTop: '12px', display: 'grid', gap: '6px' }}>
        {receipt.lines.map((l, i) => (
          <div key={i} style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>{l.qty}× {l.description}</span>
            <span>{formatMinorCurrency(l.amountMinor, receipt.currency)}</span>
          </div>
        ))}
      </section>
      <section style={{ borderTop: '1px solid #cbd5e1', paddingTop: '12px', display: 'grid', gap: '4px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Subtotal</span><span>{formatMinorCurrency(receipt.subtotalMinor, receipt.currency)}</span></div>
        {receipt.discountMinor > 0 ? <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Discount</span><span>-{formatMinorCurrency(receipt.discountMinor, receipt.currency)}</span></div> : null}
        <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Tax</span><span>{formatMinorCurrency(receipt.taxMinor, receipt.currency)}</span></div>
        {receipt.tipMinor > 0 ? <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Tip</span><span>{formatMinorCurrency(receipt.tipMinor, receipt.currency)}</span></div> : null}
        <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}><span>Total</span><span>{formatMinorCurrency(receipt.totalMinor, receipt.currency)}</span></div>
      </section>
      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
        <a href={`${getApiUrl()}/v1/r/${encodeURIComponent(token)}?format=pdf`}>Download PDF</a>
        {receipt.googleReviewUrl !== null ? (
          <a href={receipt.googleReviewUrl} target="_blank" rel="noopener noreferrer">
            Share on Google
          </a>
        ) : null}
      </div>
    </main>
  );
}
