/**
 * IndexedDB Storage Layer v4.0.1 for পড়াশোনা (Porashona)
 * - Atomic replaceAllData & mergeAllData (single multi-store transaction)
 * - Atomic deleteBookCascade (cleans books, files, searchIndex, annotations, edits, bookmarks, aiChats)
 * - Strict sanitization validators for IDs, image/audio data URLs, and colors
 */
const DB_NAME = 'PorashonaStudioDB';
const DB_VERSION = 4;

const STORES = [
  'books',
  'files',
  'annotations',
  'edits',
  'signatures',
  'bookmarks',
  'vocab',
  'collections',
  'searchIndex',
  'aiChats',
  'stats',
  'settings',
  'vaultMeta',
  'vaultItems',
  'auditLog'
];

export function isSafeId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(id);
}

export function isSafeImageDataUrl(url) {
  if (!url) return false;
  return typeof url === 'string' &&
    url.length <= 15 * 1024 * 1024 &&
    /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(url);
}

export function isSafeAudioDataUrl(url) {
  if (!url) return false;
  return typeof url === 'string' &&
    url.length <= 15 * 1024 * 1024 &&
    /^data:audio\/(webm|ogg|mp4|mpeg|wav)(?:;codecs=[A-Za-z0-9._-]+)?;base64,[A-Za-z0-9+/=\s]+$/i.test(url);
}

