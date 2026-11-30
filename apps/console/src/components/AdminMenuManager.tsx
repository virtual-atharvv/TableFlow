import { useState, type FormEvent } from 'react';
import { formatMinorCurrency } from '@tableflow/shared';
import { Button } from '@tableflow/ui';

export interface AdminCatalogItem {
  readonly id: string;
  readonly category_id: string;
  readonly sku: string | null;
  readonly base_price_minor: number;
  readonly currency: string;
  readonly spice_level: number;
  readonly is_vegetarian: boolean;
  readonly is_available: boolean;
  readonly translations: ReadonlyArray<{ locale: string; name: string; description: string }>;
  readonly allergens: ReadonlyArray<{ allergenCode: string; level: string }>;
}

export interface AdminCatalogCategory {
  readonly id: string;
  readonly name: string;
}

export interface AdminMenuManagerProps {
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
  readonly onImportCsv?:
    | ((csv: string) => Promise<{ createdCount: number; updatedCount: number }>)
    | undefined;
}

export function AdminMenuManager({
  items,
  categories,
  onToggle86,
  onCreateItem,
  onImportCsv,
}: AdminMenuManagerProps) {
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [previewGuest, setPreviewGuest] = useState(false);
  const [newNameEn, setNewNameEn] = useState('');
  const [newNameHi, setNewNameHi] = useState('');
  const [newPriceRupees, setNewPriceRupees] = useState('299');
  const [newCategoryId, setNewCategoryId] = useState(categories[0]?.id ?? '');
  const [newVeg, setNewVeg] = useState(true);
  const [newSpice, setNewSpice] = useState(1);
  const [csvText, setCsvText] = useState('');
  const [csvStatus, setCsvStatus] = useState<string | null>(null);

  const filtered = items.filter((item) => {
    if (selectedCategory !== 'all' && item.category_id !== selectedCategory) {
      return false;
    }
    const nameEn = item.translations.find((t) => t.locale === 'en')?.name ?? '';
    return nameEn.toLowerCase().includes(search.trim().toLowerCase());
  });

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newNameEn.trim();
    const catId = newCategoryId || categories[0]?.id || '';
    if (!trimmed || !catId) {
      return;
    }
    const minor = Math.max(0, Math.round(Number(newPriceRupees || '0') * 100));
    await onCreateItem({
      nameEn: trimmed,
      nameHi: newNameHi.trim() || trimmed,
      categoryId: catId,
      basePriceMinor: minor,
      isVegetarian: newVeg,
      spiceLevel: newSpice,
    });
    setNewNameEn('');
    setNewNameHi('');
  };

  return (
    <section aria-label="Admin menu manager" style={{ display: 'grid', gap: '20px' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '12px',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <label htmlFor="admin-menu-search" style={{ fontWeight: 600 }}>
            Search
          </label>
          <input
            id="admin-menu-search"
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
            placeholder="Filter dishes…"
            style={{ minHeight: '44px', padding: '8px 12px', border: '1px solid #cbd5e1', borderRadius: '8px' }}
          />
          <label htmlFor="admin-cat-filter" style={{ fontWeight: 600 }}>
            Category
          </label>
          <select
            id="admin-cat-filter"
            value={selectedCategory}
            onChange={(e) => {
              setSelectedCategory(e.target.value);
            }}
            style={{ minHeight: '44px', padding: '8px 12px', border: '1px solid #cbd5e1', borderRadius: '8px' }}
          >
            <option value="all">All categories</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>
        </div>

        <Button
          variant={previewGuest ? 'primary' : 'secondary'}
          onClick={() => {
            setPreviewGuest((prev) => !prev);
          }}
        >
          {previewGuest ? 'Exit Guest Preview' : 'Preview as Guest'}
        </Button>
      </div>

      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        aria-label="Add menu item"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
          gap: '10px',
          padding: '14px',
          border: '1px solid var(--tf-color-border)',
          borderRadius: '10px',
          backgroundColor: 'var(--tf-color-surface-alt)',
        }}
      >
        <input
          aria-label="Dish name (English)"
          placeholder="Dish name (English)"
          value={newNameEn}
          onChange={(e) => {
            setNewNameEn(e.target.value);
          }}
          style={{ minHeight: '44px', padding: '8px' }}
          required
        />
        <input
          aria-label="Dish name (Hindi)"
          placeholder="Dish name (Hindi)"
          value={newNameHi}
          onChange={(e) => {
            setNewNameHi(e.target.value);
          }}
          style={{ minHeight: '44px', padding: '8px' }}
        />
        <input
          aria-label="Price (INR)"
          type="number"
          min="0"
          step="1"
          value={newPriceRupees}
          onChange={(e) => {
            setNewPriceRupees(e.target.value);
          }}
          style={{ minHeight: '44px', padding: '8px' }}
        />
        <select
          aria-label="New dish category"
          value={newCategoryId || categories[0]?.id || ''}
          onChange={(e) => {
            setNewCategoryId(e.target.value);
          }}
          style={{ minHeight: '44px', padding: '8px' }}
        >
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <input
            type="checkbox"
            checked={newVeg}
            onChange={(e) => {
              setNewVeg(e.target.checked);
            }}
          />
          Vegetarian
        </label>
        <select
          aria-label="Spice level"
          value={newSpice}
          onChange={(e) => {
            setNewSpice(Number(e.target.value));
          }}
          style={{ minHeight: '44px', padding: '8px' }}
        >
          {[0, 1, 2, 3, 4, 5].map((lvl) => (
            <option key={lvl} value={lvl}>
              Spice {lvl}/5
            </option>
          ))}
        </select>
        <Button type="submit">Add Dish</Button>
      </form>

      {onImportCsv !== undefined ? (
        <div
          style={{
            display: 'grid',
            gap: '8px',
            padding: '14px',
            borderRadius: '10px',
            border: '1px solid var(--tf-color-border)',
            maxWidth: '560px',
          }}
        >
          <label htmlFor="admin-csv-import" style={{ fontWeight: 600 }}>
            Bulk Import Menu CSV (sku,name,base_price_minor,currency,is_vegetarian,is_available)
          </label>
          <textarea
            id="admin-csv-import"
            rows={3}
            value={csvText}
            placeholder="sku,name,base_price_minor,currency,is_vegetarian,is_available"
            onChange={(e) => {
              setCsvText(e.target.value);
            }}
            style={{ padding: '8px', borderRadius: '8px', border: '1px solid var(--tf-color-border)' }}
          />
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <Button
              variant="secondary"
              onClick={() => {
                if (csvText.trim().length === 0) return;
                void onImportCsv(csvText.trim()).then((res) => {
                  setCsvStatus(`Imported ${res.createdCount} created, ${res.updatedCount} updated.`);
                });
              }}
            >
              Import CSV
            </Button>
            {csvStatus !== null ? <span role="status">{csvStatus}</span> : null}
          </div>
        </div>
      ) : null}

      <div style={{ display: 'grid', gap: '10px' }}>
        {filtered.map((item) => {
          const en = item.translations.find((t) => t.locale === 'en');
          const hi = item.translations.find((t) => t.locale === 'hi');
          const priceLabel = formatMinorCurrency(item.base_price_minor, item.currency, 'en-IN');

          return (
            <article
              key={item.id}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                padding: '14px',
                border: '1px solid var(--tf-color-border)',
                borderRadius: '10px',
                opacity: item.is_available ? 1 : 0.6,
              }}
            >
              <div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong>{en?.name ?? 'Unnamed'}</strong>
                  {hi !== undefined && <span style={{ color: 'var(--tf-color-text-muted)' }}>({hi.name})</span>}
                  <span>{priceLabel}</span>
                  <span>{item.is_vegetarian ? 'Veg' : 'Non-Veg'}</span>
                  {item.spice_level > 0 && <span>Spice {item.spice_level}/5</span>}
                </div>
                {previewGuest && en !== undefined && (
                  <p style={{ margin: '6px 0 0', fontSize: '0.9rem' }}>{en.description}</p>
                )}
                {item.allergens.length > 0 && (
                  <p style={{ margin: '4px 0 0', fontSize: '0.85rem', color: 'var(--tf-color-text-muted)' }}>
                    Allergens:{' '}
                    {item.allergens.map((a) => `${a.allergenCode} (${a.level})`).join(', ')}
                  </p>
                )}
              </div>

              <Button
                variant={item.is_available ? 'secondary' : 'danger'}
                onClick={() => {
                  void onToggle86(item.id, !item.is_available);
                }}
              >
                {item.is_available ? '86 (Mark Out of Stock)' : 'Restore Available'}
              </Button>
            </article>
          );
        })}
      </div>
    </section>
  );
}
