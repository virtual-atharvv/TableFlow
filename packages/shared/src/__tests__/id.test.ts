import { describe, expect, it } from 'vitest';
import { isValidUuid, isValidUuidV7, UuidSchema, UuidV7Schema, uuidv7 } from '../id.js';

describe('id utilities', () => {
  it('generates valid monotonic UUIDv7 identifiers', () => {
    const ids: string[] = [];
    for (let i = 0; i < 50; i += 1) {
      ids.push(uuidv7(1_700_000_000_000));
    }

    for (let i = 0; i < ids.length; i += 1) {
      const current = ids[i] ?? '';
      expect(isValidUuid(current)).toBe(true);
      expect(isValidUuidV7(current)).toBe(true);
      expect(UuidSchema.safeParse(current).success).toBe(true);
      expect(UuidV7Schema.safeParse(current).success).toBe(true);
      if (i > 0) {
        expect(current > (ids[i - 1] ?? '')).toBe(true);
      }
    }
  });

  it('advances timestamp when sequence overflows 12 bits', () => {
    const base = 1_750_000_000_000;
    let prev = uuidv7(base);
    for (let i = 0; i < 4100; i += 1) {
      const next = uuidv7(base);
      expect(next.slice(0, 13) >= prev.slice(0, 13)).toBe(true);
      prev = next;
    }
    const later = uuidv7(base + 100);
    expect(later > prev).toBe(true);
  });

  it('rejects non-v7 or malformed UUIDs', () => {
    expect(isValidUuid('not-a-uuid')).toBe(false);
    expect(isValidUuidV7('00000000-0000-4000-8000-000000000000')).toBe(false);
    expect(isValidUuid('00000000-0000-4000-8000-000000000000')).toBe(true);
  });
});
