import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VAULT_IV_BYTES,
  VAULT_KDF_ITERATIONS,
  base64ToBytes,
  bytesToBase64,
  computeLockoutDurationMs,
  decryptBinaryBackupEnvelope,
  decryptBytesWithKey,
  deriveAesGcmKey,
  encryptBinaryBackupEnvelope,
  encryptBytesWithKey,
  generateRandomBytes,
  redactAuditDetail,
  validateVaultMetaRecord,
  validateVaultPayload
} from '../js/vault-engine.js';
import { parsePageRangeSpec, computeCalibratedDistance } from '../js/pdf-studio-tools.js';
import { createZipArchive } from '../js/zip-engine.js';
import { inspectBackupZip } from '../js/backup-engine.js';
import fs from 'node:fs/promises';
import { splitDocumentTextIntoChunks, runAiDocumentSummary } from '../js/ai-assistant.js';
import { normalizeBengaliPdfText, looksLikeCorruptedBengali } from '../js/vocab-engine.js';

async function buildMockBackupZip({ books, documents, vaultMeta = null, extraFiles = [] }) {
  const entries = [
    {
      name: 'manifest.json',
      data: JSON.stringify({
        schemaVersion: 4,
        app: 'পড়াশোনা',
        exportedAt: '2026-12-21T00:00:00.000Z',
        documents
      })
    },
    { name: 'data/library.json', data: JSON.stringify({ books, bookmarks: [], collections: [] }) },
    { name: 'data/annotations.json', data: JSON.stringify({ annotations: [], edits: [], signatures: [] }) },
    { name: 'data/vocabulary.json', data: JSON.stringify({ vocab: [] }) },
    { name: 'data/settings-and-stats.json', data: JSON.stringify({ stats: [], settings: [], aiChats: [] }) },
    ...extraFiles
  ];
  if (vaultMeta !== null) {
    entries.push({ name: 'data/vault.json', data: JSON.stringify({ vaultMeta }) });
  }
  return await createZipArchive(entries);
}

async function makeValidVaultFixture(docId) {
  const salt = generateRandomBytes(16);
  const key = await deriveAesGcmKey('VaultMaster#2026', salt, 100_000);
  const verifier = await encryptBytesWithKey(key, new TextEncoder().encode('PORASHONA_V4_VAULT_VERIFIER'), 'vault:verifier:v4', 1);
  const meta = {
    id: 'primary',
    saltB64: bytesToBase64(salt),
    iterations: 100_000,
    algorithm: 'PBKDF2-HMAC-SHA256',
    verifierIvB64: verifier.ivB64,
    verifierCipherB64: verifier.cipherB64,
    failedAttempts: 0,
    lockedUntil: 0,
    keyVersion: 1,
    createdAt: 1797800000000
  };
  const payload = await encryptBytesWithKey(key, new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), `vault:doc:${docId}:v1`, 1);
  return { meta, docRecord: { id: docId, payload, updatedAt: 1797800000000 } };
}

test('AES-256-GCM uses unique 96-bit IVs and rejects AAD or ciphertext tampering', async () => {
  const salt = generateRandomBytes(16);
  const key = await deriveAesGcmKey('Porashona#2026', salt, 10_000);
  const plain = new TextEncoder().encode('Confidential PDF binary data');

  const enc1 = await encryptBytesWithKey(key, plain, 'vault:doc:b1:v1');
  const enc2 = await encryptBytesWithKey(key, plain, 'vault:doc:b1:v1');

  assert.equal(base64ToBytes(enc1.ivB64).byteLength, VAULT_IV_BYTES);
  assert.notEqual(enc1.ivB64, enc2.ivB64);

  const dec = await decryptBytesWithKey(key, enc1, 'vault:doc:b1:v1');
  assert.equal(new TextDecoder().decode(dec), 'Confidential PDF binary data');

  await assert.rejects(() => decryptBytesWithKey(key, enc1, 'vault:doc:b2:v1'));

  const tampered = base64ToBytes(enc1.cipherB64);
  tampered[0] ^= 0xff;
  const badPayload = { ...enc1, cipherB64: Buffer.from(tampered).toString('base64') };
  await assert.rejects(() => decryptBytesWithKey(key, badPayload, 'vault:doc:b1:v1'));
});

