/**
 * Hardened Versioned ZIP Backup & Restore Engine v3.2.1 for পড়াশোনা
 * - Validates all IDs, image/audio dataUrls, colors, kinds & doc.path <-> doc.id correspondence (blocks stored XSS!)
 * - Atomic Replace All AND Atomic Merge via single multi-store IndexedDB transaction
 * - Estimates archive size and warns before heavy mobile RAM exports
 */
import { db, isSafeId, isSafeImageDataUrl, isSafeAudioDataUrl, isSafeColor } from './db.js';
import { createZipArchive, extractZipArchive } from './zip-engine.js';
import { validateVaultPayload, validateVaultMetaRecord } from './vault-engine.js';

const BACKUP_SCHEMA_VERSION = 4;

export async function estimateBackupBytes() {
  const [files, vaultItems] = await Promise.all([db.getAll('files'), db.getAll('vaultItems')]);
  let total = 0;
  for (const f of files) {
    if (f.binary instanceof ArrayBuffer) total += f.binary.byteLength;
    else if (f.binary instanceof Uint8Array) total += f.binary.byteLength;
    else if (Array.isArray(f.pages)) total += JSON.stringify(f.pages).length;
  }
  for (const v of vaultItems) {
    if (v?.payload?.cipherB64) total += v.payload.cipherB64.length;
  }
  return { bytes: total, fileCount: files.length + vaultItems.length };
}

export async function buildFullLibraryZipBlob(onProgress) {
  const report = (msg) => { if (typeof onProgress === 'function') onProgress(msg); };

  report('Collecting library metadata, annotations, edits, and settings…');
  const [books, files, vaultItems, vaultMeta, annotations, edits, signatures, bookmarks, vocab, collections, aiChats, stats, settings] = await Promise.all([
    db.getAll('books'),
    db.getAll('files'),
    db.getAll('vaultItems'),
    db.getAll('vaultMeta'),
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
  // Never export user API credentials inside portable ZIP backups.
  const portableSettings = settings.filter((row) => row?.id !== 'geminiApiKey');

  const entries = [];
  const docEntriesMeta = [];

  report(`Packing ${files.length} document file(s)…`);
  for (const f of files) {
    const book = books.find((b) => b.id === f.id);
    const ext = (book?.format && ['pdf', 'txt', 'md', 'markdown'].includes(book.format))
      ? book.format
      : (f.mime === 'application/pdf' ? 'pdf' : 'txt');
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

  // Pack AES-256-GCM encrypted vault blobs intact without ever decrypting them
  for (const v of vaultItems) {
    if (!v?.id || !v?.payload) continue;
    const vPath = `documents/${v.id}.vault.json`;
    const encoded = JSON.stringify({ id: v.id, payload: v.payload, updatedAt: v.updatedAt || Date.now() });
    entries.push({ name: vPath, data: encoded });
    docEntriesMeta.push({ id: v.id, path: vPath, mime: 'application/json', kind: 'vault', bytes: encoded.length });
  }

  const manifest = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    app: 'পড়াশোনা',
    exportedAt: new Date().toISOString(),
    counts: {
      books: books.length,
      documents: docEntriesMeta.length,
      vaultDocuments: vaultItems.length,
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
  entries.push({ name: 'data/settings-and-stats.json', data: JSON.stringify({ stats, settings: portableSettings, aiChats }, null, 2) });
  if (vaultMeta.length) {
    entries.push({ name: 'data/vault.json', data: JSON.stringify({ vaultMeta }, null, 2) });
  }

  report('Building ZIP archive…');
  const blob = await createZipArchive(entries);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `porashona-full-backup-${stamp}.zip`;
  return { blob, filename, size: blob.size, manifest };
}

export async function exportFullLibraryZip(onProgress) {
  const report = (msg) => { if (typeof onProgress === 'function') onProgress(msg); };
  const { blob, filename, size, manifest } = await buildFullLibraryZipBlob(onProgress);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);

  report(`Exported ${filename} (${(size / (1024 * 1024)).toFixed(2)} MB)`);
  return { filename, size, manifest };
}

function safePageNumber(value, label) {
  const page = Number(value);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
    throw new Error(`Invalid ${label} page number.`);
  }
  return page;
}

function safeText(value, label, max = 20000) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max) {
    throw new Error(`Invalid or oversized ${label}.`);
  }
  return value;
}

