const DB_NAME = 'tableflow-guest-v1';
const STORE_NAME = 'kv';
const memoryFallback = new Map<string, unknown>();

function openDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => { resolve(req.result); };
      req.onerror = () => { resolve(null); };
    } catch {
      resolve(null);
    }
  });
}

export async function readOfflineValue<T>(key: string): Promise<T | null> {
  const db = await openDb();
  if (db !== null) {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => {
          resolve((req.result as T | undefined) ?? null);
        };
        req.onerror = () => { resolve(null); };
      } catch {
        resolve(null);
      }
    });
  }
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) {
        return JSON.parse(raw) as T;
      }
    } catch {
      // ignore storage errors
    }
  }
  return (memoryFallback.get(key) as T | undefined) ?? null;
}

export async function writeOfflineValue(key: string, value: unknown): Promise<void> {
  memoryFallback.set(key, value);
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // ignore quota errors
    }
  }
  const db = await openDb();
  if (db !== null) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(value, key);
        tx.oncomplete = () => { resolve(); };
        tx.onerror = () => { resolve(); };
      } catch {
        resolve();
      }
    });
  }
}

export interface OfflineCartMutation {
  readonly id: string;
  readonly itemId: string;
  readonly variantId: string | null;
  readonly modifierIds: readonly string[];
  readonly qty: number;
  readonly notes: string | null;
}

export async function enqueueOfflineCartMutation(
  sessionId: string,
  mutation: OfflineCartMutation,
): Promise<readonly OfflineCartMutation[]> {
  const key = `tf_offline_cart_${sessionId}`;
  const current = (await readOfflineValue<OfflineCartMutation[]>(key)) ?? [];
  const next = [...current, mutation];
  await writeOfflineValue(key, next);
  return next;
}

export async function readOfflineCartQueue(
  sessionId: string,
): Promise<readonly OfflineCartMutation[]> {
  return (await readOfflineValue<OfflineCartMutation[]>(`tf_offline_cart_${sessionId}`)) ?? [];
}

export async function clearOfflineCartQueue(sessionId: string): Promise<void> {
  await writeOfflineValue(`tf_offline_cart_${sessionId}`, []);
}
