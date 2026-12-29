# পড়াশোনা PWA V3.2.1 — Senior Engineering Security & Release Assessment

**Assessment date:** 19 December 2026  
**Source reviewed:** `porashona-pwa-v3.2.0.zip`  
**Recreated source release:** V3.2.1  
**Decision:** **NOT CERTIFIED FOR PRODUCTION DEPLOYMENT YET** — source-level security fixes and static checks passed, but the required vendor build and real-device acceptance gates have not passed in this environment.

## Executive assessment

V3.2.0 is a substantial improvement over the earlier source. The 3.1.x audit fixes are visible in the source: visual cover is honestly labelled, OCR and PDF loading use generation tokens, relinking compares a file fingerprint, microphone/camera streams are stopped on modal lifecycle events, deletes and backup merge use multi-store IndexedDB transactions, and search, pagination, image normalization, TTS, and analytics contain the corresponding remediation paths.

The follow-up review found additional untrusted-backup paths that were not fully covered by the V3.2.0 changelog. Those were fixed in the V3.2.1 source package:

1. AI chat `role` was interpolated into an HTML class attribute. Imported roles are now validated as `user` or `assistant`, and the renderer independently uses a strict allowlist.
2. Annotation `type` and page fields, bookmark page values, PDF edit page/geometry/point values, vocabulary review-box values, and reading-stat numeric values were not all schema-validated before being rendered or used in geometry. The backup import path now validates these fields and bounds text/geometry lengths.
3. ZIP restore previously chose JSZip's eager `entry.async()` expansion path when JSZip was present, checking total expanded bytes only after allocation. V3.2.1 routes restore through a bounded streaming DEFLATE reader, validates local/central header consistency, enforces the declared and aggregate output budget during decompression, verifies CRC-32, and rejects encrypted/ZIP64 entries.
4. Gemini API credentials were included in the portable settings backup. V3.2.1 excludes `geminiApiKey` on both export and restore.
5. The service-worker and share-target cache namespace is bumped to V3.2.1 to avoid stale V3.2.0 cache reuse.

## Technical validation completed

| Check | Result |
|---|---|
| ZIP archive integrity of supplied V3.2.0 | PASS |
| JavaScript syntax (`js/*.js`, build script, service worker) after V3.2.1 changes | PASS |
| Relative JS module imports | PASS — no unresolved relative imports found |
| HTML IDs | PASS — 156 IDs, no duplicates |
| Literal `$()` DOM references | PASS — 254 references, none unresolved against static/template IDs |
| Service-worker app-shell paths | PASS — all 28 paths exist in source tree |
| Web app manifest JSON and icon paths | PASS |
| Native ZIP round-trip with Bengali filename/content | PASS |
| DEFLATE ZIP extraction | PASS |
| Tampered ZIP declared-size test | PASS — rejected before accepting decompressed content |
| `npm run build` vendor download | **BLOCKED** — both jsDelivr and unpkg fetches failed from this isolated environment for all four required vendor assets |
| Browser/device end-to-end tests | NOT RUN — no real Android Chrome/iOS Safari session or production host available |

## Release blockers / residual risks

### 1. Vendor bundle build has not passed

The source archive intentionally does not include the four third-party engine binaries:

- `pdf.min.mjs`
- `pdf.worker.min.mjs`
- `pdf-lib.min.js`
- `jszip.min.js`

`npm run build` is configured to fetch and validate them and fail closed if any are unavailable. The attempted build in this environment failed because outbound fetches to both configured mirrors were unavailable. Therefore this package is a **source deployment candidate**, not a fully bundled offline artifact. Do not deploy the raw ZIP as a claimed offline-ready release. Run the build on the actual Vercel/Netlify builder and confirm the generated `vendor/manifest.json` lists all four assets as bundled.

The build script records SHA-256 digests and checks size/signature markers, but those digests are not compared with independently pinned expected hashes. For a higher supply-chain assurance level, add known-good checksum pins or a reproducible lockfile/integrity verification process.

### 2. Real browser/device acceptance is still required

Before production promotion, test on the actual supported devices and hosting origin:

- HTTPS installability and service-worker update lifecycle.
- PDF open, password-protected PDF, rotation, continuous scroll, search and OCR.
- Annotation/edit rendering and flattened PDF export on PDFs with intrinsic `/Rotate` values.
- ZIP export, restore (Merge and Replace), malformed archive rejection, and large-library behavior.
- Offline restart after first successful vendor caching, including PDF.js worker loading.
- Android Share → পড়াশোনা flow with PDF, Markdown and TXT files.
- Camera permission, microphone recording, modal close/backdrop cleanup, and TTS voice availability.

### 3. Product/security limitations

- The **Cover** tool is a visual overlay only. It does not remove original PDF text or graphics and is not secure redaction. Do not use it to conceal confidential information.
- OCR still relies on online-loaded Tesseract assets; offline OCR is not promised by this release.
- The Gemini API key remains a BYOK browser-side setting in IndexedDB. It is no longer placed in the request URL and is excluded from portable backups, but it is not encrypted against a compromised browser profile or same-origin script execution.
- Secure ZIP restore now requires browser support for `DecompressionStream('deflate-raw')` for compressed entries. Unsupported browsers will receive a restore error rather than use an unbounded eager-decompression fallback.

## Gemini model status

The selected model IDs are currently listed by Google's official documentation: `gemini-3.5-flash-lite` is generally available and `gemini-3.8-flash` is listed as a supported model. Model availability, API access, quotas, billing and regional restrictions still depend on the user's Google AI project and may change over time.

References:
- Google Gemini model lifecycle: https://docs.cloud.google.com/gemini/platform/models/model-versions
- Firebase AI Logic supported models: https://firebase.google.com/docs/ai-logic/models

## Deployment gate checklist

A release engineer should not mark production-ready until every item below is checked on the actual deployment:

- [ ] `npm run build` exits with code 0.
- [ ] `vendor/manifest.json` shows all four required engines bundled and verified.
- [ ] Vercel/Netlify deployment returns HTTP 200 for app shell, manifest, service worker, PDF.js module, PDF.js worker, pdf-lib and JSZip assets.
- [ ] Lighthouse/PWA installability checks pass over HTTPS.
- [ ] All device acceptance tests listed above pass.
- [ ] Backup/restore tested with a copy of real user data and a verified rollback plan.
- [ ] Production owner accepts the Cover-vs-secure-redaction limitation and online OCR limitation.

## Final decision

**V3.2.1 is a hardened source candidate with the follow-up source defects corrected and static/ZIP checks passing. It is not certified for production deployment yet.** The blocking item is not a known source syntax failure: the actual vendor build could not be completed here, and browser/device tests have not been performed. Once the deployment builder completes the vendor build and the device acceptance checklist passes, a release engineer can issue the production approval.
