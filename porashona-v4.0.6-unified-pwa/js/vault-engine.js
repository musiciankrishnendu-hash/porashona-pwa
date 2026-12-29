/**
 * Zero-Trust Cryptographic Vault & Redacted Audit Engine v4.0.0 for পড়াশোনা
 * - KDF: Web Crypto PBKDF2-HMAC-SHA256, 600,000 iterations, unique 128-bit random salt (OWASP baseline)
 * - Cipher: AES-256-GCM with fresh cryptographically secure 96-bit random IV per encryption (NEVER reused)
 * - Context Integrity: Additional Authenticated Data (AAD) binds document/backup context
 * - Honest Boundary Notice: Client-side browser cryptography protects IndexedDB blobs & exported
 *   .porashona.enc archives from casual inspection; it cannot defend against active XSS, malicious
 *   browser extensions, or a compromised device, and JS cannot guarantee deterministic RAM wiping.
 */
import { db, uid } from './db.js';

export const VAULT_KDF_ITERATIONS = 600_000;
export const VAULT_MIN_ITERATIONS = 100_000;
export const VAULT_MAX_ITERATIONS = 1_000_000;
export const VAULT_SALT_BYTES = 16;
export const VAULT_IV_BYTES = 12;
export const MAX_ENCRYPTED_ENVELOPE_BYTES = 360 * 1024 * 1024;
export const MAX_VAULT_ITEM_CIPHER_BYTES = 260 * 1024 * 1024;
export const GCM_TAG_BYTES = 16;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const VERIFIER_TEXT = 'PORASHONA_V4_VAULT_VERIFIER';
const MAX_AUDIT_ENTRIES = 350;

const enc = new TextEncoder();
const dec = new TextDecoder();

const REDACT_PATTERNS = [
  /(password|passphrase|pin|secret|token|apikey|api_key|key)\s*[:=]\s*\S+/gi,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /AIza[0-9A-Za-z_-]{20,}/g
];

export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < u8.length; i += step) {
    bin += String.fromCharCode(...u8.subarray(i, i + step));
  }
  return btoa(bin);
}

export function base64ToBytes(b64) {
  if (typeof b64 !== 'string' || !b64.length || b64.length % 4 !== 0 || !STRICT_BASE64_RE.test(b64)) {
    throw new Error('Malformed Base64 cryptographic payload.');
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function generateRandomBytes(len) {
  const out = new Uint8Array(len);
  crypto.getRandomValues(out);
  return out;
}

export function redactAuditDetail(detail) {
  let out = String(detail || '').slice(0, 320);
  for (const re of REDACT_PATTERNS) {
    out = out.replace(re, '[REDACTED]');
  }
  return out;
}

export async function logAuditEvent(category, action, detail, severity = 'info') {
  try {
    const entry = {
      id: uid('aud'),
      timestamp: Date.now(),
      category: String(category || 'system').slice(0, 32),
      action: String(action || 'event').slice(0, 80),
      detail: redactAuditDetail(detail),
      severity: severity === 'error' || severity === 'warn' ? severity : 'info'
    };
    await db.put('auditLog', entry);
    const all = await db.getAll('auditLog');
    if (all.length > MAX_AUDIT_ENTRIES) {
      all.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
      const excess = all.slice(0, all.length - MAX_AUDIT_ENTRIES);
      for (const old of excess) {
        await db.delete('auditLog', old.id);
      }
    }
  } catch {
    // Audit logging must never interrupt core user workflows
  }
}

export async function getRecentAuditEvents(limit = 60) {
  const all = await db.getAll('auditLog');
  all.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  return all.slice(0, limit);
}

export async function deriveAesGcmKey(passphrase, saltBytes, iterations = VAULT_KDF_ITERATIONS) {
  if (typeof passphrase !== 'string' || passphrase.length < 6) {
    throw new Error('Passphrase must be at least 6 characters.');
  }
  const keyMat = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const saltCopy = new Uint8Array(saltBytes.byteLength);
  saltCopy.set(saltBytes);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltCopy.buffer, iterations, hash: 'SHA-256' },
    keyMat,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptBytesWithKey(key, plainBytes, aad, keyVersion = 1) {
  const iv = generateRandomBytes(VAULT_IV_BYTES);
  const u8 = plainBytes instanceof Uint8Array ? plainBytes : new Uint8Array(plainBytes);
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv.buffer, additionalData: enc.encode(aad), tagLength: 128 },
    key,
    copy.buffer
  );
  return {
    ivB64: bytesToBase64(iv),
    cipherB64: bytesToBase64(new Uint8Array(cipherBuf)),
    aad,
    keyVersion
  };
}