function safeUnit(value, fallback, label) {
  if (value == null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error(`Invalid ${label} geometry.`);
  return n;
}

function sanitizeBookRow(b) {
  if (!b || typeof b !== 'object' || !isSafeId(b.id)) throw new Error(`Invalid book id rejected: ${b?.id}`);
  const clean = { ...b, id: String(b.id) };
  for (const key of ['title', 'author', 'format', 'fileName', 'collection', 'status']) {
    if (clean[key] != null) clean[key] = safeText(String(clean[key]), `book ${key}`, 512);
  }
  if (clean.coverUrl && !isSafeImageDataUrl(clean.coverUrl)) clean.coverUrl = '';
  if (!Array.isArray(clean.tags)) clean.tags = [];
  else clean.tags = clean.tags.slice(0, 100).map((t) => safeText(String(t), 'book tag', 48));
  clean.currentPage = Math.max(1, Math.min(100000, Number.isSafeInteger(Number(clean.currentPage)) ? Number(clean.currentPage) : 1));
  clean.totalPages = Math.max(1, Math.min(100000, Number.isSafeInteger(Number(clean.totalPages)) ? Number(clean.totalPages) : 1));
  clean.favorite = Boolean(clean.favorite);
  clean.offloaded = Boolean(clean.offloaded);
  clean.inVault = Boolean(clean.inVault);
  return clean;
}

function sanitizeAnnotationRow(a) {
  if (!a || typeof a !== 'object' || !isSafeId(a.id) || !isSafeId(a.documentId)) {
    throw new Error('Invalid annotation id or documentId.');
  }
  const clean = {
    ...a,
    id: String(a.id),
    documentId: String(a.documentId),
    page: safePageNumber(a.page, 'annotation'),
    type: /^[a-z-]{1,24}$/i.test(String(a.type || '')) ? String(a.type) : 'highlight',
    text: safeText(a.text || '', 'annotation text'),
    note: safeText(a.note || '', 'annotation note'),
    color: isSafeColor(a.color) ? a.color : 'gold'
  };
  if (clean.rectangles != null && !Array.isArray(clean.rectangles)) clean.rectangles = [];
  else clean.rectangles = (clean.rectangles || []).slice(0, 5000).map((r) => {
    const rect = {
      x: safeUnit(r?.x, 0, 'annotation x'),
      y: safeUnit(r?.y, 0, 'annotation y'),
      width: safeUnit(r?.width, 0, 'annotation width'),
      height: safeUnit(r?.height, 0, 'annotation height')
    };
    if (rect.width <= 0 || rect.height <= 0 || rect.x + rect.width > 1.001 || rect.y + rect.height > 1.001) {
      throw new Error('Invalid annotation rectangle geometry.');
    }
    return rect;
  });
  if (clean.replies != null && !Array.isArray(clean.replies)) clean.replies = [];
  else clean.replies = (clean.replies || []).slice(0, 100).map((r) => {
    const ts = Number.isFinite(Number(r?.at)) ? Number(r.at) : (Number.isFinite(Number(r?.createdAt)) ? Number(r.createdAt) : Date.now());
    return {
      text: safeText(String(r?.text || ''), 'annotation reply', 4000),
      at: ts,
      createdAt: ts
    };
  });
  if (Number.isSafeInteger(Number(a.startOffset)) && Number(a.startOffset) >= 0) {
    clean.startOffset = Number(a.startOffset);
  } else {
    delete clean.startOffset;
  }
  if (Number.isSafeInteger(Number(a.endOffset)) && Number(a.endOffset) > (clean.startOffset ?? -1)) {
    clean.endOffset = Number(a.endOffset);
  } else {
    delete clean.endOffset;
  }
  return clean;
}

function sanitizeEditRow(ed) {
  if (!ed || typeof ed !== 'object' || !isSafeId(ed.id) || !isSafeId(ed.documentId)) {
    throw new Error('Invalid PDF edit id or documentId.');
  }
  const allowedKinds = ['text', 'image', 'signature', 'ink', 'stamp', 'redaction', 'cover', 'audio'];
  if (!allowedKinds.includes(ed.kind)) throw new Error(`Unsupported PDF edit kind rejected: ${ed.kind}`);
  const clean = {
    ...ed,
    id: String(ed.id),
    documentId: String(ed.documentId),
    page: safePageNumber(ed.page, 'PDF edit'),
    x: safeUnit(ed.x, 0.1, 'x'),
    y: safeUnit(ed.y, 0.1, 'y'),
    width: safeUnit(ed.width, 0.28, 'width'),
    height: safeUnit(ed.height, 0.12, 'height'),
    color: ed.color && isSafeColor(ed.color) ? ed.color : '#141923'
  };
  if (clean.text != null) clean.text = safeText(clean.text, 'PDF edit text');
  if (clean.label != null) clean.label = safeText(clean.label, 'PDF edit label', 256);
  if (clean.fontSize != null && (!Number.isFinite(Number(clean.fontSize)) || Number(clean.fontSize) < 1 || Number(clean.fontSize) > 200)) throw new Error('Invalid PDF edit font size.');
  if (clean.strokeWidth != null && (!Number.isFinite(Number(clean.strokeWidth)) || Number(clean.strokeWidth) < 0.1 || Number(clean.strokeWidth) > 30)) throw new Error('Invalid PDF edit stroke width.');
  if ((clean.kind === 'image' || clean.kind === 'signature') && !isSafeImageDataUrl(clean.dataUrl)) throw new Error(`Unsafe image dataUrl rejected in edit ${clean.id}.`);
  if (clean.kind === 'audio' && !isSafeAudioDataUrl(clean.dataUrl)) throw new Error(`Unsafe audio dataUrl rejected in edit ${clean.id}.`);
  if (clean.kind === 'ink') {
    if (!Array.isArray(clean.points) || clean.points.length > 5000) throw new Error('Invalid ink point list.');
    clean.points = clean.points.map((pt) => ({ x: safeUnit(pt?.x, 0, 'ink x'), y: safeUnit(pt?.y, 0, 'ink y') }));
  }
  return clean;
}

function sanitizeVocabRow(row) {
  if (!row || !isSafeId(row.id)) throw new Error('Invalid vocabulary record.');
  return {
    ...row,
    id: String(row.id),
    word: safeText(row.word, 'vocabulary word', 512),
    phonetic: safeText(row.phonetic || '', 'vocabulary phonetic', 256),
    meaning: safeText(row.meaning || '', 'vocabulary meaning', 4000),
    bnMeaning: safeText(row.bnMeaning || '', 'Bengali vocabulary meaning', 4000),
    lang: row.lang === 'bn' ? 'bn' : 'en',
    box: Math.max(1, Math.min(5, Number.isSafeInteger(Number(row.box)) ? Number(row.box) : 1))
  };
}

function sanitizeStatsRow(row) {
  if (!row || !isSafeId(row.id)) throw new Error('Invalid reading statistics record.');
  const seconds = Number(row.seconds || 0);
  const pages = Number(row.pages || 0);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 1e9 || !Number.isFinite(pages) || pages < 0 || pages > 1e7) {
    throw new Error('Invalid reading statistics values.');
  }
  return { ...row, id: String(row.id), seconds, pages, updatedAt: Number.isFinite(Number(row.updatedAt)) ? Number(row.updatedAt) : 0 };
}

