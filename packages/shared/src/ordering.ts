import type { CartValidationIssue } from './schemas/ordering.js';

export interface PriceableVariant {
  readonly priceDeltaMinor: number | null;
  readonly absolutePriceMinor: number | null;
}

export interface PriceableModifier {
  readonly id: string;
  readonly groupId: string;
  readonly name: string;
  readonly priceDeltaMinor: number;
  readonly isAvailable: boolean;
}

export interface AttachedModifierGroup {
  readonly id: string;
  readonly name: string;
  readonly minSelect: number;
  readonly maxSelect: number;
  readonly required: boolean;
  readonly modifiers: readonly PriceableModifier[];
}

export function computeVariantUnitPrice(
  basePriceMinor: number,
  variant: PriceableVariant | null,
): number {
  if (variant === null) {
    return Math.max(0, basePriceMinor);
  }
  if (variant.absolutePriceMinor !== null) {
    return Math.max(0, variant.absolutePriceMinor);
  }
  return Math.max(0, basePriceMinor + (variant.priceDeltaMinor ?? 0));
}

export function computeUnitPriceWithModifiers(
  basePriceMinor: number,
  variant: PriceableVariant | null,
  modifiers: readonly Pick<PriceableModifier, 'priceDeltaMinor'>[],
): number {
  let total = computeVariantUnitPrice(basePriceMinor, variant);
  for (const mod of modifiers) {
    total += mod.priceDeltaMinor;
  }
  return Math.max(0, total);
}

export function computeLineTaxBreakdown(
  lineTotalMinor: number,
  taxRateBps: number,
  taxInclusive: boolean,
): { readonly netMinor: number; readonly taxMinor: number; readonly grossMinor: number } {
  const safeLine = Math.max(0, lineTotalMinor);
  const safeRate = Math.max(0, taxRateBps);
  if (taxInclusive) {
    const netMinor = Math.round((safeLine * 10000) / (10000 + safeRate));
    return {
      netMinor,
      taxMinor: safeLine - netMinor,
      grossMinor: safeLine,
    };
  }
  const taxMinor = Math.round((safeLine * safeRate) / 10000);
  return {
    netMinor: safeLine,
    taxMinor,
    grossMinor: safeLine + taxMinor,
  };
}

export function validateModifierSelections(
  groups: readonly AttachedModifierGroup[],
  selectedModifierIds: readonly string[],
  itemId: string,
  itemName: string,
): {
  readonly valid: boolean;
  readonly selectedModifiers: readonly PriceableModifier[];
  readonly issues: readonly CartValidationIssue[];
} {
  const modifierMap = new Map<string, PriceableModifier>();
  for (const g of groups) {
    for (const m of g.modifiers) {
      modifierMap.set(m.id, m);
    }
  }

  const issues: CartValidationIssue[] = [];
  const selectedModifiers: PriceableModifier[] = [];
  const countsByGroup = new Map<string, number>();

  for (const modId of selectedModifierIds) {
    const mod = modifierMap.get(modId);
    if (mod === undefined) {
      issues.push({
        code: 'modifier_unavailable',
        itemId,
        itemName,
        message: `Selected modifier ${modId} does not belong to ${itemName}`,
      });
      continue;
    }
    if (!mod.isAvailable) {
      issues.push({
        code: 'modifier_unavailable',
        itemId,
        itemName,
        message: `Modifier "${mod.name}" on ${itemName} is currently unavailable`,
      });
    }
    selectedModifiers.push(mod);
    countsByGroup.set(mod.groupId, (countsByGroup.get(mod.groupId) ?? 0) + 1);
  }

  for (const g of groups) {
    const selectedCount = countsByGroup.get(g.id) ?? 0;
    const minRequired = Math.max(g.minSelect, g.required ? 1 : 0);
    if (selectedCount < minRequired) {
      issues.push({
        code: 'missing_required_modifier',
        itemId,
        itemName,
        message: `Select at least ${minRequired} option(s) from "${g.name}" for ${itemName}`,
      });
    }
    if (g.maxSelect > 0 && selectedCount > g.maxSelect) {
      issues.push({
        code: 'too_many_modifiers',
        itemId,
        itemName,
        message: `Select at most ${g.maxSelect} option(s) from "${g.name}" for ${itemName}`,
      });
    }
  }

  return {
    valid: issues.length === 0,
    selectedModifiers,
    issues,
  };
}

export function formatOrderNumber(sequenceNumber: number): string {
  const safe = Math.max(1, Math.trunc(sequenceNumber));
  return `#${String(safe).padStart(4, '0')}`;
}