/**
 * Pure, side-effect-free structural & cryptographic validator for AES-256-GCM vault payloads.
 * Reused by both runtime decryption and backup restore inspection before any DB write.
 */
export function validateVaultPayload(payload, expectedAad, minPlaintextBytes = 0) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid vault payload object.');
  }
  if (payload.aad !== expectedAad) {
    throw new Error('Cryptographic AAD mismatch — payload invalid or tampered.');
  }
  if (payload.keyVersion !== undefined && (!Number.isSafeInteger(payload.keyVersion) || payload.keyVersion < 1 || payload.keyVersion > 1000)) {
    throw new Error('Invalid vault payload keyVersion.');
  }
  if (typeof payload.cipherB64 !== 'string' || payload.cipherB64.length > Math.ceil((MAX_VAULT_ITEM_CIPHER_BYTES * 4) / 3) + 4) {
    throw new Error('Invalid or oversized vault ciphertext string.');
  }
  const iv = base64ToBytes(payload.ivB64);
  if (iv.byteLength !== VAULT_IV_BYTES) {
    throw new Error(`Invalid AES-GCM IV length (expected ${VAULT_IV_BYTES} bytes, got ${iv.byteLength}).`);
  }
  const cipher = base64ToBytes(payload.cipherB64);
  const minCipherBytes = GCM_TAG_BYTES + Math.max(0, minPlaintextBytes);
  if (cipher.byteLength < minCipherBytes || cipher.byteLength > MAX_VAULT_ITEM_CIPHER_BYTES) {
    throw new Error(`Invalid AES-GCM ciphertext byte length (${cipher.byteLength} bytes).`);
  }
  return { iv, cipher };
}

/**
 * Pure validator for vaultMeta ('primary') records prior to IndexedDB write.
 */
export function validateVaultMetaRecord(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    throw new Error('Invalid vault metadata record.');
  }
  if (meta.id !== 'primary') {
    throw new Error('Vault metadata must have id "primary".');
  }
  if (meta.algorithm !== 'PBKDF2-HMAC-SHA256') {
    throw new Error(`Unsupported vault KDF algorithm: ${meta.algorithm}`);
  }
  if (
    !Number.isSafeInteger(meta.iterations) ||
    meta.iterations < VAULT_MIN_ITERATIONS ||
    meta.iterations > VAULT_MAX_ITERATIONS
  ) {
    throw new Error(`Out-of-bounds vault KDF iterations: ${meta.iterations}`);
  }
  if (!Number.isSafeInteger(meta.keyVersion) || meta.keyVersion < 1 || meta.keyVersion > 1000) {
    throw new Error(`Invalid vault metadata keyVersion: ${meta.keyVersion}`);
  }
  const salt = base64ToBytes(meta.saltB64);
  if (salt.byteLength !== VAULT_SALT_BYTES) {
    throw new Error(`Invalid vault salt length (expected ${VAULT_SALT_BYTES} bytes, got ${salt.byteLength}).`);
  }
  validateVaultPayload(
    {
      ivB64: meta.verifierIvB64,
      cipherB64: meta.verifierCipherB64,
      aad: 'vault:verifier:v4',
      keyVersion: meta.keyVersion
    },
    'vault:verifier:v4',
    VERIFIER_TEXT.length
  );
  const failedAttempts = Number.isSafeInteger(meta.failedAttempts) && meta.failedAttempts >= 0 ? meta.failedAttempts : 0;
  const lockedUntil = Number.isSafeInteger(meta.lockedUntil) && meta.lockedUntil >= 0 ? meta.lockedUntil : 0;
  const createdAt = Number.isFinite(Number(meta.createdAt)) && Number(meta.createdAt) >= 0 ? Number(meta.createdAt) : 0;
  return {
    id: 'primary',
    saltB64: meta.saltB64,
    iterations: meta.iterations,
    algorithm: 'PBKDF2-HMAC-SHA256',
    verifierIvB64: meta.verifierIvB64,
    verifierCipherB64: meta.verifierCipherB64,
    failedAttempts,
    lockedUntil,
    keyVersion: meta.keyVersion,
    createdAt
  };
}

