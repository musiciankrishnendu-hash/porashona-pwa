/**
 * Complete Versioned ZIP Backup & Restore Engine v3.0 for পড়াশোনা
 * Exports & validates: manifest.json, library, annotations, edits, signatures,
 * vocabulary, aiChats, settings/stats, AND every stored PDF/MD/TXT document binary.
 * Backward compatible with Schema v2 archives.
 */
import { db } from './db.js';
import { createZipArchive, extractZipArchive } from './zip-engine.js';

const BACKUP_SCHEMA_VERSION = 3;

export async function exportFullLibraryZip(onProgress) {
  const report = (msg) => { if (typeof onProgress === 'function') onProgress(msg); };

  report('Collecting library metadata, annotations, edits, and settings…');
  const [books, files, annotations, edits, signatures, bookmarks, vocab, collections, aiChats, stats, settings] = await Promise.all([
    db.getAll('books'),
    db.getAll('files'),
    db.getAll('annotations'),
    db.getAll('edits'),
    db.getAll('signatures'),
    db.getAll('bookmarks'),
    db.getAll('vocab'),
    db.getAll('collections'),
    db.getAll('aiChats'),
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
      edits: edits.length,
      bookmarks: bookmarks.length,
      vocab: vocab.length,
      collections: collections.length
    },
    documents: docEntriesMeta
  };

  entries.push({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) });
  entries.push({ name: 'data/library.json', data: JSON.stringify({ books, bookmarks, collections }, null, 2) });
  entries.push({ name: 'data/annotations.json', data: JSON.stringify({ annotations, edits, signatures }, null, 2) });
  entries.push({ name: 'data/vocabulary.json', data: JSON.stringify({ vocab }, null, 2) });
  entries.push({ name: 'data/settings-and-stats.json', data: JSON.stringify({ stats, settings, aiChats }, null, 2) });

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

export async function inspectBackupZip(file) {
  const fileMap = await extractZipArchive(file);
  const decoder = new TextDecoder();

  const manifestBytes = fileMap.get('manifest.json');
  if (!manifestBytes) throw new Error('Invalid backup archive: missing manifest.json.');

  let manifest;
  try { manifest = JSON.parse(decoder.decode(manifestBytes)); }
  catch { throw new Error('Invalid backup archive: manifest.json is not valid JSON.'); }

  if (!manifest || !Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion < 1 || manifest.schemaVersion > BACKUP_SCHEMA_VERSION) {
    throw new Error(`Unsupported backup schema version: ${manifest?.schemaVersion ?? 'missing'}`);
  }
  if (!Array.isArray(manifest.documents)) {
    throw new Error('Invalid backup archive: document manifest is missing or malformed.');
  }

  const parseJson = (path, requiredKeys) => {
    const b = fileMap.get(path);
    if (!b) throw new Error(`Invalid backup archive: missing ${path}.`);
    let value;
    try { value = JSON.parse(decoder.decode(b)); }
    catch { throw new Error(`Invalid backup archive: ${path} is not valid JSON.`); }
    for (const key of requiredKeys) {
      if (!value || !Array.isArray(value[key])) {
        throw new Error(`Invalid backup archive: ${path} has an invalid ${key} field.`);
      }
    }
    return value;
  };

  const libraryData = parseJson('data/library.json', ['books', 'bookmarks', 'collections']);
  const annData = parseJson('data/annotations.json', ['annotations']);
  const vocabData = parseJson('data/vocabulary.json', ['vocab']);
  const statsData = parseJson('data/settings-and-stats.json', ['stats', 'settings']);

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
    for (const row of (rows || [])) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || row.id == null) {
        throw new Error(`Invalid backup archive: ${label} contains a record without an id.`);
      }
    }
  };
  checkRows(libraryData.books, 'books');
  checkRows(libraryData.bookmarks, 'bookmarks');
  checkRows(libraryData.collections, 'collections');
  checkRows(annData.annotations, 'annotations');
  checkRows(annData.edits, 'edits');
  checkRows(annData.signatures, 'signatures');
  checkRows(vocabData.vocab, 'vocabulary');
  checkRows(statsData.stats, 'stats');
  checkRows(statsData.settings, 'settings');
  checkRows(statsData.aiChats, 'aiChats');

  const documentIds = new Set(manifest.documents.map((doc) => doc.id));
  for (const book of libraryData.books) {
    // Offloaded books intentionally have no stored binary
    if (!book.offloaded && book.id != null && !documentIds.has(String(book.id))) {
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
      books: libraryData.books.length,
      documents: manifest.documents.filter((d) => fileMap.has(d.path)).length,
      annotations: annData.annotations.length,
      edits: (annData.edits || []).length,
      bookmarks: libraryData.bookmarks.length,
      vocab: vocabData.vocab.length,
      collections: libraryData.collections.length
    }
  };
}

export async function applyBackupRestore(parsed, mode = 'merge', onProgress) {
  const report = (msg) => { if (typeof onProgress === 'function') onProgress(msg); };
  const decoder = new TextDecoder();
  if (!parsed?.manifest || !parsed?.fileMap) {
    throw new Error('Restore stopped: backup has not passed validation.');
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
    }
  }

  const payload = {
    books: parsed.libraryData.books || [],
    bookmarks: parsed.libraryData.bookmarks || [],
    collections: parsed.libraryData.collections || [],
    annotations: parsed.annData.annotations || [],
    edits: parsed.annData.edits || [],
    signatures: parsed.annData.signatures || [],
    vocab: parsed.vocabData.vocab || [],
    stats: parsed.statsData.stats || [],
    settings: parsed.statsData.settings || [],
    aiChats: parsed.statsData.aiChats || [],
    files: fileRows
  };

  if (mode === 'replace') {
    report('Replacing library in one protected database transaction…');
    await db.replaceAllData(payload);
  } else {
    report('Merging library, annotations, edits, and files…');
    for (const [store, rows] of Object.entries(payload)) {
      if (rows.length) await db.bulkPut(store, rows);
    }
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
      for (const r of (a.replies || [])) {
        lines.push(`  - **Reply:** ${r.text}`);
      }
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
