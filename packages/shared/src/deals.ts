import { isScheduleActive } from './catalog.js';
import type {
  AppliedDealDetail,
  DealSimulateItem,
  DealSimulateResponse,
  DealType,
} from './schemas/admin.js';

export interface EvaluableDeal {
  readonly id: string;
  readonly name: string;
  readonly type: DealType;
  readonly rule: Readonly<Record<string, unknown>>;
  readonly schedule?: unknown;
  readonly stackable: boolean;
  readonly priority: number;
  readonly activeFrom?: Date | string | null | undefined;
  readonly activeTo?: Date | string | null | undefined;
  readonly autoApply?: boolean | undefined;
  readonly deletedAt?: Date | string | null | undefined;
}

function readNum(rule: Readonly<Record<string, unknown>>, key: string, fallback = 0): number {
  const raw = rule[key];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function readStrArray(rule: Readonly<Record<string, unknown>>, key: string): string[] {
  const raw = rule[key];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((v): v is string => typeof v === 'string' && v.length > 0);
}

function isWithinDateBounds(deal: EvaluableDeal, atUtc: Date): boolean {
  if (deal.deletedAt !== null && deal.deletedAt !== undefined) {
    return false;
  }
  const atMs = atUtc.getTime();
  if (deal.activeFrom !== null && deal.activeFrom !== undefined) {
    const startMs =
      deal.activeFrom instanceof Date ? deal.activeFrom.getTime() : Date.parse(deal.activeFrom);
    if (Number.isFinite(startMs) && atMs < startMs) {
      return false;
    }
  }
  if (deal.activeTo !== null && deal.activeTo !== undefined) {
    const endMs =
      deal.activeTo instanceof Date ? deal.activeTo.getTime() : Date.parse(deal.activeTo);
    if (Number.isFinite(endMs) && atMs > endMs) {
      return false;
    }
  }
  return true;
}

function extractPercentBps(rule: Readonly<Record<string, unknown>>): number {
  const bpsRaw = readNum(rule, 'percentBps', -1);
  if (bpsRaw >= 0) {
    return Math.min(10000, Math.round(bpsRaw));
  }
  const discountBpsRaw = readNum(rule, 'discountBps', -1);
  if (discountBpsRaw >= 0) {
    return Math.min(10000, Math.round(discountBpsRaw));
  }
  const pctRaw = readNum(rule, 'percentOff', 0);
  return Math.max(0, Math.min(10000, Math.round(pctRaw * 100)));
}

function filterEligibleItems(
  items: readonly DealSimulateItem[],
  rule: Readonly<Record<string, unknown>>,
): readonly DealSimulateItem[] {
  const itemIds = readStrArray(rule, 'itemIds');
  const category = typeof rule['category'] === 'string' ? rule['category'].toLowerCase() : null;
  const categories = readStrArray(rule, 'categories').map((c) => c.toLowerCase());

  if (itemIds.length === 0 && category === null && categories.length === 0) {
    return items;
  }

  const itemSet = new Set(itemIds);
  const catSet = new Set(category !== null ? [category, ...categories] : categories);

  return items.filter((item) => {
    if (itemSet.size > 0 && itemSet.has(item.itemId)) {
      return true;
    }
    if (catSet.size > 0 && catSet.has(item.categoryName.toLowerCase())) {
      return true;
    }
    return false;
  });
}

function computeSingleDealDiscount(
  deal: EvaluableDeal,
  items: readonly DealSimulateItem[],
  cartSubtotalMinor: number,
): { readonly discountMinor: number; readonly reason: string } {
  const rule = deal.rule;
  const minSub = Math.max(0, Math.round(readNum(rule, 'minSubtotalMinor', 0)));
  if (cartSubtotalMinor < minSub) {
    return { discountMinor: 0, reason: 'Minimum cart subtotal not reached' };
  }

  switch (deal.type) {
    case 'percent':
    case 'happy_hour_price': {
      const bps = extractPercentBps(rule);
      if (bps <= 0) {
        return { discountMinor: 0, reason: 'No percent configured' };
      }
      const eligible = filterEligibleItems(items, rule);
      const eligibleSum = eligible.reduce((acc, i) => acc + i.unitPriceMinor * i.qty, 0);
      const discountMinor = Math.min(eligibleSum, Math.round((eligibleSum * bps) / 10000));
      return {
        discountMinor,
        reason: `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}% off eligible items`,
      };
    }

    case 'amount': {
      const off = Math.max(0, Math.round(readNum(rule, 'amountOffMinor', 0)));
      const discountMinor = Math.min(cartSubtotalMinor, off);
      return { discountMinor, reason: 'Fixed amount off cart' };
    }

    case 'bogo': {
      const buyQty = Math.max(1, Math.round(readNum(rule, 'buyQty', 1)));
      const getQty = Math.max(1, Math.round(readNum(rule, 'getQty', 1)));
      const bps = readNum(rule, 'discountBps', -1) >= 0 ? extractPercentBps(rule) : 10000;
      const eligible = filterEligibleItems(items, rule);
      const unitPrices: number[] = [];
      for (const item of eligible) {
        for (let i = 0; i < item.qty; i += 1) {
          unitPrices.push(item.unitPriceMinor);
        }
      }
      unitPrices.sort((a, b) => a - b); // lowest priced unit discounted per group
      const groupSize = buyQty + getQty;
      const groups = Math.floor(unitPrices.length / groupSize);
      const freeUnits = groups * getQty;
      let rawDiscount = 0;
      for (let i = 0; i < freeUnits; i += 1) {
        const price = unitPrices[i] ?? 0;
        rawDiscount += Math.round((price * bps) / 10000);
      }
      return {
        discountMinor: Math.min(cartSubtotalMinor, rawDiscount),
        reason: `Buy ${buyQty} get ${getQty} (${groups}x matched)`,
      };
    }

    case 'bundle_fixed_price':
    case 'bundle': {
      const reqCats = readStrArray(rule, 'categories').map((c) => c.toLowerCase());
      const reqItemIds = readStrArray(rule, 'requiredItemIds');
      const unitBuckets: Array<number[]> = [];

      for (const cat of reqCats) {
        const prices: number[] = [];
        for (const item of items) {
          if (item.categoryName.toLowerCase() === cat) {
            for (let i = 0; i < item.qty; i += 1) {
              prices.push(item.unitPriceMinor);
            }
          }
        }
        prices.sort((a, b) => b - a);
        unitBuckets.push(prices);
      }
      for (const reqId of reqItemIds) {
        const prices: number[] = [];
        for (const item of items) {
          if (item.itemId === reqId) {
            for (let i = 0; i < item.qty; i += 1) {
              prices.push(item.unitPriceMinor);
            }
          }
        }
        prices.sort((a, b) => b - a);
        unitBuckets.push(prices);
      }

      if (unitBuckets.length === 0) {
        return { discountMinor: 0, reason: 'No bundle requirements' };
      }

      const bundleCount = Math.min(...unitBuckets.map((b) => b.length));
      if (bundleCount <= 0) {
        return { discountMinor: 0, reason: 'Bundle items missing' };
      }

      const fixedPriceMinor = readNum(rule, 'fixedPriceMinor', -1);
      const explicitDiscount = readNum(rule, 'discountMinor', 0);
      let totalDiscount = 0;
      for (let k = 0; k < bundleCount; k += 1) {
        const bundleNormalSum = unitBuckets.reduce((acc, b) => acc + (b[k] ?? 0), 0);
        if (fixedPriceMinor >= 0) {
          totalDiscount += Math.max(0, bundleNormalSum - Math.round(fixedPriceMinor));
        } else {
          totalDiscount += Math.min(bundleNormalSum, Math.max(0, Math.round(explicitDiscount)));
        }
      }
      return {
        discountMinor: Math.min(cartSubtotalMinor, totalDiscount),
        reason: `${bundleCount}x bundle matched`,
      };
    }

    case 'free_item_threshold': {
      const thresholdMinor = Math.max(0, Math.round(readNum(rule, 'thresholdMinor', 0)));
      const giftValueMinor = Math.max(0, Math.round(readNum(rule, 'giftValueMinor', 0)));
      if (cartSubtotalMinor < thresholdMinor || giftValueMinor <= 0) {
        return { discountMinor: 0, reason: 'Threshold not met' };
      }
      return {
        discountMinor: Math.min(cartSubtotalMinor, giftValueMinor),
        reason: 'Threshold free gift unlocked',
      };
    }
  }
}

/**
 * Pure, deterministic deal rule evaluator.
 * Evaluates schedule + bounds + rule math and applies stacking priority strictly within [0, subtotal].
 */
export function evaluateCartDeals(
  deals: readonly EvaluableDeal[],
  items: readonly DealSimulateItem[],
  opts: { readonly atUtc: Date; readonly venueTimeZone: string },
): DealSimulateResponse {
  const originalSubtotalMinor = items.reduce(
    (acc, item) => acc + Math.max(0, item.unitPriceMinor) * Math.max(0, item.qty),
    0,
  );
  if (originalSubtotalMinor === 0 || deals.length === 0) {
    return {
      originalSubtotalMinor,
      totalDiscountMinor: 0,
      finalSubtotalMinor: originalSubtotalMinor,
      appliedDeals: [],
    };
  }

  const eligible = deals
    .filter(
      (d) =>
        isWithinDateBounds(d, opts.atUtc) &&
        isScheduleActive(d.schedule ?? {}, opts.atUtc, opts.venueTimeZone),
    )
    .map((d) => {
      const evalRes = computeSingleDealDiscount(d, items, originalSubtotalMinor);
      return { deal: d, ...evalRes };
    })
    .filter((candidate) => candidate.discountMinor > 0)
    .sort((a, b) => {
      if (b.deal.priority !== a.deal.priority) {
        return b.deal.priority - a.deal.priority;
      }
      if (b.discountMinor !== a.discountMinor) {
        return b.discountMinor - a.discountMinor;
      }
      return a.deal.id.localeCompare(b.deal.id);
    });

  const appliedDeals: AppliedDealDetail[] = [];
  let remainingMinor = originalSubtotalMinor;

  for (const candidate of eligible) {
    if (remainingMinor <= 0) {
      break;
    }
    if (!candidate.deal.stackable) {
      if (appliedDeals.length > 0) {
        continue;
      }
      const cap = Math.min(remainingMinor, candidate.discountMinor);
      appliedDeals.push({
        dealId: candidate.deal.id,
        dealName: candidate.deal.name,
        type: candidate.deal.type,
        discountMinor: cap,
        reason: candidate.reason,
      });
      remainingMinor -= cap;
      break;
    }

    const cap = Math.min(remainingMinor, candidate.discountMinor);
    if (cap > 0) {
      appliedDeals.push({
        dealId: candidate.deal.id,
        dealName: candidate.deal.name,
        type: candidate.deal.type,
        discountMinor: cap,
        reason: candidate.reason,
      });
      remainingMinor -= cap;
    }
  }

  const totalDiscountMinor = appliedDeals.reduce((acc, d) => acc + d.discountMinor, 0);
  return {
    originalSubtotalMinor,
    totalDiscountMinor,
    finalSubtotalMinor: originalSubtotalMinor - totalDiscountMinor,
    appliedDeals,
  };
}