test('Shared vault payload & metadata validators reject malformed Base64, short IV/salt/GCM tag, and bad KDF', async () => {
  const { meta, docRecord } = await makeValidVaultFixture('doc_v1');
  assert.doesNotThrow(() => validateVaultMetaRecord(meta));
  assert.doesNotThrow(() => validateVaultPayload(docRecord.payload, 'vault:doc:doc_v1:v1', 1));

  assert.throws(() => validateVaultMetaRecord({ ...meta, saltB64: 'AAAA' }));
  assert.throws(() => validateVaultMetaRecord({ ...meta, verifierIvB64: 'AAAA' }));
  assert.throws(() => validateVaultMetaRecord({ ...meta, verifierCipherB64: 'AAAA' }));
  assert.throws(() => validateVaultMetaRecord({ ...meta, algorithm: 'PBKDF2-SHA1' }));
  assert.throws(() => validateVaultMetaRecord({ ...meta, iterations: 5000 }));
  assert.throws(() => validateVaultPayload({ ...docRecord.payload, ivB64: 'not*base64!' }, 'vault:doc:doc_v1:v1', 1));
  assert.throws(() => validateVaultPayload({ ...docRecord.payload, cipherB64: 'AAAA' }, 'vault:doc:doc_v1:v1', 1));
});

test('Encrypted backup envelope round-trips binary ZIP bytes and enforces strict bounds', async () => {
  const fakeZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5]);
  const env = await encryptBinaryBackupEnvelope(fakeZip, 'BackupSecret#99');
  const dec = await decryptBinaryBackupEnvelope(env, 'BackupSecret#99');
  assert.deepEqual(Array.from(dec), Array.from(fakeZip));
  await assert.rejects(() => decryptBinaryBackupEnvelope(env, 'WrongSecret#99'));

  const parsed = JSON.parse(env);
  await assert.rejects(() => decryptBinaryBackupEnvelope(JSON.stringify({ ...parsed, iterations: 50_000_000 }), 'BackupSecret#99'));
  await assert.rejects(() => decryptBinaryBackupEnvelope(JSON.stringify({ ...parsed, iterations: 1000 }), 'BackupSecret#99'));
  await assert.rejects(() => decryptBinaryBackupEnvelope(JSON.stringify({ ...parsed, version: 99 }), 'BackupSecret#99'));
  await assert.rejects(() => decryptBinaryBackupEnvelope(JSON.stringify({ ...parsed, kdf: 'SHA-1' }), 'BackupSecret#99'));
  await assert.rejects(() => decryptBinaryBackupEnvelope(JSON.stringify({ ...parsed, saltB64: 'AAAA' }), 'BackupSecret#99'));
  await assert.rejects(() => decryptBinaryBackupEnvelope('not-json', 'BackupSecret#99'));
  assert.equal(parsed.iterations, VAULT_KDF_ITERATIONS);
});

