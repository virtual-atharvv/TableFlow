export interface RoutingRuleMatch {
  readonly itemId?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly course?: number | undefined;
  readonly tag?: string | undefined;
}

export interface RoutingRuleSpec {
  readonly id: string;
  readonly stationId: string;
  readonly priority: number;
  readonly match: RoutingRuleMatch;
}

export interface RouteableOrderItem {
  readonly itemId: string;
  readonly categoryId: string;
  readonly course: number;
  readonly badges: readonly string[];
  readonly itemStationId: string | null;
}

function matchesRule(item: RouteableOrderItem, match: RoutingRuleMatch): boolean {
  if (match.itemId !== undefined && match.itemId !== item.itemId) {
    return false;
  }
  if (match.categoryId !== undefined && match.categoryId !== item.categoryId) {
    return false;
  }
  if (match.course !== undefined && match.course !== item.course) {
    return false;
  }
  if (match.tag !== undefined && !item.badges.includes(match.tag)) {
    return false;
  }
  return true;
}

/**
 * Resolves the target kitchen station for an order item:
 * 1. Lowest-priority matching venue routing rule (ordered ascending by priority)
 * 2. The dish's own default `station_id`
 * 3. Fallback Expo station ID (if any)
 */
export function evaluateStationRouting(
  item: RouteableOrderItem,
  rules: readonly RoutingRuleSpec[],
  fallbackExpoStationId: string | null,
): string | null {
  const ordered = [...rules].sort((a, b) => a.priority - b.priority);
  for (const rule of ordered) {
    if (matchesRule(item, rule.match)) {
      return rule.stationId;
    }
  }
  if (item.itemStationId !== null) {
    return item.itemStationId;
  }
  return fallbackExpoStationId;
}
