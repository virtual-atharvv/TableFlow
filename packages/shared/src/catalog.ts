import { z } from 'zod';

export const ScheduleWindowSchema = z.object({
  days: z.array(z.number().int().min(0).max(6)).min(1),
  start: z.string().regex(/^\d{2}:\d{2}$/, 'Expected HH:MM'),
  end: z.string().regex(/^\d{2}:\d{2}$/, 'Expected HH:MM'),
});

export const MenuScheduleSchema = z.object({
  always: z.boolean().optional(),
  windows: z.array(ScheduleWindowSchema).optional(),
});

export type ScheduleWindow = z.infer<typeof ScheduleWindowSchema>;
export type MenuSchedule = z.infer<typeof MenuScheduleSchema>;

const WEEKDAY_TO_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function parseHhMmToMinutes(hhmm: string): number {
  const [hhStr, mmStr] = hhmm.split(':');
  const hh = Number(hhStr ?? '0');
  const mm = Number(mmStr ?? '0');
  return hh * 60 + mm;
}

export function getVenueLocalClock(
  atUtc: Date,
  timeZone: string,
): { readonly dayOfWeek: number; readonly minutesSinceMidnight: number } {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(atUtc);
  let weekdayStr = 'Sun';
  let hour = 0;
  let minute = 0;

  for (const part of parts) {
    if (part.type === 'weekday') {
      weekdayStr = part.value;
    } else if (part.type === 'hour') {
      const parsedHour = Number(part.value);
      hour = parsedHour === 24 ? 0 : parsedHour;
    } else if (part.type === 'minute') {
      minute = Number(part.value);
    }
  }

  return {
    dayOfWeek: WEEKDAY_TO_INDEX[weekdayStr] ?? 0,
    minutesSinceMidnight: hour * 60 + minute,
  };
}

/**
 * Pure schedule evaluator using venue IANA timezone (DST-safe).
 * Supports same-day windows (16:00-19:00) and overnight windows (22:00-02:00).
 */
export function isScheduleActive(
  rawSchedule: unknown,
  atUtc: Date,
  venueTimeZone: string,
): boolean {
  const parsed = MenuScheduleSchema.safeParse(rawSchedule ?? {});
  if (!parsed.success) {
    return false;
  }
  const schedule = parsed.data;
  if (schedule.always === true || schedule.windows === undefined || schedule.windows.length === 0) {
    return true;
  }

  const { dayOfWeek, minutesSinceMidnight } = getVenueLocalClock(atUtc, venueTimeZone);
  const prevDay = (dayOfWeek + 6) % 7;

  for (const win of schedule.windows) {
    const startMin = parseHhMmToMinutes(win.start);
    const endMin = parseHhMmToMinutes(win.end);

    if (startMin === endMin) {
      if (win.days.includes(dayOfWeek)) {
        return true;
      }
      continue;
    }

    if (startMin < endMin) {
      if (
        win.days.includes(dayOfWeek) &&
        minutesSinceMidnight >= startMin &&
        minutesSinceMidnight < endMin
      ) {
        return true;
      }
    } else {
      // Overnight window e.g. 22:00 - 02:00
      if (win.days.includes(dayOfWeek) && minutesSinceMidnight >= startMin) {
        return true;
      }
      if (win.days.includes(prevDay) && minutesSinceMidnight < endMin) {
        return true;
      }
    }
  }

  return false;
}

export interface TranslationEntry {
  readonly locale: string;
  readonly name: string;
  readonly description: string;
}

/**
 * Translation fallback chain (§8 F2): requested -> venue default -> first available.
 */
export function resolveTranslation(
  entries: readonly TranslationEntry[],
  requestedLocale: string,
  defaultLocale: string,
): TranslationEntry {
  const req = entries.find((e) => e.locale === requestedLocale);
  if (req !== undefined) {
    return req;
  }
  const def = entries.find((e) => e.locale === defaultLocale);
  if (def !== undefined) {
    return def;
  }
  const first = entries[0];
  if (first !== undefined) {
    return first;
  }
  return { locale: defaultLocale, name: 'Unnamed Item', description: '' };
}

export interface ItemAllergenEntry {
  readonly allergenCode: string;
  readonly level: 'contains' | 'may_contain';
}

export interface AllergenEvaluation {
  readonly flagged: boolean;
  readonly severity: 'safe' | 'may_contain' | 'contains';
  readonly matchedAllergens: readonly string[];
}

export function evaluateItemAllergens(
  itemAllergens: readonly ItemAllergenEntry[],
  modifierAllergenOverrides: readonly string[],
  excludedAllergens: readonly string[],
): AllergenEvaluation {
  if (excludedAllergens.length === 0) {
    return { flagged: false, severity: 'safe', matchedAllergens: [] };
  }

  const excludedSet = new Set(excludedAllergens.map((a) => a.toLowerCase()));
  const matched = new Set<string>();
  let hasContains = false;

  for (const entry of itemAllergens) {
    const code = entry.allergenCode.toLowerCase();
    if (excludedSet.has(code)) {
      matched.add(code);
      if (entry.level === 'contains') {
        hasContains = true;
      }
    }
  }

  for (const modCode of modifierAllergenOverrides) {
    const code = modCode.toLowerCase();
    if (excludedSet.has(code)) {
      matched.add(code);
      hasContains = true;
    }
  }

  if (matched.size === 0) {
    return { flagged: false, severity: 'safe', matchedAllergens: [] };
  }

  return {
    flagged: true,
    severity: hasContains ? 'contains' : 'may_contain',
    matchedAllergens: Array.from(matched).sort(),
  };
}

export { fuzzyMatchesQuery } from './client.js';

export function describeNextScheduleWindow(
  rawSchedule: unknown,
  atUtc: Date,
  venueTimeZone: string,
): string | null {
  const parsed = MenuScheduleSchema.safeParse(rawSchedule ?? {});
  if (!parsed.success || parsed.data.windows === undefined || parsed.data.windows.length === 0) {
    return null;
  }
  const { dayOfWeek, minutesSinceMidnight } = getVenueLocalClock(atUtc, venueTimeZone);
  const todayCandidates = parsed.data.windows
    .filter((w) => w.days.includes(dayOfWeek) && parseHhMmToMinutes(w.start) > minutesSinceMidnight)
    .sort((a, b) => parseHhMmToMinutes(a.start) - parseHhMmToMinutes(b.start));
  const nextToday = todayCandidates[0];
  if (nextToday !== undefined) {
    return `Available from ${nextToday.start}`;
  }
  const firstWindow = parsed.data.windows[0];
  return firstWindow !== undefined ? `Opens at ${firstWindow.start}` : null;
}
