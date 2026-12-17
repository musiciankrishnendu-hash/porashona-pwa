#!/usr/bin/env node
/**
 * Porashona Build Script — Bundles pinned offline vendor assets into ./vendor/
 * Runs automatically on Vercel / Netlify (`npm run build`) or locally via `node scripts/fetch-vendors.mjs`.
 * Keeps the production PWA 100% self-hosted with zero runtime CDN dependency.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vendorDir = path.resolve(__dirname, '..', 'vendor');

const ASSETS = [
  {
    name: 'pdf.min.mjs',
    urls: [
      'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
      'https://unpkg.com/pdfjs-dist@4.10.38/build/pdf.min.mjs'
    ]
  },
  {
    name: 'pdf.worker.min.mjs',
    urls: [
      'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs',
      'https://unpkg.com/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs'
    ]
  },
  {
    name: 'pdf-lib.min.js',
    urls: [
      'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js',
      'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js'
    ]
  },
  {
    name: 'jszip.min.js',
    urls: [
      'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
      'https://unpkg.com/jszip@3.10.1/dist/jszip.min.js'
    ]
  }
];

async function downloadFile(asset) {
  const dest = path.join(vendorDir, asset.name);
  try {
    const stat = await fs.stat(dest);
    if (stat.size > 1024) {
      const existing = await fs.readFile(dest);
      const head = existing.subarray(0, 512).toString('utf8').toLowerCase();
      if (!head.includes('<!doctype html') && !head.includes('<html')) {
        console.log(`[vendor] Already bundled: ${asset.name} (${Math.round(stat.size / 1024)} KB)`);
        return true;
      }
      await fs.rm(dest, { force: true });
    }
  } catch {}

  for (const url of asset.urls) {
    try {
      console.log(`[vendor] Fetching ${asset.name} from ${url}...`);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const head = buf.subarray(0, 512).toString('utf8').toLowerCase();
      if (buf.length < 1024 || head.includes('<!doctype html') || head.includes('<html')) {
        throw new Error(`Downloaded content is not a valid JavaScript bundle (${buf.length} bytes)`);
      }
      await fs.writeFile(dest, buf);
      console.log(`[vendor] Saved ${asset.name} (${Math.round(buf.length / 1024)} KB)`);
      return true;
    } catch (err) {
      console.warn(`[vendor] Mirror failed for ${asset.name}: ${err.message}`);
    }
  }
  console.error(`[vendor] ERROR: Required offline asset missing: ${asset.name}`);
  return false;
}

async function main() {
  await fs.mkdir(vendorDir, { recursive: true });
  const results = [];
  for (const asset of ASSETS) {
    const ok = await downloadFile(asset);
    results.push({ name: asset.name, bundled: ok });
  }
  await fs.writeFile(
    path.join(vendorDir, 'manifest.json'),
    JSON.stringify({ builtAt: new Date().toISOString(), assets: results }, null, 2)
  );
  const missing = results.filter((item) => !item.bundled);
  if (missing.length) {
    throw new Error(`Build blocked: ${missing.map((item) => item.name).join(', ')} could not be bundled. Do not deploy expecting offline PDF support.`);
  }
  console.log('[vendor] All required offline engines verified and bundled.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
