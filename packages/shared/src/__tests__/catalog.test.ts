import { describe, expect, it } from 'vitest';
import {
  describeNextScheduleWindow,
  evaluateItemAllergens,
  fuzzyMatchesQuery,
  isScheduleActive,
  resolveTranslation,
  type ItemAllergenEntry,
} from '../catalog.js';

describe('catalog schedule evaluation, translations, and allergens', () => {
  it('evaluates happy-hour schedule in Asia/Kolkata accurately', () => {
    const happyHour = {
      windows: [{ days: [1, 2, 3, 4, 5], start: '16:00', end: '19:00' }],
    };
    // 2026-11-30 is Monday. 11:00 UTC = 16:30 IST (active)
    expect(isScheduleActive(happyHour, new Date('2026-11-30T11:00:00.000Z'), 'Asia/Kolkata')).toBe(
      true,
    );
    // 14:00 UTC = 19:30 IST (ended)
    expect(isScheduleActive(happyHour, new Date('2026-11-30T14:00:00.000Z'), 'Asia/Kolkata')).toBe(
      false,
    );
    // 2026-11-29 is Sunday -> not active
    expect(isScheduleActive(happyHour, new Date('2026-11-29T11:00:00.000Z'), 'Asia/Kolkata')).toBe(
      false,
    );
  });

  it('handles overnight schedules across midnight and DST transitions accurately', () => {
    const lateNight = {
      windows: [{ days: [5, 6], start: '22:00', end: '02:00' }],
    };
    // Saturday 2026-11-28 23:00 in America/New_York (EST = UTC-5 -> 04:00Z next day)
    expect(
      isScheduleActive(lateNight, new Date('2026-11-29T04:00:00.000Z'), 'America/New_York'),
    ).toBe(true);
    // Sunday 2026-11-29 01:30 EST (= 06:30Z) -> still active from Saturday night window
    expect(
      isScheduleActive(lateNight, new Date('2026-11-29T06:30:00.000Z'), 'America/New_York'),
    ).toBe(true);
    // Sunday 02:30 EST -> closed
    expect(
      isScheduleActive(lateNight, new Date('2026-11-29T07:30:00.000Z'), 'America/New_York'),
    ).toBe(false);

    // DST transition day in America/New_York: 2026-03-08 (spring forward at 02:00 -> 03:00)
    // 16:00 EDT = 20:00Z (UTC-4), whereas in winter 16:00 EST = 21:00Z (UTC-5)
    const dinner = { windows: [{ days: [0], start: '16:00', end: '20:00' }] };
    expect(isScheduleActive(dinner, new Date('2026-03-08T20:05:00.000Z'), 'America/New_York')).toBe(
      true,
    );
    // 2026-11-01 fall back (EDT -> EST at 02:00): 16:00 EST = 21:00Z
    expect(isScheduleActive(dinner, new Date('2026-11-01T21:05:00.000Z'), 'America/New_York')).toBe(
      true,
    );
    expect(isScheduleActive(dinner, new Date('2026-11-01T20:30:00.000Z'), 'America/New_York')).toBe(
      false,
    );
  });

  it('handles always-on, malformed, and 24h equal start/end schedules', () => {
    expect(isScheduleActive({ always: true }, new Date(), 'UTC')).toBe(true);
    expect(isScheduleActive({}, new Date(), 'UTC')).toBe(true);
    expect(isScheduleActive({ windows: 'invalid' }, new Date(), 'UTC')).toBe(false);
    expect(
      isScheduleActive(
        { windows: [{ days: [6], start: '00:00', end: '00:00' }] },
        new Date('2026-11-28T12:00:00.000Z'),
        'UTC',
      ),
    ).toBe(true);
    // Equal start/end on non-matching day continues and returns false
    expect(
      isScheduleActive(
        { windows: [{ days: [1], start: '00:00', end: '00:00' }] },
        new Date('2026-11-28T12:00:00.000Z'),
        'UTC',
      ),
    ).toBe(false);
  });

  it('resolves translations following requested -> default -> first fallback chain', () => {
    const entries = [
      { locale: 'en', name: 'Paneer Tikka', description: 'Grilled cottage cheese' },
      { locale: 'hi', name: 'पनीर टिक्का', description: 'तंदूरी पनीर' },
    ];
    expect(resolveTranslation(entries, 'hi', 'en').name).toBe('पनीर टिक्का');
    expect(resolveTranslation(entries, 'fr', 'en').name).toBe('Paneer Tikka');
    const hiOnly = entries[1];
    if (hiOnly !== undefined) {
      expect(resolveTranslation([hiOnly], 'fr', 'de').name).toBe('पनीर टिक्का');
    }
    expect(resolveTranslation([], 'en', 'en').name).toBe('Unnamed Item');
  });

  it('evaluates allergen matrix accurately across contains, may_contain, and modifiers', () => {
    const dishAllergens: readonly ItemAllergenEntry[] = [
      { allergenCode: 'milk', level: 'contains' },
      { allergenCode: 'nuts', level: 'may_contain' },
    ];

    expect(evaluateItemAllergens(dishAllergens, [], [])).toEqual({
      flagged: false,
      severity: 'safe',
      matchedAllergens: [],
    });
    expect(evaluateItemAllergens(dishAllergens, [], ['gluten'])).toEqual({
      flagged: false,
      severity: 'safe',
      matchedAllergens: [],
    });
    expect(evaluateItemAllergens(dishAllergens, [], ['nuts'])).toEqual({
      flagged: true,
      severity: 'may_contain',
      matchedAllergens: ['nuts'],
    });
    expect(evaluateItemAllergens(dishAllergens, [], ['milk', 'nuts'])).toEqual({
      flagged: true,
      severity: 'contains',
      matchedAllergens: ['milk', 'nuts'],
    });
    expect(evaluateItemAllergens(dishAllergens, ['sesame'], ['sesame'])).toEqual({
      flagged: true,
      severity: 'contains',
      matchedAllergens: ['sesame'],
    });

    // Typo-tolerant trigram search & upcoming menu window description
    expect(fuzzyMatchesQuery('pneer', 'Smoked Paneer Tikka', 'Cottage cheese')).toBe(true);
    expect(fuzzyMatchesQuery('pizza', 'Smoked Paneer Tikka', 'Cottage cheese')).toBe(false);
    expect(
      describeNextScheduleWindow(
        { windows: [{ days: [1], start: '18:00', end: '22:00' }] },
        new Date('2026-11-30T11:00:00.000Z'),
        'Asia/Kolkata',
      ),
    ).toBe('Available from 18:00');
  });
});