export async function decryptBytesWithKey(key, payload, expectedAad) {
  const { iv, cipher } = validateVaultPayload(payload, expectedAad, 0);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv.buffer, additionalData: enc.encode(expectedAad), tagLength: 128 },
    key,
    cipher.buffer
  );
  return new Uint8Array(plainBuf);
}

export function computeLockoutDurationMs(failedAttempts) {
  if (failedAttempts < 3) return 0;
  const step = Math.min(failedAttempts - 3, 6);
  return Math.min(15_000 * Math.pow(2, step), 15 * 60_000);
}

export async function initializeVault(passphrase) {
  const salt = generateRandomBytes(VAULT_SALT_BYTES);
  const key = await deriveAesGcmKey(passphrase, salt, VAULT_KDF_ITERATIONS);
  const verifier = await encryptBytesWithKey(key, enc.encode(VERIFIER_TEXT), 'vault:verifier:v4', 1);
  const meta = {
    id: 'primary',
    saltB64: bytesToBase64(salt),
    iterations: VAULT_KDF_ITERATIONS,
    algorithm: 'PBKDF2-HMAC-SHA256',
    verifierIvB64: verifier.ivB64,
    verifierCipherB64: verifier.cipherB64,
    failedAttempts: 0,
    lockedUntil: 0,
    keyVersion: 1,
    createdAt: Date.now()
  };
  await db.put('vaultMeta', meta);
  await logAuditEvent('vault', 'vault_initialized', 'PBKDF2-SHA256 (600k) + AES-256-GCM vault created');
  return { meta, key };
}

export async function unlockVaultWithPassphrase(passphrase) {
  const meta = await db.get('vaultMeta', 'primary');
  if (!meta) return { ok: false, notConfigured: true };
  const now = Date.now();
  if (meta.lockedUntil > now) {
    return { ok: false, retryAfterMs: meta.lockedUntil - now };
  }
  try {
    const key = await deriveAesGcmKey(passphrase, base64ToBytes(meta.saltB64), meta.iterations || VAULT_KDF_ITERATIONS);
    const plain = await decryptBytesWithKey(
      key,
      { ivB64: meta.verifierIvB64, cipherB64: meta.verifierCipherB64, aad: 'vault:verifier:v4', keyVersion: meta.keyVersion || 1 },
      'vault:verifier:v4'
    );
    if (dec.decode(plain) === VERIFIER_TEXT) {
      await db.put('vaultMeta', { ...meta, failedAttempts: 0, lockedUntil: 0 });
      await logAuditEvent('vault', 'vault_unlocked', 'Vault unlocked in memory');
      return { ok: true, key };
    }
  } catch {
    // Authentication tag verification failed (wrong passphrase)
  }

  const nextFail = (meta.failedAttempts || 0) + 1;
  const lockMs = computeLockoutDurationMs(nextFail);
  await db.put('vaultMeta', {
    ...meta,
    failedAttempts: nextFail,
    lockedUntil: lockMs > 0 ? Date.now() + lockMs : 0
  });
  await logAuditEvent('vault', 'vault_unlock_failed', `Failed attempt #${nextFail}`, 'warn');
  return { ok: false, retryAfterMs: lockMs || undefined };
}

export async function encryptBinaryBackupEnvelope(binaryBytes, passphrase) {
  const salt = generateRandomBytes(VAULT_SALT_BYTES);
  const key = await deriveAesGcmKey(passphrase, salt, VAULT_KDF_ITERATIONS);
  const payload = await encryptBytesWithKey(key, binaryBytes, 'porashona:zip-backup:v4', 1);
  return JSON.stringify({
    format: 'PORASHONA_ENCRYPTED_ZIP_BACKUP',
    version: 4,
    kdf: 'PBKDF2-HMAC-SHA256',
    iterations: VAULT_KDF_ITERATIONS,
    saltB64: bytesToBase64(salt),
    payload
  });
}