test('Backup inspector accepts valid mixed standard + vaulted + offloaded backup and rejects every mismatch', async () => {
  const { meta, docRecord } = await makeValidVaultFixture('book_vault');
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

  // 1. Valid mixed archive (1 standard PDF + 1 vaulted PDF + 1 offloaded book)
  const validZip = await buildMockBackupZip({
    books: [
      { id: 'book_plain', title: 'Plain PDF', format: 'pdf', inVault: false, offloaded: false },
      { id: 'book_vault', title: 'Secret PDF', format: 'pdf', inVault: true, offloaded: false },
      { id: 'book_off', title: 'Offloaded PDF', format: 'pdf', inVault: false, offloaded: true }
    ],
    documents: [
      { id: 'book_plain', path: 'documents/book_plain.pdf', mime: 'application/pdf', kind: 'binary' },
      { id: 'book_vault', path: 'documents/book_vault.vault.json', mime: 'application/json', kind: 'vault' }
    ],
    vaultMeta: [meta],
    extraFiles: [
      { name: 'documents/book_plain.pdf', data: pdfBytes },
      { name: 'documents/book_vault.vault.json', data: JSON.stringify(docRecord) }
    ]
  });
  const inspected = await inspectBackupZip(validZip);
  assert.equal(inspected.summary.books, 3);
  assert.equal(inspected.summary.vaultDocuments, 1);
  assert.equal(inspected.vaultData.vaultMeta.length, 1);

  // 2. Mismatch: inVault:true book pointing to plaintext kind:'binary' -> REJECT
  const mismatch1 = await buildMockBackupZip({
    books: [{ id: 'book_vault', title: 'Secret', format: 'pdf', inVault: true, offloaded: false }],
    documents: [{ id: 'book_vault', path: 'documents/book_vault.pdf', mime: 'application/pdf', kind: 'binary' }],
    vaultMeta: [meta],
    extraFiles: [{ name: 'documents/book_vault.pdf', data: pdfBytes }]
  });
  await assert.rejects(() => inspectBackupZip(mismatch1), /requires a matching kind:"vault"/);

  // 3. Mismatch: non-vault book pointing to kind:'vault' -> REJECT
  const mismatch2 = await buildMockBackupZip({
    books: [{ id: 'book_vault', title: 'Plain', format: 'pdf', inVault: false, offloaded: false }],
    documents: [{ id: 'book_vault', path: 'documents/book_vault.vault.json', mime: 'application/json', kind: 'vault' }],
    vaultMeta: [meta],
    extraFiles: [{ name: 'documents/book_vault.vault.json', data: JSON.stringify(docRecord) }]
  });
  await assert.rejects(() => inspectBackupZip(mismatch2), /cannot reference a kind:"vault"/);

  // 4. Mismatch: vault document present without data/vault.json -> REJECT
  const mismatch3 = await buildMockBackupZip({
    books: [{ id: 'book_vault', title: 'Secret', format: 'pdf', inVault: true, offloaded: false }],
    documents: [{ id: 'book_vault', path: 'documents/book_vault.vault.json', mime: 'application/json', kind: 'vault' }],
    vaultMeta: null,
    extraFiles: [{ name: 'documents/book_vault.vault.json', data: JSON.stringify(docRecord) }]
  });
  await assert.rejects(() => inspectBackupZip(mismatch3), /valid primary verifier/);

  // 5. Mismatch: book both inVault AND offloaded -> REJECT
  const mismatch4 = await buildMockBackupZip({
    books: [{ id: 'book_vault', title: 'Conflict', format: 'pdf', inVault: true, offloaded: true }],
    documents: [],
    vaultMeta: [meta],
    extraFiles: []
  });
  await assert.rejects(() => inspectBackupZip(mismatch4), /cannot be both vaulted and offloaded/);

  // 6. Mismatch: orphaned document with no book record -> REJECT
  const mismatch5 = await buildMockBackupZip({
    books: [],
    documents: [{ id: 'orphan_1', path: 'documents/orphan_1.pdf', mime: 'application/pdf', kind: 'binary' }],
    vaultMeta: null,
    extraFiles: [{ name: 'documents/orphan_1.pdf', data: pdfBytes }]
  });
  await assert.rejects(() => inspectBackupZip(mismatch5), /orphaned document/);

  // 7. Corrupted vault ciphertext (truncated <16-byte GCM tag) -> REJECT
  const badVaultZip = await buildMockBackupZip({
    books: [{ id: 'book_vault', title: 'Secret', format: 'pdf', inVault: true, offloaded: false }],
    documents: [{ id: 'book_vault', path: 'documents/book_vault.vault.json', mime: 'application/json', kind: 'vault' }],
    vaultMeta: [meta],
    extraFiles: [{ name: 'documents/book_vault.vault.json', data: JSON.stringify({ ...docRecord, payload: { ...docRecord.payload, cipherB64: 'AAAA' } }) }]
  });
  await assert.rejects(() => inspectBackupZip(badVaultZip), /ciphertext byte length/);
});

test('Exponential local rate-limiting schedule and audit redaction behave safely', () => {
  assert.equal(computeLockoutDurationMs(2), 0);
  assert.equal(computeLockoutDurationMs(3), 15_000);
  assert.equal(computeLockoutDurationMs(4), 30_000);

  const clean = redactAuditDetail('Error password=mysecret Bearer abc.def.ghi AIzaSyDemoSecretKey1234567890');
  assert.ok(!clean.includes('mysecret'));
  assert.ok(!clean.includes('abc.def.ghi'));
  assert.ok(!clean.includes('AIzaSyDemoSecretKey'));
});

test('Strict page range parser rejects out-of-bounds/malformed inputs and computes calibrated distance', () => {
  assert.deepEqual(parsePageRangeSpec('1-3, 5, 2', 8), [1, 2, 3, 5]);
  assert.deepEqual(parsePageRangeSpec('4-2', 8), [2, 3, 4]);
  assert.throws(() => parsePageRangeSpec('99-101', 8));
  assert.throws(() => parsePageRangeSpec('2abc', 8));
  assert.throws(() => parsePageRangeSpec('1-2-3', 8));
  assert.throws(() => parsePageRangeSpec('99', 8));
  assert.throws(() => parsePageRangeSpec('0', 8));
  assert.throws(() => parsePageRangeSpec('', 8));
  assert.throws(() => parsePageRangeSpec('invalid', 8));

  assert.equal(computeCalibratedDistance({ x: 0, y: 0 }, { x: 1, y: 0 }, 72, 72, 'in'), '1.0 in');
  assert.equal(computeCalibratedDistance({ x: 0, y: 0 }, { x: 1, y: 0 }, 72, 72, 'mm'), '25.4 mm');
  assert.equal(computeCalibratedDistance({ x: 0, y: 0 }, { x: 0, y: 1 }, 72, 72, 'cm'), '2.5 cm');
});


