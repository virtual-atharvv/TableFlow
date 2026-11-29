import { describe, expect, it, vi } from 'vitest';
import {
  clearOfflineCartQueue,
  enqueueOfflineCartMutation,
  readOfflineCartQueue,
  readOfflineValue,
  writeOfflineValue,
} from './offline-store.js';

describe('offline-store (IndexedDB, localStorage & memory fallback)', () => {
  it('stores, reads, enqueues, and clears offline cart mutations via localStorage fallback', async () => {
    window.localStorage.clear();

    expect(await readOfflineValue('missing_key')).toBeNull();
    window.localStorage.setItem('bad_json_key', '{not-json');
    expect(await readOfflineValue('bad_json_key')).toBeNull();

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
    expect((await readOfflineCartQueue('sess-1'))[1]?.itemId).toBe('item-2');

    await clearOfflineCartQueue('sess-1');
    expect(await readOfflineCartQueue('sess-1')).toEqual([]);
  });

  it('exercises IndexedDB success and error paths cleanly when indexedDB is present', async () => {
    const kv = new Map<string, unknown>();
    const fakeIdb = {
      open: () => {
        const req: Record<string, unknown> = {
          result: {
            objectStoreNames: { contains: () => false },
            createObjectStore: vi.fn(),
            transaction: (_store: string, _mode: string) => {
              const tx: Record<string, unknown> = {};
              const store = {
                get: (k: string) => {
                  const gReq: Record<string, unknown> = { result: kv.get(k) };
                  queueMicrotask(() => (gReq.onsuccess as (() => void) | undefined)?.());
                  return gReq;
                },
                put: (v: unknown, k: string) => {
                  kv.set(k, v);
                  queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
                },
              };
              return Object.assign(tx, { objectStore: () => store });
            },
          },
        };
        queueMicrotask(() => {
          (req.onupgradeneeded as (() => void) | undefined)?.();
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    };
    vi.stubGlobal('indexedDB', fakeIdb);

    await writeOfflineValue('idb_key', { ok: true });
    expect(await readOfflineValue<{ ok: boolean }>('idb_key')).toEqual({ ok: true });

    // IndexedDB open failure falls back cleanly
    vi.stubGlobal('indexedDB', {
      open: () => {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => (req.onerror as (() => void) | undefined)?.());
        return req;
      },
    });
    expect(await readOfflineValue('missing_after_err')).toBeNull();
    vi.unstubAllGlobals();
  });
});
