import { useState } from 'react';
import { Button } from '@tableflow/ui';
import type { Role } from '@tableflow/shared';

export interface SetupWizardProps {
  readonly role: Role;
  readonly tablesCount: number;
  readonly itemsCount: number;
  readonly paymentMethodsEnabled: readonly string[];
  readonly onNavigate: (path: '/floor' | '/admin' | '/cashier') => void;
  readonly onOpenQrPdfSheet: () => void;
}

/** First-login venue setup checklist shown to Owners and Managers until core setup is complete. */
export function SetupWizard({
  role,
  tablesCount,
  itemsCount,
  paymentMethodsEnabled,
  onNavigate,
  onOpenQrPdfSheet,
}: SetupWizardProps) {
  const [dismissed, setDismissed] = useState(false);

  if (dismissed || (role !== 'owner' && role !== 'manager')) {
    return null;
  }

  const hasTables = tablesCount > 0;
  const hasMenu = itemsCount > 0;
  const hasPayments = paymentMethodsEnabled.length > 0;

  if (hasTables && hasMenu && hasPayments) {
    return null;
  }

  const completedCount = [hasTables, hasMenu, hasPayments].filter(Boolean).length;

  return (
    <section
      aria-label="Venue setup checklist"
      style={{
        marginBottom: '18px',
        padding: '16px',
        borderRadius: '12px',
        border: '1px solid #fed7aa',
        backgroundColor: '#fff7ed',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: '1.05rem', color: '#9a3412' }}>
            First-Login Venue Setup ({completedCount}/3 completed)
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: '0.88rem', color: '#7c2d12' }}>
            Complete these steps before opening tables to live guests.
          </p>
        </div>
        <Button
          variant="secondary"
          onClick={() => {
            setDismissed(true);
          }}
        >
          Dismiss Checklist
        </Button>
      </div>

      <ol style={{ margin: '12px 0 0', paddingLeft: '20px', display: 'grid', gap: '8px' }}>
        <li style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
          <span>
            {hasTables ? '[Done]' : '[Pending]'} 1. Add dining tables and print signed QR tent cards ({tablesCount} configured)
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            {hasTables ? (
              <Button variant="secondary" onClick={onOpenQrPdfSheet}>
                Download QR Sheet
              </Button>
            ) : (
              <Button variant="primary" onClick={() => { onNavigate('/floor'); }}>
                Configure Tables
              </Button>
            )}
          </div>
        </li>

        <li style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
          <span>
            {hasMenu ? '[Done]' : '[Pending]'} 2. Import or create menu categories and dishes ({itemsCount} configured)
          </span>
          {!hasMenu ? (
            <Button variant="primary" onClick={() => { onNavigate('/admin'); }}>
              Open Menu Manager
            </Button>
          ) : null}
        </li>

        <li style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
          <span>
            {hasPayments ? '[Done]' : '[Pending]'} 3. Verify enabled payment methods and tax settings ({paymentMethodsEnabled.length} active)
          </span>
          {!hasPayments ? (
            <Button variant="primary" onClick={() => { onNavigate('/admin'); }}>
              Configure Payments & Tax
            </Button>
          ) : null}
        </li>
      </ol>
    </section>
  );
}
