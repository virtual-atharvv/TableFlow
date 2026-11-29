import { getLocaleDirection, translate } from '@tableflow/shared/client';
import { Button } from '@tableflow/ui';

export function GuestLandingView({
  venueName = 'TableFlow Dining',
  tableCode = 'T01',
  locale = 'en',
}: {
  readonly venueName?: string;
  readonly tableCode?: string;
  readonly locale?: string;
}) {
  return (
    <main
      dir={getLocaleDirection(locale)}
      style={{
        maxWidth: '480px',
        margin: '0 auto',
        padding: '16px',
        minHeight: '100vh',
      }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingBottom: '12px',
          borderBottom: '1px solid var(--tf-color-border)',
        }}
      >
        <div>
          <h1 style={{ fontSize: '1.25rem', margin: 0 }}>{venueName}</h1>
          <p style={{ margin: '4px 0 0', color: 'var(--tf-color-text-muted)' }}>
            {translate(locale, 'guest.tableLabel', { table: tableCode })}
          </p>
        </div>
        <Button variant="secondary">{translate(locale, 'guest.callWaiter')}</Button>
      </header>
      <section style={{ marginTop: '24px' }} aria-label="Menu preview">
        <p>{translate(locale, 'guest.allergenDisclaimer')}</p>
      </section>
    </main>
  );
}
