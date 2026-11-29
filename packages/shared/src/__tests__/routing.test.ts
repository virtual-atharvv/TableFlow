import { describe, expect, it } from 'vitest';
import { evaluateStationRouting, type RoutingRuleSpec } from '../routing.js';

describe('evaluateStationRouting', () => {
  const baseItem = {
    itemId: 'item-1',
    categoryId: 'cat-starters',
    course: 1,
    badges: ['popular', 'grill'],
    itemStationId: 'station-default',
  };

  it('picks lowest-priority matching rule before item default or expo fallback', () => {
    const rules: RoutingRuleSpec[] = [
      { id: 'r2', stationId: 'station-cold', priority: 20, match: { categoryId: 'cat-starters' } },
      { id: 'r1', stationId: 'station-tandoor', priority: 10, match: { itemId: 'item-1', course: 1 } },
    ];
    expect(evaluateStationRouting(baseItem, rules, 'station-expo')).toBe('station-tandoor');
  });

  it('supports tag matching and course mismatch skips', () => {
    const rules: RoutingRuleSpec[] = [
      { id: 'r1', stationId: 'station-vip', priority: 1, match: { tag: 'grill', course: 2 } },
      { id: 'r2', stationId: 'station-grill', priority: 2, match: { tag: 'grill', course: 1 } },
    ];
    expect(evaluateStationRouting(baseItem, rules, 'station-expo')).toBe('station-grill');
  });

  it('falls back to item default station and then expo station when no rule matches', () => {
    const rules: RoutingRuleSpec[] = [
      { id: 'r1', stationId: 'station-bar', priority: 1, match: { categoryId: 'cat-bev' } },
      { id: 'r2', stationId: 'station-other-item', priority: 2, match: { itemId: 'item-999' } },
      { id: 'r3', stationId: 'station-cold-tag', priority: 3, match: { tag: 'dessert' } },
    ];
    expect(evaluateStationRouting(baseItem, rules, 'station-expo')).toBe('station-default');
    expect(
      evaluateStationRouting({ ...baseItem, itemStationId: null }, rules, 'station-expo'),
    ).toBe('station-expo');
  });
});