test('Whole-document AI chunking preserves Bengali/English source text and bounds chunk sizes', () => {
  const pages = [
    { page: 1, text: 'বাংলা পাঠ এবং English study content. '.repeat(30) },
    { page: 2, text: 'Second page has distinct facts, formulas, and definitions. '.repeat(25) }
  ];
  const chunks = splitDocumentTextIntoChunks(pages, 500);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 500));
  const joined = chunks.join('\n');
  assert.match(joined, /Page 1/);
  assert.match(joined, /Page 2/);
  assert.match(joined, /বাংলা পাঠ/);
  assert.match(joined, /distinct facts/);
});


test('Service Worker SHARED_CACHE matches app.js consumeSharedTargetFiles cache name', async () => {
  const swSrc = await fs.readFile(new URL('../sw.js', import.meta.url), 'utf8');
  const appSrc = await fs.readFile(new URL('../js/app.js', import.meta.url), 'utf8');
  const swMatch = swSrc.match(/const SHARED_CACHE = '([^']+)';/);
  assert.ok(swMatch, 'SHARED_CACHE constant missing in sw.js');
  assert.ok(appSrc.includes(`caches.open('${swMatch[1]}')`), `js/app.js must open ${swMatch[1]} to receive Android shared files`);
});

test('Whole-document AI summary aborts immediately when signal or shouldAbort fires', async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(
    () => runAiDocumentSummary({ pages: [{ page: 1, text: 'Sample text for abort test.' }], signal: ctrl.signal }),
    (err) => err?.name === 'AbortError'
  );
  await assert.rejects(
    () => runAiDocumentSummary({ pages: [{ page: 1, text: 'Sample text for abort test.' }], shouldAbort: () => true }),
    (err) => err?.name === 'AbortError'
  );
});

test('Backup restore accepts long whole-document AI summaries up to 55,000 characters', async () => {
  const longSummary = 'বাংলা ও English whole-document study guide. '.repeat(900); // ~39,600 chars
  const entries = [
    { name: 'manifest.json', data: JSON.stringify({ schemaVersion: 4, app: 'পড়াশোনা', exportedAt: '2026-12-21T00:00:00.000Z', documents: [] }) },
    { name: 'data/library.json', data: JSON.stringify({ books: [{ id: 'book_1', title: 'Study Book', format: 'pdf', inVault: false, offloaded: true }], bookmarks: [], collections: [] }) },
    { name: 'data/annotations.json', data: JSON.stringify({ annotations: [], edits: [], signatures: [] }) },
    { name: 'data/vocabulary.json', data: JSON.stringify({ vocab: [] }) },
    { name: 'data/settings-and-stats.json', data: JSON.stringify({ stats: [], settings: [], aiChats: [{ id: 'ai_1', documentId: 'book_1', role: 'assistant', text: longSummary, mode: 'Gemini · Entire Document' }] }) }
  ];
  const fullZip = await createZipArchive(entries);
  const parsed = await inspectBackupZip(fullZip);
  assert.equal(parsed.statsData.aiChats.length, 1);
  assert.equal(parsed.statsData.aiChats[0].text.length, longSummary.length);
});