export function isSafeColor(val) {
  if (typeof val !== 'string') return false;
  return /^(gold|mint|rose|sky|violet|#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6})$/.test(val.trim());
}

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const database = e.target.result;
      for (const name of STORES) {
        if (!database.objectStoreNames.contains(name)) {
          const store = database.createObjectStore(name, { keyPath: 'id' });
          if (name === 'annotations' || name === 'bookmarks' || name === 'edits' || name === 'aiChats') {
            store.createIndex('documentId', 'documentId', { unique: false });
          }
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(storeName, mode, fn) {
  const database = await openDB();
  return new Promise((resolve, reject) => {
    const t = database.transaction(storeName, mode);
    const store = t.objectStore(storeName);
    let result = true;
    const req = fn(store);
    if (req && typeof req.onsuccess !== 'undefined') {
      req.onsuccess = () => { result = req.result; };
      req.onerror = () => reject(req.error || new Error(`IndexedDB request failed on ${storeName}`));
    }
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error || new Error(`IndexedDB transaction error on ${storeName}`));
    t.onabort = () => reject(t.error || new Error(`IndexedDB transaction aborted on ${storeName}`));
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
      let rows = [];
      const req = idx.getAll(value);
      req.onsuccess = () => { rows = req.result || []; };
      req.onerror = () => reject(req.error || new Error(`Index query failed on ${store}`));
      t.oncomplete = () => resolve(rows);
      t.onerror = () => reject(t.error || new Error(`Transaction failed on ${store}`));
      t.onabort = () => reject(t.error || new Error(`Transaction aborted on ${store}`));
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

  // Replace all app data in one atomic IndexedDB transaction.
  // Vault safety: never clears vaultMeta/vaultItems/auditLog (or existing inVault books) unless
  // the backup carries validated vault replacements or opts.wipeVault === true.
  async replaceAllData(data, opts = {}) {
    const database = await openDB();
    const hasIncomingVault =
      (Array.isArray(data?.vaultMeta) && data.vaultMeta.length > 0) ||
      (Array.isArray(data?.vaultItems) && data.vaultItems.length > 0);
    const preserveExistingVault = !hasIncomingVault && !opts.wipeVault;

    return new Promise((resolve, reject) => {
      const t = database.transaction(STORES, 'readwrite');
      const protectedStores = preserveExistingVault ? new Set(['vaultMeta', 'vaultItems', 'auditLog']) : new Set(['auditLog']);

      const executeWrite = (preservedVaultBooks = []) => {
        for (const name of STORES) {
          if (!protectedStores.has(name)) t.objectStore(name).clear();
        }
        for (const [name, items] of Object.entries(data || {})) {
          if (!STORES.includes(name) || !Array.isArray(items)) continue;
          if (protectedStores.has(name) && !hasIncomingVault) continue;
          const store = t.objectStore(name);
          for (const item of items) store.put(item);
        }
        if (preservedVaultBooks.length) {
          const bookStore = t.objectStore('books');
          for (const vb of preservedVaultBooks) bookStore.put(vb);
        }
      };

      if (preserveExistingVault) {
        const req = t.objectStore('books').getAll();
        req.onsuccess = () => {
          const existingVaultBooks = (req.result || []).filter((b) => Boolean(b?.inVault));
          executeWrite(existingVaultBooks);
        };
        req.onerror = () => reject(req.error || new Error('Failed to read existing vault books before replace'));
      } else {
        executeWrite([]);
      }

      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Atomic replace aborted'));
    });
  },

  // Merge backup records across all stores in ONE atomic IndexedDB transaction (Finding #21).
  // Collision policy: incoming records with matching ID overwrite existing ones; untouched local records stay intact.
  async mergeAllData(data) {
    const database = await openDB();
    return new Promise((resolve, reject) => {
      const t = database.transaction(STORES, 'readwrite');
      for (const [name, items] of Object.entries(data || {})) {
        if (!STORES.includes(name) || !Array.isArray(items)) continue;
        const store = t.objectStore(name);
        for (const item of items) store.put(item);
      }
      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Atomic merge aborted'));
    });
  },

  // Cascade-delete a book and ALL associated annotations, edits, bookmarks, AI chats, files & search index in ONE transaction (Finding #7).
  async deleteBookCascade(bookId) {
    const database = await openDB();
    const targetStores = ['books', 'files', 'vaultItems', 'searchIndex', 'annotations', 'edits', 'bookmarks', 'aiChats'];
    const indexedStores = ['annotations', 'edits', 'bookmarks', 'aiChats'];
    return new Promise((resolve, reject) => {
      const t = database.transaction(targetStores, 'readwrite');
      t.objectStore('books').delete(bookId);
      t.objectStore('files').delete(bookId);
      t.objectStore('vaultItems').delete(bookId);
      t.objectStore('searchIndex').delete(bookId);

      for (const sName of indexedStores) {
        const store = t.objectStore(sName);
        if (store.indexNames.contains('documentId')) {
          const req = store.index('documentId').getAllKeys(bookId);
          req.onsuccess = () => {
            for (const key of (req.result || [])) store.delete(key);
          };
        }
      }
      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Cascade delete aborted'));
    });
  },

  // Atomic move to AES-256-GCM Vault: writes encrypted payload & deletes plaintext blob in ONE transaction.
  async saveVaultBookAtomic(book, vaultRecord) {
    const database = await openDB();
    return new Promise((resolve, reject) => {
      const t = database.transaction(['books', 'vaultItems', 'files'], 'readwrite');
      t.objectStore('books').put({ ...book, inVault: true });
      t.objectStore('vaultItems').put(vaultRecord);
      t.objectStore('files').delete(book.id);
      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Vault move aborted'));
    });
  },

  // Atomic move out of Vault back to standard storage: restores plaintext blob & deletes encrypted payload.
  async restoreVaultBookToPlainAtomic(book, fileRecord) {
    const database = await openDB();
    return new Promise((resolve, reject) => {
      const t = database.transaction(['books', 'files', 'vaultItems'], 'readwrite');
      t.objectStore('books').put({ ...book, inVault: false });
      t.objectStore('files').put(fileRecord);
      t.objectStore('vaultItems').delete(book.id);
      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Vault restore aborted'));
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
      return { usage: est.usage || 0, quota: est.quota || 0, persisted };
    }
    return { usage: 0, quota: 0, persisted: false };
  },

  async getDetailedStorageBreakdown() {
    const [books, files, vaultItems, indexes, edits] = await Promise.all([
      db.getAll('books'),
      db.getAll('files'),
      db.getAll('vaultItems'),
      db.getAll('searchIndex'),
      db.getAll('edits')
    ]);
    const fileMap = new Map(files.map((f) => [f.id, f]));
    const vaultMap = new Map(vaultItems.map((v) => [v.id, v]));
    let totalBinaryBytes = 0;
    const perBook = books.map((b) => {
      const f = fileMap.get(b.id);
      const v = vaultMap.get(b.id);
      let bytes = 0;
      if (f?.binary instanceof ArrayBuffer) bytes = f.binary.byteLength;
      else if (f?.binary instanceof Uint8Array) bytes = f.binary.byteLength;
      else if (Array.isArray(f?.pages)) bytes = JSON.stringify(f.pages).length;
      else if (v?.payload?.cipherB64) bytes = Math.floor(v.payload.cipherB64.length * 0.75);
      totalBinaryBytes += bytes;
      return {
        id: b.id,
        title: b.title,
        format: b.format,
        bytes,
        inVault: Boolean(b.inVault && v),
        offloaded: !f && !v,
        completed: b.totalPages > 0 && b.currentPage >= b.totalPages
      };
    }).sort((a, b) => b.bytes - a.bytes);

    let searchCacheBytes = 0;
    for (const idx of indexes) searchCacheBytes += JSON.stringify(idx.pages || []).length;
    let editsBytes = 0;
    for (const ed of edits) editsBytes += JSON.stringify(ed).length;
    return { totalBinaryBytes, searchCacheBytes, editsBytes, indexCount: indexes.length, perBook };
  }
};

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
