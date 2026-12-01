'use client';

import { useEffect, useState } from 'react';
import {
  computeUnitPriceWithModifiers,
  formatMinorCurrency,
  translate,
  type SupportedLocale,
} from '@tableflow/shared/client';
import { Button } from '@tableflow/ui';
import type { PublicMenuItem, PublicModifierGroup } from '../lib/guest-api';

interface ItemDetailSheetProps {
  readonly item: PublicMenuItem;
  readonly modifierGroups: readonly PublicModifierGroup[];
  readonly excludedAllergens?: readonly string[];
  readonly currency: string;
  readonly locale: SupportedLocale;
  readonly onClose: () => void;
  readonly onAdd: (selection: {
    readonly itemId: string;
    readonly variantId: string | null;
    readonly modifierIds: readonly string[];
    readonly qty: number;
    readonly notes: string | null;
  }) => Promise<void>;
}

export function ItemDetailSheet({
  item,
  modifierGroups,
  excludedAllergens = [],
  currency,
  locale,
  onClose,
  onAdd,
}: ItemDetailSheetProps) {
  const attachedGroups = modifierGroups.filter((g) => item.modifierGroupIds.includes(g.id));
  const defaultVariant =
    item.variants.find((v) => v.isDefault) ?? item.variants[0] ?? null;

  const [variantId, setVariantId] = useState<string | null>(defaultVariant?.id ?? null);
  const [selectedByGroup, setSelectedByGroup] = useState<Record<string, string[]>>(() => {
    const initial: Record<string, string[]> = {};
    for (const g of attachedGroups) {
      const defaults = g.modifiers.filter((m) => m.isAvailable && m.isDefault).map((m) => m.id);
      if (defaults.length > 0) {
        initial[g.id] = defaults.slice(0, Math.max(1, g.maxSelect));
      } else if (g.required || g.minSelect >= 1) {
        const firstAvail = g.modifiers.find((m) => m.isAvailable);
        initial[g.id] = firstAvail !== undefined ? [firstAvail.id] : [];
      } else {
        initial[g.id] = [];
      }
    }
    return initial;
  });
  const [qty, setQty] = useState(1);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [allergenConfirmPending, setAllergenConfirmPending] = useState(false);

  const matchedExcludedAllergens = item.allergens
    .map((a) => a.code.toLowerCase())
    .filter((code) => excludedAllergens.some((ex) => ex.toLowerCase() === code));

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); };
  }, [onClose]);

  const selectedVariant = item.variants.find((v) => v.id === variantId) ?? null;
  const selectedModifierIds = Object.values(selectedByGroup).flat();
  const allMods = attachedGroups.flatMap((g) => g.modifiers);
  const selectedModifiers = selectedModifierIds
    .map((id) => allMods.find((m) => m.id === id))
    .filter((m): m is NonNullable<typeof m> => m !== undefined);

  const unitMinor = computeUnitPriceWithModifiers(
    item.basePriceMinor,
    selectedVariant !== null
      ? {
          priceDeltaMinor: selectedVariant.priceDeltaMinor,
          absolutePriceMinor: selectedVariant.absolutePriceMinor,
        }
      : null,
    selectedModifiers,
  );
  const totalMinor = unitMinor * qty;

  const toggleModifier = (group: PublicModifierGroup, modId: string) => {
    setSelectedByGroup((prev) => {
      const current = prev[group.id] ?? [];
      if (group.maxSelect === 1) {
        return { ...prev, [group.id]: [modId] };
      }
      if (current.includes(modId)) {
        return { ...prev, [group.id]: current.filter((id) => id !== modId) };
      }
      if (group.maxSelect > 0 && current.length >= group.maxSelect) {
        return prev;
      }
      return { ...prev, [group.id]: [...current, modId] };
    });
  };

  const handleSubmit = async () => {
    for (const g of attachedGroups) {
      const chosen = selectedByGroup[g.id]?.length ?? 0;
      const minNeed = Math.max(g.minSelect, g.required ? 1 : 0);
      if (chosen < minNeed) {
        setFormError(`Please choose at least ${minNeed} option(s) for ${g.name}.`);
        return;
      }
    }
    if (matchedExcludedAllergens.length > 0 && !allergenConfirmPending) {
      setAllergenConfirmPending(true);
      return;
    }
    setAllergenConfirmPending(false);
    setFormError(null);
    setSubmitting(true);
    try {
      await onAdd({
        itemId: item.id,
        variantId,
        modifierIds: selectedModifierIds,
        qty,
        notes: notes.trim().length > 0 ? notes.trim() : null,
      });
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to add item');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="item-sheet-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 40,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '520px',
          maxHeight: '90vh',
          overflowY: 'auto',
          backgroundColor: 'var(--tf-color-surface)',
          borderTopLeftRadius: '16px',
          borderTopRightRadius: '16px',
          padding: '20px',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <h2 id="item-sheet-title" style={{ margin: 0, fontSize: '1.25rem' }}>
              {item.name}
            </h2>
            <p style={{ margin: '6px 0 0', fontSize: '0.9rem', color: 'var(--tf-color-text-muted)' }}>
              {item.description}
            </p>
          </div>
          <Button variant="secondary" onClick={onClose} aria-label="Close dish details">
            ✕
          </Button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '10px', fontSize: '0.8rem' }}>
          <span>~{Math.round(item.prepTimeS / 60)} min</span>
          {item.calories !== null ? <span>· {item.calories} kcal</span> : null}
          {item.requiresAgeCheck ? (
            <span style={{ fontWeight: 700, color: '#991b1b' }}>
              · 21+ (ID verification required at service)
            </span>
          ) : null}
          {item.allergens.length > 0 ? (
            <span style={{ color: '#9a3412', fontWeight: 600 }}>
              · Allergens: {item.allergens.map((a) => `${a.code}${a.level === 'may_contain' ? ' (traces)' : ''}`).join(', ')}
            </span>
          ) : null}
        </div>
        {matchedExcludedAllergens.length > 0 ? (
          <div
            role="alert"
            style={{
              marginTop: '10px',
              padding: '8px 10px',
              borderRadius: '8px',
              backgroundColor: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#991b1b',
              fontSize: '0.85rem',
              fontWeight: 600,
            }}
          >
            Allergen warning: Contains {matchedExcludedAllergens.join(', ')} from your excluded profile.
          </div>
        ) : null}

        {item.variants.length > 0 ? (
          <fieldset style={{ marginTop: '16px', padding: '12px', borderRadius: '10px', border: '1px solid var(--tf-color-border)' }}>
            <legend style={{ fontWeight: 600, padding: '0 6px' }}>Portion / Size</legend>
            {item.variants.map((v) => (
              <label
                key={v.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  minHeight: '44px',
                  cursor: 'pointer',
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="radio"
                    name="dish-variant"
                    checked={variantId === v.id}
                    onChange={() => { setVariantId(v.id); }}
                  />
                  {v.name}
                </span>
                <span>
                  {v.absolutePriceMinor !== null
                    ? formatMinorCurrency(v.absolutePriceMinor, currency)
                    : (v.priceDeltaMinor ?? 0) === 0
                      ? 'Included'
                      : `${(v.priceDeltaMinor ?? 0) > 0 ? '+' : ''}${formatMinorCurrency(
                          v.priceDeltaMinor ?? 0,
                          currency,
                        )}`}
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}

        {attachedGroups.map((group) => (
          <fieldset
            key={group.id}
            style={{ marginTop: '14px', padding: '12px', borderRadius: '10px', border: '1px solid var(--tf-color-border)' }}
          >
            <legend style={{ fontWeight: 600, padding: '0 6px' }}>
              {group.name} {group.required || group.minSelect > 0 ? '(Required)' : `(Up to ${group.maxSelect})`}
            </legend>
            {group.modifiers.map((mod) => {
              const checked = (selectedByGroup[group.id] ?? []).includes(mod.id);
              return (
                <label
                  key={mod.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    minHeight: '44px',
                    opacity: mod.isAvailable ? 1 : 0.5,
                    cursor: mod.isAvailable ? 'pointer' : 'not-allowed',
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <input
                      type={group.maxSelect === 1 ? 'radio' : 'checkbox'}
                      name={`mod-${group.id}`}
                      checked={checked}
                      disabled={!mod.isAvailable}
                      onChange={() => { toggleModifier(group, mod.id); }}
                    />
                    {mod.name}
                  </span>
                  <span>
                    {mod.priceDeltaMinor > 0
                      ? `+${formatMinorCurrency(mod.priceDeltaMinor, currency)}`
                      : 'Free'}
                  </span>
                </label>
              );
            })}
          </fieldset>
        ))}

        <div style={{ marginTop: '14px' }}>
          <label htmlFor="dish-notes" style={{ display: 'block', fontWeight: 600, marginBottom: '6px' }}>
            Special instructions
          </label>
          <textarea
            id="dish-notes"
            rows={2}
            maxLength={240}
            value={notes}
            onChange={(e) => { setNotes(e.target.value); }}
            placeholder="Less oil, no onions, extra lemon…"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '10px',
              borderRadius: '8px',
              border: '1px solid var(--tf-color-border)',
              fontFamily: 'inherit',
            }}
          />
        </div>

        {allergenConfirmPending ? (
          <div
            role="alertdialog"
            aria-label="Confirm adding allergen-flagged item"
            style={{
              marginTop: '10px',
              padding: '10px',
              borderRadius: '8px',
              backgroundColor: '#fef2f2',
              border: '1px solid #dc2626',
              color: '#991b1b',
              display: 'grid',
              gap: '8px',
            }}
          >
            <strong>Confirm adding dish with excluded allergen ({matchedExcludedAllergens.join(', ')})?</strong>
            <div style={{ display: 'flex', gap: '8px' }}>
              <Button variant="danger" onClick={() => void handleSubmit()}>
                Confirm Add Anyway
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setAllergenConfirmPending(false);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : null}

        {formError !== null ? (
          <p role="alert" style={{ color: '#b91c1c', marginTop: '10px', fontSize: '0.9rem' }}>
            {formError}
          </p>
        ) : null}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            marginTop: '18px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Button
              variant="secondary"
              aria-label="Decrease quantity"
              onClick={() => { setQty((q) => Math.max(1, q - 1)); }}
            >
              −
            </Button>
            <span aria-live="polite" style={{ minWidth: '24px', textAlign: 'center', fontWeight: 700 }}>
              {qty}
            </span>
            <Button
              variant="secondary"
              aria-label="Increase quantity"
              onClick={() => { setQty((q) => Math.min(item.maxPerOrder ?? 20, q + 1)); }}
            >
              +
            </Button>
          </div>
          <Button
            variant="primary"
            loading={submitting}
            onClick={() => void handleSubmit()}
            style={{ flex: 1 }}
          >
            {translate(locale, 'guest.addToCart')} · {formatMinorCurrency(totalMinor, currency)}
          </Button>
        </div>
      </div>
    </div>
  );
}