test('Deployment CSP & manifest headers allow offline data/blob fetches and Share Target', async () => {
  const vercel = JSON.parse(await fs.readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const manifest = JSON.parse(await fs.readFile(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));
  const csp = vercel.headers[0].headers.find((h) => h.key === 'Content-Security-Policy')?.value || '';
  assert.match(csp, /connect-src[^;]*data:/);
  assert.match(csp, /connect-src[^;]*blob:/);
  assert.match(csp, /media-src[^;]*api\.dictionaryapi\.dev/);
  assert.equal(manifest.share_target?.action, './share-target');
});


test('Bengali PDF text normalizer preserves valid Bengali, repairs visual-order matras, and detects corrupted fonts', () => {
  // Already-valid Bengali words MUST remain completely untouched
  assert.equal(normalizeBengaliPdfText('স্টেশন'), 'স্টেশন');
  assert.equal(normalizeBengaliPdfText('করেছিল'), 'করেছিল');
  assert.equal(normalizeBengaliPdfText('অরণ্যের দিনরাত্রি'), 'অরণ্যের দিনরাত্রি');
  assert.equal(normalizeBengaliPdfText('নিজেই ট্রেন থেকে নামা'), 'নিজেই ট্রেন থেকে নামা');

  // Visual-order pre-base matras & split vowels -> logical Bengali Unicode
  assert.equal(normalizeBengaliPdfText('েস্টশন'), 'স্টেশন');
  assert.equal(normalizeBengaliPdfText('েকাথায়'), 'কোথায়'.normalize('NFC'));
  assert.equal(normalizeBengaliPdfText('িকন্তু'), 'কিন্তু');
  assert.equal(normalizeBengaliPdfText('েপৗঁছাল'), 'পৌঁছাল');
  assert.equal(normalizeBengaliPdfText('স ্ট েশন'), 'স্টেশন');

  // Corrupted legacy /ToUnicode Bengali extraction ("েইস স্ট") triggers visual OCR rescue
  assert.equal(looksLikeCorruptedBengali('েইস স্ট'), true);
  assert.equal(looksLikeCorruptedBengali('েস্টশন'), true);
  assert.equal(looksLikeCorruptedBengali('স্টেশন'), false);
  assert.equal(looksLikeCorruptedBengali('করেছিল'), false);
  assert.equal(looksLikeCorruptedBengali('অরণ্যের দিনরাত্রি'), false);
});


test('Backup restore preserves reflow annotation character offsets for accurate landscape highlighting', async () => {
  const entries = [
    { name: 'manifest.json', data: JSON.stringify({ schemaVersion: 4, app: 'পড়াশোনা', exportedAt: '2026-12-29T00:00:00.000Z', documents: [] }) },
    { name: 'data/library.json', data: JSON.stringify({ books: [{ id: 'book_md', title: 'Reflow Guide', format: 'md', inVault: false, offloaded: true }], bookmarks: [], collections: [] }) },
    { name: 'data/annotations.json', data: JSON.stringify({
      annotations: [{
        id: 'ann_1',
        documentId: 'book_md',
        page: 3,
        type: 'highlight',
        text: 'জ্যামিতিক',
        color: 'gold',
        startOffset: 92,
        endOffset: 100,
        rectangles: [{ x: 0.55, y: 0.28, width: 0.16, height: 0.03 }],
        note: '',
        replies: []
      }],
      edits: [],
      signatures: []
    }) },
    { name: 'data/vocabulary.json', data: JSON.stringify({ vocab: [] }) },
    { name: 'data/settings-and-stats.json', data: JSON.stringify({ stats: [], settings: [], aiChats: [] }) }
  ];
  const zip = await createZipArchive(entries);
  const parsed = await inspectBackupZip(zip);
  assert.equal(parsed.annData.annotations.length, 1);
  assert.equal(parsed.annData.annotations[0].startOffset, 92);
  assert.equal(parsed.annData.annotations[0].endOffset, 100);
});


test('Landscape selection uses official PDF.js TextLayer with data-main-rotation CSS, font metrics fallback, and cross-page clipping', async () => {
  const pdfSource = await fs.readFile(new URL('../js/pdf-engine.js', import.meta.url), 'utf8');
  const cssSource = await fs.readFile(new URL('../css/reader.css', import.meta.url), 'utf8');
  const annotationSource = await fs.readFile(new URL('../js/annotation-engine.js', import.meta.url), 'utf8');
  assert.match(pdfSource, /new this\.pdfjs\.TextLayer\(/);
  assert.match(pdfSource, /fontStyle\.ascent/);
  assert.match(pdfSource, /fontStyle\.descent/);
  assert.match(cssSource, /\.text-layer\[data-main-rotation="90"\]/);
  assert.match(cssSource, /\.text-layer\[data-main-rotation="180"\]/);
  assert.match(cssSource, /\.text-layer\[data-main-rotation="270"\]/);
  assert.match(annotationSource, /applyReflowInlineHighlights/);
  assert.match(annotationSource, /nodePage\(range\.startContainer\) !== pageEl/);
  assert.match(annotationSource, /clippedLeft = Math\.max\(r\.left, pageRect\.left\)/);
});

test('Auto-rotation refit uses Android visualViewport, matchMedia orientation query, and gravity-sensor fallback', async () => {
  const appSource = await fs.readFile(new URL('../js/app.js', import.meta.url), 'utf8');
  assert.match(appSource, /window\.visualViewport/);
  assert.match(appSource, /current\.orientation !== lastOrient/);
  assert.match(appSource, /visualViewport\?\.addEventListener\('resize'/);
  assert.match(appSource, /matchMedia\('\(orientation: landscape\)'\)/);
  assert.match(appSource, /bindSensorAutoRotate\(\)/);
});
