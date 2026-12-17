# Changelog

## 2.1.1 — Reliability patch

- Restrict service-worker cache cleanup to caches owned by Porashona.
- Verify each app-shell asset individually and report offline PDF readiness only when PDF.js and its worker are cached or bundled.
- Return a failed cache result if any requested engine asset fails to download.
- Make vendor bundling fail the production build when a required bundle is missing or obviously invalid.
- Validate backup metadata, document paths, duplicate IDs, referenced document payloads, and row IDs before restore.
- Replace mode now clears and repopulates IndexedDB in one read/write transaction so failed writes roll back.
- Cancel superseded searches while the page index is being built; remove the silent 600-occurrence truncation.
- Explicitly disclose that OCR assets are not bundled for offline OCR.

## Validation performed

- JavaScript and MJS syntax checks passed.
- All 25 service-worker app-shell paths exist.
- Manifest parses as JSON.
- 108 HTML IDs checked; no duplicates.
- No browser/device installation or real offline execution test has been performed in this environment.
