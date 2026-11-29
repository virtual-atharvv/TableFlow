import { describe, expect, it } from 'vitest';
import {
  enqueueOfflineCartMutation,
  readOfflineValue,
  writeOfflineValue,
} from './offline-store.js';

describe('offline-store (localStorage & memory fallback)', () => {
  it('stores, reads, and enqueues offline cart mutations safely when indexedDB is unavailable', async () => {
    window.localStorage.clear();

    expect(await readOfflineValue('missing_key')).toBeNull();

    await writeOfflineValue('prefs', { locale: 'ar', theme: 'warm' });
    expect(await readOfflineValue<{ locale: string }>('prefs')).toEqual({
      locale: 'ar',
      theme: 'warm',
    });

    const list1 = await enqueueOfflineCartMutation('sess-1', {
      id: 'm1',
      itemId: 'item-1',
      variantId: null,
      modifierIds: [],
      qty: 2,
      notes: 'Less spice',
    });
    expect(list1).toHaveLength(1);

    const list2 = await enqueueOfflineCartMutation('sess-1', {
      id: 'm2',
      itemId: 'item-2',
      variantId: null,
      modifierIds: [],
      qty: 1,
      notes: null,
    });
    expect(list2).toHaveLength(2);
    expect(list2[1]?.itemId).toBe('item-2');
  });
});
