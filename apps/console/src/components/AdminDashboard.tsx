import { useMemo, useState, type FormEvent } from 'react';
import {
  evaluateCartDeals,
  formatMinorCurrency,
  hasPermission,
  Permission,
  type AdminDealView,
  type AdminReportResponse,
  type AdminSettingsView,
  type DealSimulateResponse,
  type DealType,
  type EvaluableDeal,
  type Role,
} from '@tableflow/shared';
import { Button } from '@tableflow/ui';
import {
  AdminMenuManager,
  type AdminCatalogCategory,
  type AdminCatalogItem,
} from './AdminMenuManager.js';

export interface AdminAuditEntryView {
  readonly id: string;
  readonly actorId: string | null;
  readonly actorType: string;
  readonly action: string;
  readonly entity: string;
  readonly entityId: string | null;
  readonly createdAt: string;
}

export interface AdminDashboardProps {
  readonly role: Role;
  readonly items: readonly AdminCatalogItem[];
  readonly categories: readonly AdminCatalogCategory[];
  readonly onToggle86: (itemId: string, nextAvailable: boolean) => Promise<void> | void;
  readonly onCreateItem: (input: {
    nameEn: string;
    nameHi: string;
    categoryId: string;
    basePriceMinor: number;
    isVegetarian: boolean;
    spiceLevel: number;
  }) => Promise<void> | void;
  readonly initialDeals?: readonly AdminDealView[];
  readonly initialSettings?: AdminSettingsView | undefined;
  readonly initialReport?: AdminReportResponse | undefined;
  readonly initialAuditLogs?: readonly AdminAuditEntryView[];
  readonly onCreateDeal?: (deal: {
    name: string;
    type: DealType;
    rule: Record<string, unknown>;
    stackable: boolean;
    priority: number;
  }) => Promise<AdminDealView | undefined> | AdminDealView | undefined;
  readonly onSaveSettings?: (patch: AdminSettingsView) => Promise<void> | void;
  readonly onDownloadCsv?: () => void;
  readonly onImportCsv?:
    | ((csv: string) => Promise<{ createdCount: number; updatedCount: number }>)
    | undefined;
}

type AdminTab = 'menu' | 'deals' | 'reports' | 'settings' | 'audit';

