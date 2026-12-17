/**
 * Complete Versioned ZIP Backup & Restore Engine for পড়াশোনা
 * Exports: manifest.json + library.json + annotations.json + vocab.json + settings-stats.json
 * AND every actual PDF / Markdown / TXT document binary stored in IndexedDB!
 */
import { db } from './db.js';
import { createZipArchive, extractZipArchive } from './zip-engine.js';

const BACKUP_SCHEMA_VERSION = 2;

export async function exportFullLibraryZip(onProgress) {
  const report = (msg) => { if (typeof onProgress === 'function') onProgress(msg); };

  report('Collecting library metadata, annotations, and settings…');
  const [books, files, annotations, bookmarks, vocab, collections, stats, settings] = await Promise.all([
    db.getAll('books'),
    db.getAll('files'),
    db.getAll('annotations'),
    db.getAll('bookmarks'),
    db.getAll('vocab'),
    db.getAll('collections'),
    db.getAll('stats'),
    db.getAll('settings')
  ]);

  const entries = [];
  const docEntriesMeta = [];

  report(`Packing ${files.length} document file(s)…`);
  for (const f of files) {
    const book = books.find((b) => b.id === f.id);
    const ext = book?.format || (f.mime === 'application/pdf' ? 'pdf' : 'txt');
    const path = `documents/${f.id}.${ext}`;
    if (f.binary instanceof ArrayBuffer || f.binary instanceof Uint8Array) {
      const bytes = f.binary instanceof Uint8Array ? f.binary : new Uint8Array(f.binary);
      entries.push({ name: path, data: bytes });
      docEntriesMeta.push({ id: f.id, path, mime: f.mime || 'application/pdf', kind: 'binary', bytes: bytes.length });
    } else if (Array.isArray(f.pages)) {
      const jsonPath = `documents/${f.id}.pages.json`;
      const encoded = JSON.stringify({ pages: f.pages });
      entries.push({ name: jsonPath, data: encoded });
      docEntriesMeta.push({ id: f.id, path: jsonPath, mime: f.mime || 'text/markdown', kind: 'pages', bytes: encoded.length });
    }
  }

  const manifest = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    app: 'পড়াশোনা',
    exportedAt: new Date().toISOString(),
    counts: {
      books: books.length,
      documents: docEntriesMeta.length,
      annotations: annotations.length,
      bookmarks: bookmarks.length,
      vocab: vocab.length,
      collections: collections.length
    },
    documents: docEntriesMeta
  };

  entries.push({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) });
  entries.push({ name: 'data/library.json', data: JSON.stringify({ books, bookmarks, collections }, null, 2) });
  entries.push({ name: 'data/annotations.json', data: JSON.stringify({ annotations }, null, 2) });
  entries.push({ name: 'data/vocabulary.json', data: JSON.stringify({ vocab }, null, 2) });
  entries.push({ name: 'data/settings-and-stats.json', data: JSON.stringify({ stats, settings }, null, 2) });

  report('Building ZIP archive…');
  const blob = await createZipArchive(entries);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `porashona-full-backup-${stamp}.zip`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);

  report(`Exported ${filename} (${(blob.size / (1024 * 1024)).toFixed(2)} MB)`);
  return { filename, size: blob.size, manifest };
}

/**
 * Inspects & validates a ZIP backup before touching IndexedDB, returning a preview payload.
 */
export async function inspectBackupZip(file) {
  const fileMap = await extractZipArchive(file);
  const decoder = new TextDecoder();

  const manifestBytes = fileMap.get('manifest.json');
  if (!manifestBytes) {
    throw new Error('Invalid backup archive: missing manifest.json.');
  }
  let manifest;
  try { manifest = JSON.parse(decoder.decode(manifestBytes)); }
  catch { throw new Error('Invalid backup archive: manifest.json is not valid JSON.'); }
  if (!manifest || !Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion < 1 || manifest.schemaVersion > BACKUP_SCHEMA_VERSION) {
    throw new Error(`Unsupported backup schema version: ${manifest?.schemaVersion ?? 'missing'}`);
  }
  if (!Array.isArray(manifest.documents)) {
    throw new Error('Invalid backup archive: document manifest is missing or malformed.');
  }

  const parseJson = (path, requiredShape) => {
    const b = fileMap.get(path);
    if (!b) throw new Error(`Invalid backup archive: missing ${path}.`);
    let value;
    try { value = JSON.parse(decoder.decode(b)); }
    catch { throw new Error(`Invalid backup archive: ${path} is not valid JSON.`); }
    for (const [key, type] of Object.entries(requiredShape)) {
      if (!value || !Array.isArray(value[key]) || (type === 'array' && !Array.isArray(value[key]))) {
        throw new Error(`Invalid backup archive: ${path} has an invalid ${key} field.`);
      }
    }
    return value;
  };

  const libraryData = parseJson('data/library.json', { books: 'array', bookmarks: 'array', collections: 'array' });
  const annData = parseJson('data/annotations.json', { annotations: 'array' });
  const vocabData = parseJson('data/vocabulary.json', { vocab: 'array' });
  const statsData = parseJson('data/settings-and-stats.json', { stats: 'array', settings: 'array' });

  const seenIds = new Set();
  for (const doc of manifest.documents) {
    if (!doc || typeof doc.id !== 'string' || !doc.id || typeof doc.path !== 'string' ||
        !/^documents\/[A-Za-z0-9._-]+\.(?:pdf|txt|md|markdown|pages\.json)$/i.test(doc.path) ||
        !['binary', 'pages'].includes(doc.kind)) {
      throw new Error('Invalid backup archive: unsafe or malformed document entry.');
    }
    if (seenIds.has(doc.id)) throw new Error(`Invalid backup archive: duplicate document id ${doc.id}.`);
    seenIds.add(doc.id);
    const raw = fileMap.get(doc.path);
    if (!raw) throw new Error(`Invalid backup archive: document data missing for ${doc.id}.`);
    if (doc.kind === 'pages') {
      let pageData;
      try { pageData = JSON.parse(decoder.decode(raw)); }
      catch { throw new Error(`Invalid backup archive: page data for ${doc.id} is invalid.`); }
      if (!pageData || !Array.isArray(pageData.pages)) throw new Error(`Invalid backup archive: page list missing for ${doc.id}.`);
    }
  }
  const checkRows = (rows, label) => {
    for (const row of rows) if (!row || typeof row !== 'object' || Array.isArray(row) || row.id == null) {
      throw new Error(`Invalid backup archive: ${label} contains a record without an id.`);
    }
  };
  checkRows(libraryData.books, 'books');
  checkRows(libraryData.bookmarks, 'bookmarks');
  checkRows(libraryData.collections, 'collections');
  checkRows(annData.annotations, 'annotations');
  checkRows(vocabData.vocab, 'vocabulary');
  checkRows(statsData.stats, 'stats');
  checkRows(statsData.settings, 'settings');
  const documentIds = new Set(manifest.documents.map((doc) => doc.id));
  for (const book of libraryData.books) {
    if (book.id != null && !documentIds.has(String(book.id))) {
      throw new Error(`Invalid backup archive: document data is missing for book ${book.id}.`);
    }
  }

  return {
    manifest,
    fileMap,
    libraryData,
    annData,
    vocabData,
    statsData,
    summary: {
      exportedAt: manifest.exportedAt,
      books: libraryData.books?.length || 0,
      documents: (manifest.documents || []).filter((d) => fileMap.has(d.path)).length,
      annotations: annData.annotations?.length || 0,
      bookmarks: libraryData.bookmarks?.length || 0,
      vocab: vocabData.vocab?.length || 0,
      collections: libraryData.collections?.length || 0
    }
  };
}

