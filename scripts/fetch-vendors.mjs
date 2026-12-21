#!/usr/bin/env node
/**
 * Porashona Build Script v4.0.2 — Supply-Chain Hardened Offline Vendor Bundler
 * - Verifies pinned expected SHA-256 digests from vendor/checksums.json when locked (fail closed on mismatch)
 * - Cross-verifies SHA-256 byte-for-byte between primary (jsDelivr) and secondary (unpkg) mirrors when unlocked
 * - Validates minimum bundle sizes, non-HTML headers, and required JS engine signatures
 * - Run `npm run lock-vendors` on a network machine to pin all four SHA-256 hashes into vendor/checksums.json
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vendorDir = path.resolve(__dirname, '..', 'vendor');
const checksumsPath = path.join(vendorDir, 'checksums.json');
const verifyOnly = process.argv.includes('--verify-only');
const lockChecksums = process.argv.includes('--lock-checksums');

const ASSETS = [
  {
    name: 'pdf.min.mjs',
    version: 'pdfjs-dist@4.10.38',
    minBytes: 150000,
    requiredTokens: ['getDocument', 'GlobalWorkerOptions'],
    urls: [
      'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
      'https://unpkg.com/pdfjs-dist@4.10.38/build/pdf.min.mjs'
    ]
  },
  {
    name: 'pdf.worker.min.mjs',
    version: 'pdfjs-dist@4.10.38',
    minBytes: 400000,
    requiredTokens: ['WorkerMessageHandler'],
    urls: [
      'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs',
      'https://unpkg.com/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs'
    ]
  },
  {
    name: 'pdf-lib.min.js',
    version: '@cantoo/pdf-lib@2.11.1',
    minBytes: 250000,
    requiredTokens: ['PDFDocument', 'StandardFonts'],
    urls: [
      'https://cdn.jsdelivr.net/npm/@cantoo/pdf-lib@2.11.1/dist/pdf-lib.min.js',
      'https://unpkg.com/@cantoo/pdf-lib@2.11.1/dist/pdf-lib.min.js'
    ]
  },
  {
    name: 'jszip.min.js',
    version: 'jszip@3.10.1',
    minBytes: 50000,
    requiredTokens: ['JSZip', 'loadAsync'],
    urls: [
      'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
      'https://unpkg.com/jszip@3.10.1/dist/jszip.min.js'
    ]
  }
];

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function validateBundleBuffer(asset, buf, expectedSha256 = null) {
  if (!buf || buf.length < asset.minBytes) {
    return { ok: false, reason: `Bundle too small (${buf?.length || 0} bytes < ${asset.minBytes} bytes)` };
  }
  const head = buf.subarray(0, 512).toString('utf8').toLowerCase();
  if (head.includes('<!doctype html') || head.includes('<html')) {
    return { ok: false, reason: 'Received HTML error page instead of JavaScript bundle' };
  }
  const text = buf.toString('utf8');
  for (const token of asset.requiredTokens) {
    if (!text.includes(token)) {
      return { ok: false, reason: `Missing expected engine signature "${token}"` };
    }
  }
  const digest = sha256Hex(buf);
  if (expectedSha256 && digest.toLowerCase() !== String(expectedSha256).toLowerCase()) {
    return { ok: false, reason: `SHA-256 mismatch (got ${digest.slice(0, 12)}…, expected ${expectedSha256.slice(0, 12)}…)` };
  }
  return { ok: true, sha256: digest, bytes: buf.length };
}

async function fetchValidMirror(asset, url, expectedSha256) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const check = validateBundleBuffer(asset, buf, expectedSha256);
  if (!check.ok) throw new Error(check.reason);
  return { buf, check, url };
}

async function processAsset(asset, expectedSha256) {
  const dest = path.join(vendorDir, asset.name);
  try {
    const existing = await fs.readFile(dest);
    const check = validateBundleBuffer(asset, existing, expectedSha256);
    if (check.ok) {
      console.log(`[vendor] Verified existing: ${asset.name} (${Math.round(check.bytes / 1024)} KB, sha256:${check.sha256.slice(0, 12)}…${expectedSha256 ? ' pinned ✓' : ''})`);
      return { name: asset.name, version: asset.version, bundled: true, bytes: check.bytes, sha256: check.sha256, pinned: Boolean(expectedSha256) };
    }
    console.warn(`[vendor] Existing ${asset.name} failed validation (${check.reason}); removing.`);
    if (!verifyOnly) await fs.rm(dest, { force: true });
  } catch {}

  if (verifyOnly) {
    return { name: asset.name, version: asset.version, bundled: false, reason: 'Missing or invalid in --verify-only mode' };
  }

  // Case A: Pinned SHA-256 exists in vendor/checksums.json -> accept first mirror matching the trusted pin.
  if (expectedSha256) {
    const errors = [];
    for (const url of asset.urls) {
      try {
        console.log(`[vendor] Fetching pinned ${asset.name} from ${url}...`);
        const fetched = await fetchValidMirror(asset, url, expectedSha256);
        await fs.writeFile(dest, fetched.buf);
        console.log(`[vendor] Saved & pinned-SHA256 verified ${asset.name} (${Math.round(fetched.check.bytes / 1024)} KB)`);
        return {
          name: asset.name,
          version: asset.version,
          bundled: true,
          bytes: fetched.check.bytes,
          sha256: fetched.check.sha256,
          pinned: true,
          crossVerified: false,
          source: fetched.url
        };
      } catch (err) {
        errors.push(`${url}: ${err.message}`);
        console.warn(`[vendor] Pinned mirror failed for ${asset.name}: ${err.message}`);
      }
    }
    console.error(`[vendor] ERROR: Could not fetch pinned ${asset.name} (${errors.join(' | ')})`);
    return { name: asset.name, version: asset.version, bundled: false };
  }

  // Case B: No pinned SHA-256 yet -> FAIL-CLOSED dual-mirror consensus required!
  // Both independent mirrors MUST succeed and produce byte-identical SHA-256 digests.
  if (asset.urls.length < 2) {
    console.error(`[vendor] ERROR: Unpinned asset ${asset.name} requires at least 2 independent mirrors.`);
    return { name: asset.name, version: asset.version, bundled: false };
  }

  const mirrorResults = [];
  const errors = [];
  for (const url of asset.urls) {
    try {
      console.log(`[vendor] Dual-mirror fetch ${asset.name} from ${url}...`);
      const fetched = await fetchValidMirror(asset, url, null);
      mirrorResults.push(fetched);
    } catch (err) {
      errors.push(`${url}: ${err.message}`);
      console.error(`[vendor] Dual-mirror fetch FAILED for ${asset.name} at ${url}: ${err.message}`);
    }
  }

  if (mirrorResults.length < 2) {
    console.error(`[vendor] ERROR: Fail-closed dual-mirror check rejected ${asset.name} — only ${mirrorResults.length}/${asset.urls.length} mirror(s) succeeded (${errors.join(' | ')}).`);
    return { name: asset.name, version: asset.version, bundled: false };
  }

  const refHash = mirrorResults[0].check.sha256;
  const allMatch = mirrorResults.every((m) => m.check.sha256 === refHash);
  if (!allMatch) {
    console.error(`[vendor] ERROR: Cross-mirror SHA-256 MISMATCH for ${asset.name}! Refusing to bundle.`);
    return { name: asset.name, version: asset.version, bundled: false };
  }

  const chosen = mirrorResults[0];
  await fs.writeFile(dest, chosen.buf);
  console.log(`[vendor] Dual-mirror SHA-256 consensus verified & saved ${asset.name} (${Math.round(chosen.check.bytes / 1024)} KB, sha256:${refHash.slice(0, 12)}…)`);
  return {
    name: asset.name,
    version: asset.version,
    bundled: true,
    bytes: chosen.check.bytes,
    sha256: refHash,
    pinned: false,
    crossVerified: true,
    mirrorsVerified: mirrorResults.length,
    source: chosen.url
  };

  console.error(`[vendor] ERROR: Required offline asset missing or invalid: ${asset.name} (${errors.join(' | ')})`);
  return { name: asset.name, version: asset.version, bundled: false };
}

async function main() {
  await fs.mkdir(vendorDir, { recursive: true });
  let checksums = {};
  try {
    checksums = JSON.parse(await fs.readFile(checksumsPath, 'utf8'));
  } catch {}

  const results = [];
  for (const asset of ASSETS) {
    const pinnedHash = checksums?.[asset.name]?.version === asset.version ? (checksums[asset.name].sha256 || null) : null;
    const res = await processAsset(asset, pinnedHash);
    results.push(res);
    if (lockChecksums && res.bundled && res.sha256 && (res.pinned || res.crossVerified)) {
      checksums[asset.name] = { version: asset.version, sha256: res.sha256 };
    }
  }

  await fs.writeFile(
    path.join(vendorDir, 'manifest.json'),
    JSON.stringify({ builtAt: new Date().toISOString(), assets: results }, null, 2) + '\n'
  );
  if (lockChecksums) {
    await fs.writeFile(checksumsPath, JSON.stringify(checksums, null, 2) + '\n');
    console.log('[vendor] Updated vendor/checksums.json with verified SHA-256 digests.');
  }

  const missing = results.filter((item) => !item.bundled);
  if (missing.length) {
    throw new Error(`Build blocked: ${missing.map((item) => item.name).join(', ')} failed bundle integrity verification.`);
  }
  console.log('[vendor] All required offline engines verified (size, signatures & SHA-256).');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