export function AdminDashboard({
  role,
  items,
  categories,
  onToggle86,
  onCreateItem,
  initialDeals = [],
  initialSettings,
  initialReport,
  initialAuditLogs = [],
  onCreateDeal,
  onSaveSettings,
  onDownloadCsv,
  onImportCsv,
}: AdminDashboardProps) {
  const [tab, setTab] = useState<AdminTab>('menu');
  const [deals, setDeals] = useState<readonly AdminDealView[]>(initialDeals);
  const [dealName, setDealName] = useState('');
  const [dealType, setDealType] = useState<DealType>('percent');
  const [dealValue, setDealValue] = useState('20');
  const [dealStackable, setDealStackable] = useState(true);

  const [simCategory, setSimCategory] = useState('Beverages');
  const [simPriceRupees, setSimPriceRupees] = useState('100');
  const [simQty, setSimQty] = useState('2');
  const [simResult, setSimResult] = useState<DealSimulateResponse | null>(null);

  const [settings, setSettings] = useState<AdminSettingsView>(
    initialSettings ?? {
      venueId: '019372a1-0000-7000-8000-000000000010',
      slug: 'spiceco',
      name: 'Spice & Co. — Hazratganj',
      timezone: 'Asia/Kolkata',
      defaultLocale: 'en',
      supportedLocales: ['en', 'hi'],
      currency: 'INR',
      brandTheme: {},
      receiptFooter: null,
      googlePlaceId: null,
      features: { loadShed: false, wifi: true, games: true, rewards: true },
      orderMode: 'staff_confirm',
      sessionJoinMode: 'open',
      maxOpenOrdersPerSession: 10,
      orderCooldownS: 15,
      serviceChargeBps: 0,
      tipPresetsBps: [500, 1000, 1500],
      tipDefaultBps: 500,
      taxMode: 'exclusive',
      rounding: 'none',
      wifiGate: 'after_first_order',
      idleSessionMinutes: 180,
      paymentMethodsEnabled: ['card', 'cash', 'upi'],
    },
  );
  const [settingsSavedMsg, setSettingsSavedMsg] = useState<string | null>(null);
  const [csvDownloadedCount, setCsvDownloadedCount] = useState(0);

  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [auditEntityFilter, setAuditEntityFilter] = useState('');

  const filteredAudit = useMemo(() => {
    const aQ = auditActionFilter.trim().toLowerCase();
    const eQ = auditEntityFilter.trim().toLowerCase();
    return initialAuditLogs.filter((entry) => {
      if (aQ.length > 0 && !entry.action.toLowerCase().includes(aQ)) {
        return false;
      }
      if (eQ.length > 0 && !entry.entity.toLowerCase().includes(eQ)) {
        return false;
      }
      return true;
    });
  }, [initialAuditLogs, auditActionFilter, auditEntityFilter]);

  const handleCreateDeal = async (e: FormEvent) => {
    e.preventDefault();
    const name = dealName.trim();
    if (name.length < 2) {
      return;
    }
    const numVal = Math.max(1, Math.round(Number(dealValue || '10')));
    const rule: Record<string, unknown> =
      dealType === 'amount'
        ? { amountOffMinor: numVal * 100 }
        : dealType === 'bogo'
          ? { buyQty: 1, getQty: 1, discountBps: 10000 }
          : dealType === 'free_item_threshold'
            ? { thresholdMinor: 50000, giftValueMinor: numVal * 100 }
            : { percentOff: Math.min(100, numVal) };

    const created = await onCreateDeal?.({
      name,
      type: dealType,
      rule,
      stackable: dealStackable,
      priority: 10,
    });
    const nextDeal: AdminDealView = created ?? {
      id: `deal-${Date.now()}`,
      venueId: settings.venueId,
      name,
      type: dealType,
      rule,
      schedule: { always: true },
      stackable: dealStackable,
      priority: 10,
      activeFrom: null,
      activeTo: null,
      autoApply: true,
    };
    setDeals((prev) => [nextDeal, ...prev]);
    setDealName('');
  };

  const handleSimulateCart = () => {
    const evaluable: EvaluableDeal[] = deals.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      rule: d.rule,
      schedule: d.schedule,
      stackable: d.stackable,
      priority: d.priority,
      activeFrom: d.activeFrom,
      activeTo: d.activeTo,
    }));
    const unitPriceMinor = Math.max(0, Math.round(Number(simPriceRupees || '0') * 100));
    const qty = Math.max(1, Math.round(Number(simQty || '1')));
    const res = evaluateCartDeals(
      evaluable,
      [
        {
          itemId: 'sim-item-1',
          name: 'Simulated Cart Item',
          categoryName: simCategory.trim() || 'Mains',
          unitPriceMinor,
          qty,
        },
      ],
      { atUtc: new Date(), venueTimeZone: settings.timezone },
    );
    setSimResult(res);
  };

  const canEditSettings = hasPermission(role, Permission.SETTINGS_EDIT);
  const canViewAudit = hasPermission(role, Permission.AUDIT_VIEW);
  const canViewReports = hasPermission(role, Permission.REPORTS_VIEW);

  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <div
        role="tablist"
        aria-label="Admin Dashboard Sections"
        style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', borderBottom: '1px solid var(--tf-color-border)', paddingBottom: '10px' }}
      >
        <Button role="tab" aria-selected={tab === 'menu'} variant={tab === 'menu' ? 'primary' : 'secondary'} onClick={() => { setTab('menu'); }}>
          Menu
        </Button>
        <Button role="tab" aria-selected={tab === 'deals'} variant={tab === 'deals' ? 'primary' : 'secondary'} onClick={() => { setTab('deals'); }}>
          Deals & Simulator
        </Button>
        {canViewReports ? (
          <Button role="tab" aria-selected={tab === 'reports'} variant={tab === 'reports' ? 'primary' : 'secondary'} onClick={() => { setTab('reports'); }}>
            Reports & CSV
          </Button>
        ) : null}
        {canEditSettings ? (
          <Button role="tab" aria-selected={tab === 'settings'} variant={tab === 'settings' ? 'primary' : 'secondary'} onClick={() => { setTab('settings'); }}>
            Settings & Flags
          </Button>
        ) : null}
        {canViewAudit ? (
          <Button role="tab" aria-selected={tab === 'audit'} variant={tab === 'audit' ? 'primary' : 'secondary'} onClick={() => { setTab('audit'); }}>
            Audit Log
          </Button>
        ) : null}
      </div>

      {tab === 'menu' ? (
        <AdminMenuManager
          items={items}
          categories={categories}
          onToggle86={onToggle86}
          onCreateItem={onCreateItem}
          onImportCsv={onImportCsv}
        />
      ) : null}

      {tab === 'deals' ? (
        <section aria-label="Deals Builder and Cart Simulator" style={{ display: 'grid', gap: '16px' }}>
          <form
            onSubmit={(e) => {
              void handleCreateDeal(e);
            }}
            style={{ display: 'grid', gap: '10px', maxWidth: '520px', padding: '14px', borderRadius: '10px', border: '1px solid var(--tf-color-border)' }}
          >
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Create Deal Rule</h2>
            <div>
              <label htmlFor="deal-name">Deal name</label>
              <input
                id="deal-name"
                value={dealName}
                onChange={(e) => { setDealName(e.target.value); }}
                style={{ width: '100%', padding: '8px', minHeight: '44px', boxSizing: 'border-box' }}
              />
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <div>
                <label htmlFor="deal-type">Rule type</label>
                <select
                  id="deal-type"
                  value={dealType}
                  onChange={(e) => { setDealType(e.target.value as DealType); }}
                  style={{ display: 'block', padding: '8px', minHeight: '44px' }}
                >
                  <option value="percent">Percent off</option>
                  <option value="amount">Fixed amount off</option>
                  <option value="happy_hour_price">Happy hour price</option>
                  <option value="bogo">BOGO (Buy 1 Get 1)</option>
                  <option value="free_item_threshold">Free gift threshold</option>
                </select>
              </div>
              <div>
                <label htmlFor="deal-val">Value (% or ₹)</label>
                <input
                  id="deal-val"
                  type="number"
                  min={1}
                  value={dealValue}
                  onChange={(e) => { setDealValue(e.target.value); }}
                  style={{ display: 'block', padding: '8px', minHeight: '44px', width: '110px' }}
                />
              </div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <input
                type="checkbox"
                checked={dealStackable}
                onChange={(e) => { setDealStackable(e.target.checked); }}
              />
              Allow stacking with other deals
            </label>
            <Button type="submit" variant="primary">
              Save Deal
            </Button>
          </form>

          <div style={{ display: 'grid', gap: '8px' }}>
            <h3 style={{ margin: 0 }}>Active Deals ({deals.length})</h3>
            {deals.map((d) => (
              <div key={d.id} style={{ padding: '10px', borderRadius: '8px', border: '1px solid var(--tf-color-border)' }}>
                <strong>{d.name}</strong> · {d.type} · Priority {d.priority} · {d.stackable ? 'Stackable' : 'Exclusive'}
              </div>
            ))}
          </div>

          <div style={{ padding: '14px', borderRadius: '10px', border: '1px solid var(--tf-color-border)', maxWidth: '520px', display: 'grid', gap: '10px' }}>
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>What does this cart cost? (Simulator)</h2>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <div>
                <label htmlFor="sim-cat">Category</label>
                <input id="sim-cat" value={simCategory} onChange={(e) => { setSimCategory(e.target.value); }} style={{ display: 'block', padding: '8px', minHeight: '44px', width: '140px' }} />
              </div>
              <div>
                <label htmlFor="sim-price">Unit Price (₹)</label>
                <input id="sim-price" type="number" min={1} value={simPriceRupees} onChange={(e) => { setSimPriceRupees(e.target.value); }} style={{ display: 'block', padding: '8px', minHeight: '44px', width: '110px' }} />
              </div>
              <div>
                <label htmlFor="sim-qty">Qty</label>
                <input id="sim-qty" type="number" min={1} value={simQty} onChange={(e) => { setSimQty(e.target.value); }} style={{ display: 'block', padding: '8px', minHeight: '44px', width: '80px' }} />
              </div>
            </div>
            <Button variant="secondary" onClick={handleSimulateCart}>
              Run Deal Simulator
            </Button>
            {simResult !== null ? (
              <div style={{ padding: '10px', borderRadius: '8px', backgroundColor: '#f8fafc', fontVariantNumeric: 'tabular-nums' }}>
                <div>Original: {formatMinorCurrency(simResult.originalSubtotalMinor, settings.currency)}</div>
                <div>Discount: -{formatMinorCurrency(simResult.totalDiscountMinor, settings.currency)}</div>
                <strong>Final Subtotal: {formatMinorCurrency(simResult.finalSubtotalMinor, settings.currency)}</strong>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {tab === 'reports' && canViewReports ? (
        <section aria-label="Sales and Service Analytics" style={{ display: 'grid', gap: '14px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <h2 style={{ margin: 0 }}>Venue Analytics ({initialReport?.windowDays ?? 30} days)</h2>
            <Button
              variant="primary"
              onClick={() => {
                setCsvDownloadedCount((c) => c + 1);
                onDownloadCsv?.();
              }}
            >
              Export CSV
            </Button>
          </div>
          {csvDownloadedCount > 0 ? (
            <div role="status" style={{ fontSize: '0.9rem', color: '#15803d' }}>
              CSV report exported ({csvDownloadedCount}x) — action logged to Audit Log.
            </div>
          ) : null}
          {initialReport !== undefined ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px', fontVariantNumeric: 'tabular-nums' }}>
              <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--tf-color-border)' }}>
                <div>Gross Sales</div>
                <strong>{formatMinorCurrency(initialReport.summary.grossSalesMinor, initialReport.currency)}</strong>
              </div>
              <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--tf-color-border)' }}>
                <div>Captured Revenue</div>
                <strong>{formatMinorCurrency(initialReport.summary.capturedRevenueMinor, initialReport.currency)}</strong>
              </div>
              <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--tf-color-border)' }}>
                <div>Tips / Refunds</div>
                <strong>
                  {formatMinorCurrency(initialReport.summary.tipsMinor, initialReport.currency)} /{' '}
                  {formatMinorCurrency(initialReport.summary.refundsMinor, initialReport.currency)}
                </strong>
              </div>
              <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--tf-color-border)' }}>
                <div>Orders / Turns</div>
                <strong>
                  {initialReport.summary.ordersCount} / {initialReport.summary.tableTurnsCount}
                </strong>
              </div>
              <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--tf-color-border)' }}>
                <div>Speed (Accept / Ticket)</div>
                <strong>
                  {initialReport.speedOfService.avgAcceptSeconds ?? '-'}s /{' '}
                  {initialReport.speedOfService.avgTicketSeconds ?? '-'}s
                </strong>
              </div>
              <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--tf-color-border)' }}>
                <div>Reviews / Urgent</div>
                <strong>
                  {initialReport.reviews.avgRating ?? '-'} ★ ({initialReport.reviews.urgentCount} urgent)
                </strong>
              </div>
              <div style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--tf-color-border)' }}>
                <div>Walk-outs / Loss</div>
                <strong>
                  {initialReport.summary.abandonedSessionsCount ?? initialReport.summary.abandonedBillsCount} /{' '}
                  {formatMinorCurrency(initialReport.summary.walkoutLossMinor ?? 0, initialReport.currency)}
                </strong>
              </div>
            </div>
          ) : (
            <p>No report snapshot loaded yet.</p>
          )}
        </section>
      ) : null}

      {tab === 'settings' && canEditSettings ? (
        <section aria-label="Venue Settings and Feature Flags" style={{ display: 'grid', gap: '12px', maxWidth: '520px' }}>
          <h2 style={{ margin: 0 }}>Venue Settings & Feature Flags</h2>
          <div>
            <label htmlFor="set-order-mode">Order Mode</label>
            <select
              id="set-order-mode"
              value={settings.orderMode}
              onChange={(e) => {
                setSettings((s) => ({
                  ...s,
                  orderMode: e.target.value as AdminSettingsView['orderMode'],
                }));
              }}
              style={{ display: 'block', width: '100%', padding: '8px', minHeight: '44px' }}
            >
              <option value="staff_confirm">Staff Confirm</option>
              <option value="auto_accept">Auto Accept</option>
              <option value="table_prepay">Table Prepay</option>
            </select>
          </div>
          <div>
            <label htmlFor="set-wifi-gate">Wi-Fi Gate Mode</label>
            <select
              id="set-wifi-gate"
              value={settings.wifiGate}
              onChange={(e) => {
                setSettings((s) => ({
                  ...s,
                  wifiGate: e.target.value as AdminSettingsView['wifiGate'],
                }));
              }}
              style={{ display: 'block', width: '100%', padding: '8px', minHeight: '44px' }}
            >
              <option value="always">Always Visible</option>
              <option value="after_first_order">After First Order</option>
              <option value="after_payment">After Payment</option>
            </select>
          </div>
          <div>
            <label htmlFor="set-place-id">Google Place ID</label>
            <input
              id="set-place-id"
              value={settings.googlePlaceId ?? ''}
              onChange={(e) => {
                const v = e.target.value;
                setSettings((s) => ({ ...s, googlePlaceId: v.length > 0 ? v : null }));
              }}
              style={{ width: '100%', padding: '8px', minHeight: '44px', boxSizing: 'border-box' }}
            />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <input
              type="checkbox"
              checked={settings.features['loadShed'] === true}
              onChange={(e) => {
                const checked = e.target.checked;
                setSettings((s) => ({
                  ...s,
                  features: { ...s.features, loadShed: checked },
                }));
              }}
            />
            Emergency Load-Shed Mode (disable non-essential games/leaderboard polling)
          </label>
          <Button
            variant="primary"
            onClick={() => {
              void Promise.resolve(onSaveSettings?.(settings)).then(() => {
                setSettingsSavedMsg('Settings saved and audited.');
              });
            }}
          >
            Save Venue Settings
          </Button>
          {settingsSavedMsg !== null ? <div role="status">{settingsSavedMsg}</div> : null}
        </section>
      ) : null}

      {tab === 'audit' && canViewAudit ? (
        <section aria-label="Immutable Audit Log Viewer" style={{ display: 'grid', gap: '12px' }}>
          <h2 style={{ margin: 0 }}>Immutable Audit Log</h2>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <div>
              <label htmlFor="audit-action-q">Filter Action</label>
              <input
                id="audit-action-q"
                value={auditActionFilter}
                onChange={(e) => { setAuditActionFilter(e.target.value); }}
                placeholder="e.g. deal.create"
                style={{ display: 'block', padding: '8px', minHeight: '44px' }}
              />
            </div>
            <div>
              <label htmlFor="audit-entity-q">Filter Entity</label>
              <input
                id="audit-entity-q"
                value={auditEntityFilter}
                onChange={(e) => { setAuditEntityFilter(e.target.value); }}
                placeholder="e.g. deal"
                style={{ display: 'block', padding: '8px', minHeight: '44px' }}
              />
            </div>
          </div>
          <div style={{ display: 'grid', gap: '6px' }}>
            {filteredAudit.length === 0 ? (
              <p>No matching audit events.</p>
            ) : (
              filteredAudit.map((entry) => (
                <div key={entry.id} style={{ padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--tf-color-border)', fontSize: '0.9rem' }}>
                  <strong>{entry.action}</strong> · {entry.entity} ({entry.entityId ?? 'n/a'}) · {entry.actorType} · {entry.createdAt}
                </div>
              ))
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