function sanitizeBookmarkRow(row) {
  if (!row || !isSafeId(row.id) || !isSafeId(row.documentId)) throw new Error('Invalid bookmark record.');
  return { ...row, id: String(row.id), documentId: String(row.documentId), page: safePageNumber(row.page, 'bookmark') };
}

function sanitizeAiChatRow(row) {
  if (!row || !isSafeId(row.id) || !isSafeId(row.documentId)) throw new Error('Invalid AI chat record.');
  if (!['user', 'assistant'].includes(row.role)) throw new Error('Invalid AI chat role.');
  return { ...row, id: String(row.id), documentId: String(row.documentId), role: row.role, text: safeText(row.text, 'AI chat text', 60000), mode: safeText(row.mode || '', 'AI chat mode', 100) };
}

function sanitizeSignatureRow(sig) {
  if (!isSafeId(sig.id) || !isSafeImageDataUrl(sig.dataUrl)) {
    throw new Error('Unsafe signature record rejected in backup.');
  }
  return { ...sig, id: String(sig.id), label: safeText(String(sig.label || 'Signature'), 'signature label', 64) };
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

  const docById = new Map();
  const seenPaths = new Set();
  for (const doc of manifest.documents) {
    if (
      !doc ||
      !isSafeId(doc.id) ||
      typeof doc.path !== 'string' ||
      !['binary', 'pages', 'vault'].includes(doc.kind)
    ) {
      throw new Error('Invalid backup archive: unsafe or malformed document entry.');
    }
    const escId = doc.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const expectedPathRegex = doc.kind === 'pages'
      ? new RegExp(`^documents/${escId}\\.pages\\.json$`)
      : doc.kind === 'vault'
        ? new RegExp(`^documents/${escId}\\.vault\\.json$`)
        : new RegExp(`^documents/${escId}\\.(?:pdf|txt|md|markdown)$`, 'i');
    if (!expectedPathRegex.test(doc.path)) {
      throw new Error(`Invalid backup archive: path "${doc.path}" does not match document id "${doc.id}".`);
    }
    if (docById.has(doc.id) || seenPaths.has(doc.path)) {
      throw new Error(`Invalid backup archive: duplicate or conflicting document entry for "${doc.id}".`);
    }
    docById.set(doc.id, doc);
    seenPaths.add(doc.path);

    const raw = fileMap.get(doc.path);
    if (!raw) throw new Error(`Invalid backup archive: document data missing for ${doc.id}.`);
    if (doc.kind === 'pages') {
      let pageData;
      try { pageData = JSON.parse(decoder.decode(raw)); }
      catch { throw new Error(`Invalid backup archive: page data for ${doc.id} is invalid.`); }
      if (!pageData || !Array.isArray(pageData.pages)) {
        throw new Error(`Invalid backup archive: page list missing for ${doc.id}.`);
      }
    } else if (doc.kind === 'vault') {
      let vData;
      try { vData = JSON.parse(decoder.decode(raw)); }
      catch { throw new Error(`Invalid backup archive: encrypted vault data for ${doc.id} is invalid.`); }
      if (!vData || vData.id !== doc.id) {
        throw new Error(`Invalid backup archive: vault record id mismatch for ${doc.id}.`);
      }
      // Shared strict Base64 + 12-byte IV + >=16-byte GCM ciphertext + AAD validation
      validateVaultPayload(vData.payload, `vault:doc:${doc.id}:v1`, 1);
    }
  }

  const checkBasicRows = (rows, label) => {
    for (const row of (rows || [])) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || !isSafeId(row.id)) {
        throw new Error(`Invalid backup archive: ${label} contains a record with an invalid id.`);
      }
    }
  };
  checkBasicRows(libraryData.collections, 'collections');
  checkBasicRows(vocabData.vocab, 'vocabulary');
  checkBasicRows(statsData.stats, 'stats');
  checkBasicRows(statsData.settings, 'settings');

  // Strictly sanitize every imported record field later used in HTML, attributes, or geometry.
  libraryData.books = libraryData.books.map(sanitizeBookRow);
  vocabData.vocab = vocabData.vocab.map(sanitizeVocabRow);
  statsData.stats = statsData.stats.map(sanitizeStatsRow);
  // Do not import API credentials from third-party or old backup archives.
  statsData.settings = statsData.settings.filter((row) => row.id !== 'geminiApiKey');
  libraryData.bookmarks = libraryData.bookmarks.map(sanitizeBookmarkRow);
  annData.annotations = annData.annotations.map(sanitizeAnnotationRow);
  annData.edits = (annData.edits || []).map(sanitizeEditRow);
  annData.signatures = (annData.signatures || []).map(sanitizeSignatureRow);
  statsData.aiChats = (statsData.aiChats || []).map(sanitizeAiChatRow);

  // Strict 1-to-1 consistency enforcement between books[], manifest.documents[], and data/vault.json
  const bookById = new Map();
  for (const book of libraryData.books) {
    if (bookById.has(book.id)) {
      throw new Error(`Invalid backup archive: duplicate book id "${book.id}".`);
    }
    bookById.set(book.id, book);

    if (book.inVault && book.offloaded) {
      throw new Error(`Invalid backup archive: book "${book.id}" cannot be both vaulted and offloaded.`);
    }

    const doc = docById.get(book.id);
    if (book.inVault) {
      if (!doc || doc.kind !== 'vault') {
        throw new Error(`Invalid backup archive: vaulted book "${book.id}" requires a matching kind:"vault" entry.`);
      }
    } else if (book.offloaded) {
      if (doc) {
        throw new Error(`Invalid backup archive: offloaded book "${book.id}" must not include a stored document payload.`);
      }
    } else {
      if (!doc) {
        throw new Error(`Invalid backup archive: document data is missing for book "${book.id}".`);
      }
      if (doc.kind === 'vault') {
        throw new Error(`Invalid backup archive: non-vault book "${book.id}" cannot reference a kind:"vault" payload.`);
      }
      const expectedPlainKind = book.format === 'pdf' ? 'binary' : 'pages';
      if (doc.kind !== expectedPlainKind) {
        throw new Error(`Invalid backup archive: book "${book.id}" (${book.format}) expects kind:"${expectedPlainKind}" but got "${doc.kind}".`);
      }
    }
  }

  for (const [docId, doc] of docById.entries()) {
    const book = bookById.get(docId);
    if (!book) {
      throw new Error(`Invalid backup archive: orphaned document "${docId}" has no matching book record.`);
    }
    if (doc.kind === 'vault' && !book.inVault) {
      throw new Error(`Invalid backup archive: vault document "${docId}" does not match a vaulted book.`);
    }
  }

  let vaultData = { vaultMeta: [] };
  const hasVaultDocs = manifest.documents.some((d) => d.kind === 'vault');
  if (fileMap.has('data/vault.json')) {
    const parsedVault = parseJson('data/vault.json', ['vaultMeta']);
    if (parsedVault.vaultMeta.length > 1) {
      throw new Error('Invalid backup archive: data/vault.json must contain at most one primary verifier.');
    }
    vaultData = {
      vaultMeta: parsedVault.vaultMeta.map((vm) => validateVaultMetaRecord(vm))
    };
  }
  if (hasVaultDocs && vaultData.vaultMeta.length !== 1) {
    throw new Error('Invalid backup archive: vault documents require a valid primary verifier in data/vault.json.');
  }

  return {
    manifest,
    fileMap,
    libraryData,
    annData,
    vocabData,
    statsData,
    vaultData,
    summary: {
      exportedAt: manifest.exportedAt,
      books: libraryData.books.length,
      documents: manifest.documents.filter((d) => fileMap.has(d.path)).length,
      vaultDocuments: manifest.documents.filter((d) => d.kind === 'vault').length,
      annotations: annData.annotations.length,
      edits: annData.edits.length,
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
  const vaultRows = [];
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
    } else if (d.kind === 'vault') {
      const obj = JSON.parse(decoder.decode(raw));
      vaultRows.push({ id: d.id, payload: obj.payload, updatedAt: obj.updatedAt || Date.now() });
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
    files: fileRows,
    vaultItems: vaultRows,
    vaultMeta: parsed.vaultData?.vaultMeta || []
  };

  if (mode === 'replace') {
    report('Replacing library in one protected database transaction (preserving local vault unless replaced)…');
    await db.replaceAllData(payload);
  } else {
    report('Merging library in one atomic database transaction…');
    await db.mergeAllData(payload);
  }

  report('Restore complete!');
  return { restoredDocs: fileRows.length + vaultRows.length };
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
      for (const r of (a.replies || [])) lines.push(`  - **Reply:** ${r.text}`);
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
