# পড়াশোনা PWA v4.0.1 — Dual-Audit Resolution & Release Gate Summary

**Date:** 21 December 2026
**Release Artifact:** `porashona-v4.0.1-unified-pwa.zip`
**Base:** `porashona-v4.0.0-unified-pwa.zip`

## Dual-Audit Findings Closed in v4.0.1
1. **P0 CSP `connect-src` / `media-src` Fix:** Added `data: blob:` to `connect-src` and `https://api.dictionaryapi.dev` to `media-src` in `vercel.json` and `netlify.toml`.
2. **P0/P1 Vault Backup/Restore Data Loss Fix:** Schema v4 exports encrypted `vaultItems` + `vaultMeta` intact, validates ciphertext/AAD on restore, and prevents Replace All from wiping existing local vaults when restoring pre-v4 archives.
3. **P1 Vault Storage & `extractPagesToNewPdf()` Fixes:** Vaulted books display encrypted size + `🔒 Vault` badge instead of `Offloaded (0 KB)`; fixed `extractPagesToNewPdf()` options argument and unvault `mime` type.
4. **P2 Durable IndexedDB Transactions:** `tx()` and `getByIndex()` resolve strictly on `transaction.oncomplete`.
5. **P2 Bounded Encrypted Envelope Parser:** Enforces max size before `f.text()`, strict version/KDF/Base64/16-byte salt/12-byte IV checks, and bounded PBKDF2 iterations (`100k–1M`).
6. **P2 Vault Plaintext Flush:** `onBeforeVaultMove()` closes active reader and invalidates search/PDF caches before vault encryption.
7. **P2 Honest PDF Tooling:** Renamed to **Clear Standard Info Fields** and **Adjust Visible CropBox** with explicit notices and per-page margin validation; `parsePageRangeSpec()` rejects `99-101`, `2abc`, and empty sets; >2 split chunks bundle into `.zip`.
8. **P2 Supply-Chain Hardened Vendors:** Pinned `@cantoo/pdf-lib@2.11.1`, bundled verified `vendor/jszip.min.js` with pinned SHA-256 in `vendor/checksums.json`, and added cross-mirror SHA-256 agreement + `npm run lock-vendors`.
9. **Honest Security Boundaries:** Vault lockout is documented as best-effort local rate limiting; Cover, Info-field clearing, and CropBox remain clearly disclosed as visual/standard-field tools rather than deep cryptographic PDF sanitization.

## Final Deployment Gates (Run on Vercel / Local Node 18+)
1. `npm run build` exits 0 with all 4 engines verified (`pdf.min.mjs`, `pdf.worker.min.mjs`, `pdf-lib.min.js`, `jszip.min.js`).
2. `npm test` passes all automated unit tests in `tests/v4-security.test.mjs`.
3. Real-device HTTPS smoke test on Android Chrome confirms installability, offline PDF open, Share Target, Vault lock/backup/restore, and HD Scanner under live CSP.