/**
 * Executes the validated restore in either 'merge' or 'replace' mode.
 */
export async function applyBackupRestore(parsed, mode = 'merge', onProgress) {
  const report = (msg) => { if (typeof onProgress === 'function') onProgress(msg); };
  const decoder = new TextDecoder();
  if (!parsed?.manifest || !parsed?.fileMap || !parsed?.libraryData || !parsed?.annData || !parsed?.vocabData || !parsed?.statsData) {
    throw new Error('Restore stopped: backup has not passed validation. Please inspect it again.');
  }

  const docs = parsed.manifest.documents || [];
  const fileRows = [];
  for (const d of docs) {
    const raw = parsed.fileMap.get(d.path);
    if (!raw) throw new Error(`Restore stopped: missing document data for ${d.id}.`);
    if (d.kind === 'binary') {
      const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
      fileRows.push({ id: d.id, mime: d.mime || 'application/pdf', binary: ab });
    } else if (d.kind === 'pages') {
      const obj = JSON.parse(decoder.decode(raw));
      if (!Array.isArray(obj.pages)) throw new Error(`Restore stopped: invalid pages for ${d.id}.`);
      fileRows.push({ id: d.id, mime: d.mime || 'text/markdown', pages: obj.pages });
    } else {
      throw new Error(`Restore stopped: unsupported document format for ${d.id}.`);
    }
  }

  const payload = {
    books: parsed.libraryData.books || [],
    bookmarks: parsed.libraryData.bookmarks || [],
    collections: parsed.libraryData.collections || [],
    annotations: parsed.annData.annotations || [],
    vocab: parsed.vocabData.vocab || [],
    stats: parsed.statsData.stats || [],
    settings: parsed.statsData.settings || [],
    files: fileRows
  };

  if (mode === 'replace') {
    report('Replacing library in one protected database transaction…');
    await db.replaceAllData(payload);
  } else {
    report('Merging books, collections, and bookmarks…');
    await db.bulkPut('books', payload.books);
    await db.bulkPut('bookmarks', payload.bookmarks);
    await db.bulkPut('collections', payload.collections);
    report('Merging annotations and vocabulary…');
    await db.bulkPut('annotations', payload.annotations);
    await db.bulkPut('vocab', payload.vocab);
    report('Merging stats and preferences…');
    await db.bulkPut('stats', payload.stats);
    await db.bulkPut('settings', payload.settings);
    await db.bulkPut('files', payload.files);
  }

  report('Restore complete!');
  return { restoredDocs: fileRows.length };
}

export async function exportQuotesMarkdown() {
  const [books, annotations] = await Promise.all([db.getAll('books'), db.getAll('annotations')]);
  const bookMap = new Map(books.map((b) => [b.id, b]));
  const lines = [
    '# পড়াশোনা — Saved Quotes & Reading Notes',
    `_Exported on ${new Date().toLocaleString()}_`,
    ''
  ];

  const grouped = new Map();
  for (const ann of annotations) {
    if (!grouped.has(ann.documentId)) grouped.set(ann.documentId, []);
    grouped.get(ann.documentId).push(ann);
  }

  for (const [docId, list] of grouped.entries()) {
    const b = bookMap.get(docId);
    lines.push(`## ${b ? b.title : 'Unknown Book'}${b?.author ? ` — ${b.author}` : ''}`);
    lines.push('');
    list.sort((a, z) => (a.page - z.page) || (a.createdAt - z.createdAt));
    for (const a of list) {
      lines.push(`> ${a.text}`);
      lines.push(`— Page ${a.page} · _${a.color}_`);
      if (a.note) lines.push(`  - **Note:** ${a.note}`);
      lines.push('');
    }
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `porashona-quotes-${new Date().toISOString().slice(0, 10)}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