export async function decryptBinaryBackupEnvelope(envelopeText, passphrase) {
  if (typeof envelopeText !== 'string' || !envelopeText.length || envelopeText.length > MAX_ENCRYPTED_ENVELOPE_BYTES) {
    throw new Error('Encrypted backup file is empty or exceeds the safe maximum size.');
  }
  let parsed;
  try {
    parsed = JSON.parse(envelopeText);
  } catch {
    throw new Error('Invalid encrypted backup file: malformed JSON envelope.');
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.format !== 'PORASHONA_ENCRYPTED_ZIP_BACKUP' ||
    parsed.version !== 4 ||
    parsed.kdf !== 'PBKDF2-HMAC-SHA256'
  ) {
    throw new Error('Unsupported or invalid encrypted backup envelope format/version.');
  }
  if (
    !Number.isSafeInteger(parsed.iterations) ||
    parsed.iterations < VAULT_MIN_ITERATIONS ||
    parsed.iterations > VAULT_MAX_ITERATIONS
  ) {
    throw new Error(`Rejected out-of-bounds KDF iteration count (${parsed.iterations}).`);
  }
  const saltBytes = base64ToBytes(parsed.saltB64);
  if (saltBytes.byteLength !== VAULT_SALT_BYTES) {
    throw new Error('Invalid encrypted backup salt length (expected 16 bytes).');
  }
  if (
    !parsed.payload ||
    typeof parsed.payload !== 'object' ||
    typeof parsed.payload.ivB64 !== 'string' ||
    typeof parsed.payload.cipherB64 !== 'string' ||
    !parsed.payload.cipherB64.length ||
    parsed.payload.cipherB64.length > MAX_ENCRYPTED_ENVELOPE_BYTES
  ) {
    throw new Error('Invalid or oversized encrypted backup ciphertext.');
  }
  const key = await deriveAesGcmKey(passphrase, saltBytes, parsed.iterations);
  return decryptBytesWithKey(key, parsed.payload, 'porashona:zip-backup:v4');
}

class VaultSessionManager {
  constructor() {
    this.key = null;
    this.autoLockTimer = null;
    this.onLockCallbacks = new Set();
  }

  isUnlocked() { return Boolean(this.key); }
  async isConfigured() { return Boolean(await db.get('vaultMeta', 'primary')); }

  setKey(key) {
    this.key = key;
    this.touch();
  }

  touch() {
    if (this.autoLockTimer) clearTimeout(this.autoLockTimer);
    if (!this.key) return;
    this.autoLockTimer = setTimeout(() => this.lock('inactivity'), 10 * 60_000);
  }

  lock(reason = 'manual') {
    this.key = null;
    if (this.autoLockTimer) {
      clearTimeout(this.autoLockTimer);
      this.autoLockTimer = null;
    }
    logAuditEvent('vault', 'vault_locked', `Reason: ${reason}`);
    for (const cb of this.onLockCallbacks) {
      try { cb(reason); } catch {}
    }
  }

  onLock(cb) { this.onLockCallbacks.add(cb); }

  async encryptBookIntoVault(book, fileRec) {
    if (!this.key) throw new Error('Vault is locked.');
    if (!fileRec?.binary) throw new Error('Only stored PDF binaries can be moved to the encrypted vault.');
    this.touch();
    const raw = fileRec.binary instanceof ArrayBuffer ? new Uint8Array(fileRec.binary) : new Uint8Array(fileRec.binary);
    const payload = await encryptBytesWithKey(this.key, raw, `vault:doc:${book.id}:v1`, 1);
    await db.saveVaultBookAtomic(book, { id: book.id, payload, updatedAt: Date.now() });
    await logAuditEvent('vault', 'book_vaulted', `Encrypted "${book.title}" into AES-256-GCM vault`);
  }

  async decryptBookBinary(bookId) {
    if (!this.key) throw new Error('Vault is locked.');
    this.touch();
    const row = await db.get('vaultItems', bookId);
    if (!row?.payload) return null;
    const plain = await decryptBytesWithKey(this.key, row.payload, `vault:doc:${bookId}:v1`);
    return plain.buffer.slice(plain.byteOffset, plain.byteOffset + plain.byteLength);
  }

  async moveBookOutOfVault(book) {
    const buf = await this.decryptBookBinary(book.id);
    if (!buf) throw new Error('Encrypted payload missing.');
    await db.restoreVaultBookToPlainAtomic(book, { id: book.id, mime: 'application/pdf', binary: buf, updatedAt: Date.now() });
    await logAuditEvent('vault', 'book_unvaulted', `Decrypted "${book.title}" back to standard library`);
  }
}

export const vaultSession = new VaultSessionManager();
