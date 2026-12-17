/**
 * IndexedDB Storage Layer for পড়াশোনা (Porashona)
 * Stores: books, files (raw ArrayBuffers/text), annotations (geometric),
 * bookmarks, vocab, collections, searchIndex, stats, settings.
 */
const DB_NAME = 'PorashonaStudioDB';
const DB_VERSION = 2;

const STORES = [
  'books',
  'files',
  'annotations',
  'bookmarks',
  'vocab',
  'collections',
  'searchIndex',
  'stats',
  'settings'
];

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          const store = db.createObjectStore(name, { keyPath: 'id' });
          if (name === 'annotations') store.createIndex('documentId', 'documentId', { unique: false });
          if (name === 'bookmarks') store.createIndex('documentId', 'documentId', { unique: false });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(storeName, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const store = t.objectStore(storeName);
    const req = fn(store);
    if (req && typeof req.onsuccess !== 'undefined') {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    } else {
      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error);
    }
  });
}

export const db = {
  getAll: (store) => tx(store, 'readonly', (s) => s.getAll()),
  get: (store, id) => tx(store, 'readonly', (s) => s.get(id)),
  put: (store, item) => tx(store, 'readwrite', (s) => s.put(item)),
  delete: (store, id) => tx(store, 'readwrite', (s) => s.delete(id)),
  clear: (store) => tx(store, 'readwrite', (s) => s.clear()),

  async getByIndex(store, indexName, value) {
    const database = await openDB();
    return new Promise((resolve, reject) => {
      const t = database.transaction(store, 'readonly');
      const idx = t.objectStore(store).index(indexName);
      const req = idx.getAll(value);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  },

  async bulkPut(store, items) {
    if (!items || !items.length) return;
    const database = await openDB();
    return new Promise((resolve, reject) => {
      const t = database.transaction(store, 'readwrite');
      const s = t.objectStore(store);
      for (const item of items) s.put(item);
      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error);
    });
  },

  async clearAllData() {
    const database = await openDB();
    return new Promise((resolve, reject) => {
      const t = database.transaction(STORES, 'readwrite');
      for (const name of STORES) t.objectStore(name).clear();
      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Database clear aborted'));
    });
  },

  // Replace all app data in one IndexedDB transaction. If any write fails,
  // the browser rolls the transaction back instead of leaving a half-restored library.
  async replaceAllData(data) {
    const database = await openDB();
    return new Promise((resolve, reject) => {
      const t = database.transaction(STORES, 'readwrite');
      for (const name of STORES) t.objectStore(name).clear();
      for (const [name, items] of Object.entries(data || {})) {
        if (!STORES.includes(name) || !Array.isArray(items)) continue;
        const store = t.objectStore(name);
        for (const item of items) store.put(item);
      }
      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Atomic restore aborted'));
    });
  },

  async getSetting(key, fallback = null) {
    const row = await db.get('settings', key);
    return row ? row.value : fallback;
  },

  async setSetting(key, value) {
    return db.put('settings', { id: key, value, updatedAt: Date.now() });
  },

  async getStorageEstimate() {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
      return {
        usage: est.usage || 0,
        quota: est.quota || 0,
        persisted
      };
    }
    return { usage: 0, quota: 0, persisted: false };
  }
};

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
