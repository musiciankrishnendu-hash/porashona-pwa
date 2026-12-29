# পড়াশোনা PWA v4.0.0 — Independent Security & Release Assessment

**Assessment Date:** 21 December 2026
**Baseline:** `porashona-v3.2.1-source-candidate.zip` (preserved intact)
**Release Candidate:** `porashona-v4.0.0-unified-pwa.zip`
**Release Classification:** `DEVELOPMENT READY` (Static source & integrity checks passed; vendor fetch build, Node tests, and real-device Android/iOS acceptance tests must be executed locally before production certification).

## Key Security Improvements Over v3.2.1
1. **HTTP Security Headers (`vercel.json`, `netlify.toml`):** Added strict CSP, HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and `Permissions-Policy`.
2. **PDF.js Sandboxing (`js/pdf-engine.js`, `js/pro-v4-suite.js`):** Enforced `enableScripting: false` and `isEvalSupported: false` on every PDF document load.
3. **EOL Library Replacement (`scripts/fetch-vendors.mjs`, `js/vendor-loader.js`):** Replaced unmaintained `pdf-lib@1.17.1` with `@cantoo/pdf-lib@2.5.0`.
4. **Zero-Trust Local Vault (`js/vault-engine.js`, `js/db.js` v4):** PBKDF2-HMAC-SHA256 (`600,000` iterations, 128-bit random salt) + AES-256-GCM (unique 96-bit random IV per encryption, AAD binding, exponential lockout, 10-min inactivity lock) + redacted security audit log.
5. **Safe Service Worker Updates (`sw.js`, `js/app.js`):** Removed unconditional `skipWaiting()` during install; updates apply only on explicit user confirmation when no write/export mutation is running.
6. **Zero-`innerHTML` New Modules:** `js/vault-engine.js` and `js/pro-v4-suite.js` contain `0` `.innerHTML`, `.outerHTML`, `eval()`, or `document.write()` sinks.

## Honest Residual Risks & Disclosed Limitations
- **Legacy v3.2.1 `.innerHTML` Templates:** Preserved `js/app.js` templates still use escaped `.innerHTML` in existing views (audited in v3.2.1 with `escapeHtml()` + strict validators). Full migration of all legacy templates to DOM factories can be done incrementally in v4.1 without risking v3.2.1 layout regressions.
- **Client-Side Cryptography Boundary:** Browser Web Crypto protects stored IndexedDB vault items and `.porashona.enc` backups against casual inspection, not against active XSS, malicious browser extensions, or compromised OS/devices. JavaScript cannot guarantee deterministic RAM wiping.
- **Vendor Build & Runtime Tests:** This sandbox lacks Node.js and outbound network access; run `npm run build && npm test` locally before deploying to Vercel/Netlify.
