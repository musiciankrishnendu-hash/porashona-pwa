# Changelog

## 4.0.9 — Unified Landscape Rotation & Selection Release (Best of Both v4.0.8 Builds + Rotation CSS Bugfix)

- **Fixed Missing `data-main-rotation` CSS for Official PDF.js `TextLayer` (`css/reader.css`, `js/pdf-engine.js`):** Added `.text-layer[data-main-rotation="90" | "180" | "270"]` transforms, `--scale-round-x/y`, and `top: 0; left: 0;` positioning so Mozilla PDF.js v4.10's official `TextLayer` aligns pixel-for-pixel on rotated `90°`/`180°`/`270°` pages.
- **Fixed Rotated Fallback Baseline Math (`js/pdf-engine.js`):** Used PDF `fontStyle.ascent`/`descent` metrics inside `rotate(angle) translateY(-fontAscent px)` instead of subtracting from `top` before rotation (which shifted `90°`/`270°` spans sideways).
- **Merged `visualViewport` + `matchMedia` Auto-Rotation Refit with Gravity-Sensor Auto-Rotate (`js/app.js`):** Combines `window.visualViewport` orientation detection, `visualViewport.resize`, `matchMedia('(orientation: landscape)')`, and clean `settleTimer` handling (eliminating stale Android `screen.orientation.type`) with `bindSensorAutoRotate()` tilt-sensor support when OS Auto-rotate is OFF.
- **Merged Cross-Page & Out-of-Page Selection Clipping with Zero-Drift Inline Reflow `<mark>` Highlights (`js/annotation-engine.js`):** Rejects cross-page selections, drops out-of-page range rects before clipping, and keeps native inline `<mark class="reflow-ann-mark">` highlights on reflowable pages so Portrait ↔ Landscape highlights never drift.
- **Expanded Automated Regression Suite (`tests/v4-security.test.mjs`):** Added contract checks covering official `TextLayer` rotation CSS, font metrics fallback, cross-page clipping, inline reflow marks, `visualViewport`/`matchMedia` detection, and sensor auto-rotate (15 suites total).

## 4.0.8 — Gravity-Sensor Auto-Rotate, Inline Zero-Drift Reflow Highlights & Official PDF.js TextLayer

- **Gravity-Sensor Auto-Rotate Engine (`js/app.js`):** Added `bindSensorAutoRotate()` using `devicemotion` gravity vectors (with `deviceorientation` fallback, flat-desk rejection, and 420ms hysteresis). Tilting your phone sideways in **Auto** mode now auto-rotates PDFs even if Android Quick Settings Auto-rotate is turned OFF, while cooperating seamlessly with OS rotation (never double-rotating when OS Auto-rotate is ON).
- **Zero-Drift Inline Reflow Highlights (`js/annotation-engine.js`, `css/reader.css`):** Replaced SVG overlay rectangles on `.reflow-page` with native inline `<mark class="reflow-ann-mark">` elements wrapped around the exact character range inside `.reflow-content`, making highlight drift mathematically impossible across Portrait, Landscape, zoom, and font-size changes.
- **Official PDF.js v4.10 `TextLayer` + Landscape Width Fit (`js/pdf-engine.js`, `css/reader.css`, `js/app.js`):** Switched fixed PDF text selection to Mozilla PDF.js v4.10's official `new pdfjs.TextLayer(...).render()` with `--scale-factor` / `--total-scale-factor` CSS rules, and switched native Landscape single-page PDFs to fit-to-width (up to 1180px) instead of shrinking portrait PDFs down to 5px text.

## 4.0.7 — Auto-Rotation Unlock Fix & Exact Landscape Word Highlighting / Selection

- **Fixed Auto-Rotation Unlock & Refit (`js/app.js`):** Exits fullscreen *before* calling `screen.orientation.unlock()` (preventing Android Chrome sticky locks), syncs `#orientationBar` active button state on load and book open, unlocks orientation cleanly when opening a book in `Auto` mode, prevents `Page 90°` from sticking at `Page 270°` on reflowable text books, and adds a dual-pass `orientationchange` settle refit (`150ms` + `280ms` follow-up) so layout dimensions always match the rotated screen.
- **Fixed False Highlight/Word Selection in Landscape Reflow View (`js/annotation-engine.js`, `js/app.js`, `js/backup-engine.js`):** Captures exact character offsets (`startOffset`, `endOffset`) on reflowable Markdown/TXT/Reflow-PDF pages and dynamically recomputes live DOM `Range` rectangles (with automatic exact-text fallback for older highlights) on every render and rotation—keeping highlights like `জ্যামিতিক` locked to the exact word in both Portrait and Landscape.
- **Fixed PDF `.text-layer` Baseline & Font Alignment (`js/pdf-engine.js`, `css/reader.css`):** Matched `sans-serif` font family between canvas `measureText` and `.text-layer span` and corrected vertical baseline alignment (`translateY(-84%)`), eliminating vertical/horizontal word-selection drift on fixed PDFs in landscape view.

## 4.0.6 — Exact Bengali PDF Word Meaning (Normalization + Visual Word OCR) & Zero-Shake Reader Engine

### 1. Exact Bengali PDF Word Meaning Fix
- **Pixel-Accurate `.text-layer` Alignment (`js/pdf-engine.js`):** Added canvas `measureText`-based horizontal `scaleX` scaling to every PDF text span so invisible selection boxes align pixel-for-pixel with visible Bengali/English PDF glyphs.
- **Bengali Visual-to-Logical Unicode Repair (`js/vocab-engine.js`):** Added `normalizeBengaliPdfText()` to normalize NFC, reorder visual-order pre-base vowel signs (`ি`, `ে`, `ৈ`) after consonant/conjunct clusters (`েস্টশন` → `স্টেশন`), combine split `ে`+`া`→`ো` and `ে`+`ৗ`→`ৌ`, and strip stray span spaces before matras/hasanta.
- **Legacy Broken-Font Visual OCR Rescue (`js/pdf-engine.js`, `js/search-engine.js`, `js/app.js`):** Added `looksLikeCorruptedBengali()` + `captureSelectionCropCanvas()` (3x upscaled high-contrast word crop) + `runOcrOnWordCanvas()` (`ben+eng`). When a legacy Bengali PDF has a corrupted `/ToUnicode` map (e.g., extracting `েইস স্ট` for `স্টেশন`), the Dictionary modal displays the exact cropped PDF word and automatically runs fast word-level OCR to recover and look up the exact Bengali word (plus a manual **🔍 Read Exact Word (OCR)** button).

### 2. Zero-Shake PDF Rendering Engine
- **Eliminated Android Chrome Resize Jitter (`js/app.js`):** `bindViewportRotationListeners()` now ignores minor viewport height fluctuations caused by Android Chrome's URL bar, Touch-to-Search bar, or soft keyboard, and refits smoothly in-place (`preserveFrames: true`) only on genuine width/orientation changes.
- **Eliminated Fit-100% Micro-Scroll Wobble (`js/pdf-engine.js`):** Increased Fit viewport padding margins (`30px` H, `38px` V > `.reader-viewport` padding) so 100% Fit sits completely still with zero accidental scroll oscillation.
- **Eliminated Pinch-to-Zoom Fight & Jump (`js/app.js`, `css/reader.css`):** Prevented native scroll/bounce during 2-finger pinch (`{ passive: false }` + `e.preventDefault()` on 2 touches), preserved relative scroll center across Hi-DPI zoom swaps, removed global `scroll-behavior: smooth` oscillation, added `overscroll-behavior: contain`, made `will-change: transform` transient (`.is-zooming` only during active zoom), and added a monotonic `renderGeneration` guard to stop overlapping render races.

## 4.0.5 — Line-by-Line Syntax Audit Hotfix & Production-Ready Final Source

- **Fixed P0 Fatal Syntax Error (`js/ai-assistant.js`):** Fixed unescaped literal newlines inside single-quoted `summaries.join('\n\n')` calls introduced in v4.0.4 that would have thrown a `SyntaxError` on module import. Verified all 21 JS/MJS files with a strict ECMAScript string/regex/bracket tokenizer (0 syntax issues).
- **Fixed P2 Quick Open (Ephemeral) AI Chat Leak & Page-Summary Race (`js/app.js`):** Guarded `runAction()` and `runFullDocumentSummary()` against switching/closing documents mid-request and skipped writing `aiChats` to IndexedDB for zero-storage ephemeral Quick Open files.
- **Hardened Service Worker Vendor Precache & Offline HEAD (`sw.js`):** Rejected accidental HTML responses during vendor precaching and handled offline `HEAD /vendor/` cleanly with HTTP 503 instead of an unhandled rejection.
- **Expanded Automated Regression Suite (`tests/v4-security.test.mjs`):** Cleaned up test harness and added CSP + Share Target manifest assertions (11 test suites total).

## 4.0.4 — Share Target Regression Hotfix & Instant-Cancel Whole-Document AI Summary

- **Fixed P1 Android Share Target Cache Mismatch (`sw.js`, `js/app.js`):** Synchronized `SHARED_CACHE` (`porashona-shared-v4.0.4`) between `sw.js` and `consumeSharedTargetFiles()` in `js/app.js`, and wired `GET_CACHE_STATUS` to report the live Service Worker version dynamically so diagnostics never drift out of sync.
- **Added Instant Cancellation & AbortSignal to Whole-Document AI Summary (`js/ai-assistant.js`, `js/app.js`):** Added a live **Cancel** button and `AbortController` / `shouldAbort()` wiring so switching documents, closing the reader, or cancelling aborts the active `fetch()` immediately without burning remaining Gemini API calls.
- **Single-Chunk Direct Summary Fast Path (`js/ai-assistant.js`):** Short documents fitting within one 16k-character chunk now synthesize the structured study guide in a single Gemini call instead of double-summarizing.
- **Backup Compatibility for Long AI Summaries (`js/backup-engine.js`, `js/ai-assistant.js`):** Raised `sanitizeAiChatRow()` text ceiling to `60,000` characters and clamped saved AI chat entries to `55,000` characters so verbose bilingual whole-document summaries never block future backup restores.
- **Fixed Privacy Modal Border Token (`js/app.js`):** Replaced undefined `var(--border)` with `var(--border-subtle)`.
- **Expanded Regression Tests (`tests/v4-security.test.mjs`):** Added automated checks for SW/app Share Target cache alignment, instant summary abort handling, and long AI summary backup restoration (10 test suites total).

## 4.0.3 — Whole-Document AI Study Summary
- Added **Summarize Entire Selected File** to Reader Studio → AI.
- Extracts readable text across all pages, with stale-document protection and progress reporting.
- Uses bounded hierarchical Gemini summarization with a structured study output; Bengali and mixed Bengali/English are supported.
- Adds explicit privacy confirmation before sending full-document text to Google Gemini. Offline/no-key mode uses a local extractive summary.
- Enforces 800,000-character and 60-section limits; scanned PDFs require OCR first.
- Bumped service-worker cache namespaces to v4.0.3 to prevent stale AI UI/module reuse.

## 4.0.2 — Final Source Release Candidate (1-to-1 Vault Backup Invariants, Fail-Closed Dual-Mirror Bundler & Integration Test Suite)

- **Enforced Strict 1-to-1 Vault/Book/Document Consistency (`js/backup-engine.js`):** `inspectBackupZip()` now enforces duplicate-book rejection, `inVault && offloaded` mutual exclusion, `book.inVault => kind:"vault"`, `!book.inVault && !book.offloaded => kind:"binary"|"pages"` matching `book.format`, zero orphan documents, and mandatory primary verifier presence whenever vault documents exist. Also fixed literal dot escaping (`\.`) in `expectedPathRegex`.
- **Shared Strict Vault Crypto & Metadata Validators (`js/vault-engine.js`, `js/backup-engine.js`):** Added pure `validateVaultPayload()` and `validateVaultMetaRecord()` enforcing canonical Base64, 16-byte salt, 12-byte GCM IV, >=16-byte GCM tag-bearing ciphertext, supported KDF/algorithm, and bounded iterations before opening any IndexedDB write transaction.
- **Strictly Fail-Closed Dual-Mirror Vendor Bundler (`scripts/fetch-vendors.mjs`):** For unpinned assets (`sha256: null` in `vendor/checksums.json`), BOTH independent mirrors (`jsDelivr` and `unpkg`) must now succeed and return byte-identical SHA-256 digests before any file is written or locked with `--lock-checksums`. Single-mirror fallback is rejected fail-closed.
- **Expanded Automated Integration Tests (`tests/v4-security.test.mjs`, `js/vendor-loader.js`):** Made `loadJsZip()` Node-safe and added end-to-end backup ZIP build + `inspectBackupZip()` integration tests covering valid mixed standard/vaulted/offloaded backups and 6 distinct mismatch/corruption rejection cases.

## 4.0.1 — Certified Production Release Candidate (All Dual-Audit P0/P1/P2 Fixes)

### P0 & P1 Blockers Fixed
- **CSP Production Fix (`vercel.json`, `netlify.toml`):** Added `data: blob:` to `connect-src` (restoring `fetch(dataUrl)` in HD Scanner, Photos-to-PDF, Text-to-PDF, and Bengali/Image/Signature PDF export) and `https://api.dictionaryapi.dev` to `media-src` (restoring English pronunciation audio).
- **Vault-Safe Backup & Restore v4 (`js/backup-engine.js`, `js/db.js`, `js/app.js`):** Full ZIP and `.porashona.enc` backups now pack AES-256-GCM encrypted `vaultItems` (`documents/<id>.vault.json`) and `vaultMeta` (`data/vault.json`) without decrypting them, validate vault ciphertext & verifier metadata on inspect, and preserve existing local vaults when restoring older v2/v3 backups in Replace All mode.
- **Durable IndexedDB Commits (`js/db.js`):** `tx()` and `getByIndex()` now capture request results and resolve strictly inside `transaction.oncomplete`, rejecting cleanly on error or abort.

### P2 Security, Accuracy & UX Hardening
- **Bounded `.porashona.enc` Envelope Parser (`js/vault-engine.js`, `js/pro-v4-suite.js`):** Enforces 360 MB file cap before reading, validates `version === 4`, `kdf === 'PBKDF2-HMAC-SHA256'`, exact 16-byte salt, exact 12-byte IV, strict Base64, and bounded PBKDF2 iterations (`100,000–1,000,000`).
- **Vault Lifecycle Plaintext Flush & Storage Accuracy (`js/app.js`, `js/db.js`, `js/vault-engine.js`):** Moving a book into the Vault closes/flushes any active reader/search cache via `onBeforeVaultMove()`; `moveBookOutOfVault()` restores `mime: 'application/pdf'`; Storage Cleanup accurately displays encrypted vault sizes and `🔒 Vault` badges.
- **Honest PDF Tool Labels & Safe Geometry (`js/pdf-studio-tools.js`, `js/pro-v4-suite.js`):** Relabeled Metadata editor to **Clear Standard Info Fields** (with explicit XMP/attachment limitation notice), relabeled CropBox to **Adjust Visible CropBox** (with per-page dimension guard & recoverability note), hardened `parsePageRangeSpec()` to reject out-of-bounds ranges (`99-101`) and trailing garbage (`2abc`), fixed `extractPagesToNewPdf()` options argument, bundled >2 split PDF parts into a single `.zip`, added `try/catch` + `disabled` guards on Info buttons, and fixed sticky-note reply `r.at` dates.
- **Supply-Chain Hardened Vendor Bundler (`scripts/fetch-vendors.mjs`, `vendor/checksums.json`, `vendor/jszip.min.js`):** Upgraded `@cantoo/pdf-lib` to `2.11.1`, bundled verified `vendor/jszip.min.js` v3.10.1 with pinned SHA-256, and added cross-mirror SHA-256 agreement (jsDelivr == unpkg) + `npm run lock-vendors` checksum locking.

## 4.0.0 — Unified Zero-Trust Hardening & Pro PDF Studio Upgrade (Built on v3.2.1 Baseline)
- **Preserved 100% of v3.2.1 Literary & Mobile Reading Core:** 60fps GPU zoom + double-buffered Hi-DPI render, rotation-locked highlights (`0°/90°/180°/270°`), landscape tap-to-turn, Android Chrome Web Share Target (`POST /share-target`), `.pdf`/`.md`/`.txt` support, Vocabulary + Offline Glossary + Flashcards, Reading Stats, PNG Quote Cards, Optional Gemini AI, and Bounded Streaming ZIP Backup.
- **Hardened HTTP Security Headers (`vercel.json` & `netlify.toml`):** Enforced strict Content-Security-Policy (CSP), HSTS (`max-age=63072000; includeSubDomains; preload`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and `Permissions-Policy`.
- **PDF.js Sandboxing (`js/pdf-engine.js`):** Explicitly disabled embedded PDF JavaScript and eval (`enableScripting: false`, `isEvalSupported: false`) on all `getDocument()` calls.
- **EOL Supply-Chain Upgrade (`scripts/fetch-vendors.mjs`, `js/vendor-loader.js`):** Replaced unmaintained `pdf-lib@1.17.1` with actively maintained `@cantoo/pdf-lib@2.5.0`, unlocking native AES-256 PDF encryption.
- **Zero-Trust Local Cryptographic Vault (`js/vault-engine.js`, `js/db.js` v4):** Added additive IndexedDB `v4` stores (`vaultMeta`, `vaultItems`, `auditLog`), PBKDF2-HMAC-SHA256 (`600,000` iterations) + AES-256-GCM document vault with unique 96-bit IVs, AAD binding, exponential brute-force lockout, 10-minute auto-lock, and redacted security audit log.
- **New Pro PDF Studio Suite (`js/pro-v4-suite.js`, `js/pdf-studio-tools.js` — zero `innerHTML`):** Added AES-256 Password-Protected PDF Export (with permission flags), Watermark / Header / Footer / Bates Numbering, Flexible Split PDF (ranges & chunks) + Permanent Margin Crop, Metadata Inspector & 1-Click Privacy Scrubber, Split-View Side-by-Side PDF Compare with Calibrated Measurement Ruler (`mm`/`cm`/`in`/`pt`), and AES-256-GCM Encrypted `.porashona.enc` ZIP Backup/Restore.
- **Safe Service Worker Update Gate (`sw.js`, `js/app.js`):** Removed unconditional `skipWaiting()` on install; prompts user via `#swUpdateBanner` and blocks reload during active saves/exports. Synced Android `share_target` cache namespace to `porashona-shared-v4.0.0`.
- **Automated Security & Crypto Tests (`tests/v4-security.test.mjs`):** Added zero-dependency Node `node:test` test suite (`npm test`).


## 3.2.1 — Follow-up Security Review & Bounded Backup Restore
- Closed remaining stored-XSS paths in imported AI chat roles, annotation types, bookmark page attributes, vocabulary review boxes, and reading statistics by validating imported schemas and rendering AI roles from a strict allowlist.
- Validated imported PDF edit page numbers, normalized geometry, text lengths, image/audio payloads, and ink point coordinates before database writes.
- Changed backup ZIP restore to use bounded streaming DEFLATE with an aggregate expansion budget, local/central header consistency checks, encryption rejection, CRC-32 verification, and ZIP64 rejection rather than eagerly expanding through JSZip.
- Bumped application/service-worker cache namespace to v3.2.1 to prevent stale v3.2.0 shell and share-target cache reuse.
- Deployment gate remains: vendor binaries must be fetched and verified successfully by `npm run build` on the deployment builder; real-device acceptance tests are still required.


## 3.2.0 — Security, Data-Integrity Audit Hardening & Android Share Target

### Android File Integration
- Added **Web Share Target API (`share_target`)** to `manifest.webmanifest`, `POST /share-target` handling in `sw.js`, and automatic shared-file ingestion in `js/app.js` so installed Android Chrome PWAs appear in Android's **Share → পড়াশোনা** menu for `.pdf`, `.md`, and `.txt` files.

### All 22 V3.1.0 Audit Findings Resolved
- **P1 #1 (Honest Visual Cover):** Renamed the black overlay tool from Redact to **Cover** with explicit warnings that it is a visual overlay only and not secure redaction for confidential data.
- **P1 #2 (Stored XSS Hardening):** Added strict ID (`isSafeId`), image/audio data-URL (`isSafeImageDataUrl`, `isSafeAudioDataUrl`), and color validators in `js/db.js` and `js/backup-engine.js`, replaced raw `innerHTML` image interpolation in `js/pdf-editor.js` with DOM APIs, and escaped all rendered attribute IDs.
- **P1 #3 & P3 #20 (Gemini Model + Header Auth):** Migrated from retired `gemini-2.0-flash` to `gemini-3.5-flash-lite` (with optional `gemini-3.8-flash` selector), moved API key from URL query param to `x-goog-api-key` header, added an explicit online privacy consent notice, and surfaced non-2xx API errors clearly.
- **P1 #4 (OCR Race Fix):** Captured `{bookId, pageNum, openRequestToken}` and snapshotted canvas before OCR so page/book switches never write OCR text to the wrong document.
- **P1 #5 (Relink SHA-1 Verification):** Recomputes SHA-1 before relinking an offloaded book and warns on mismatch with explicit Cancel / Keep Notes / Clear Misaligned Highlights options.
- **P1 #6 & P2 #13 (Mic & Camera Lifecycle):** Tracks active voice recorder/stream and camera permission sessions via `modalSessionId`, stopping tracks on every close/cancel/error/late-resolve path.
- **P2 #7 (Cascade Delete):** Added atomic multi-store `db.deleteBookCascade()` cleaning `books`, `files`, `searchIndex`, `annotations`, `edits`, `bookmarks`, and `aiChats`.
- **P2 #8 (Stale `activeBook` Sync):** Syncs `state.activeBook` on all About metadata mutations and re-fetches latest IndexedDB record before persisting page/zoom/rotation.
- **P2 #9 (Intrinsic PDF `/Rotate` Export):** Transforms canonical upright annotations and edits through `unrotateRect(..., intrinsicRot)` when exporting via `pdf-lib` or extracting pages.
- **P2 #10 (Per-Occurrence Search Highlights):** Uses joined `.text-layer` DOM `Range` geometry rendered on `.search-svg-layer` so multi-match spans and cross-span phrases align 1:1 with match counts.
- **P2 #11 & P3 #22 (Image Normalization & Mobile RAM):** Normalizes WebP/GIF/AVIF/BMP/PNG/JPEG via canvas downscaled to <=1800px, surfaces embedding errors, and warns before >100 MB ZIP exports.
- **P2 #12 (Long-Paragraph Pagination):** Splits oversized single-paragraph TXT/MD text cleanly at sentence/word boundaries.
- **P2 #14 (Controller Load Token):** Added generation token and active `loadingTask.destroy()` inside `PdfDocumentController.openPdf()`.
- **P2 #15 (Hardened ZIP Validation):** Added archive/expanded size caps, max entry cap, central/local header bounds checks, CRC-32 + uncompressed length checks, duplicate/traversal rejection, and `doc.path` ↔ `doc.id` enforcement.
- **P2 #16 (Vendor Build Verification):** `scripts/fetch-vendors.mjs` enforces minimum bundle sizes, required engine symbol signatures, SHA-256 recording, and `--verify-only` mode.
- **P3 #17, #18, #19, #21:** Emits final TTS state on last page, tracks vertical-scroll page analytics without double-counting, frees Quick Open ephemeral RAM on close, and executes Merge restore in one atomic multi-store IndexedDB transaction (`db.mergeAllData`).

## 3.1.0 — Instant 60fps Zoom, Landscape Tap Zones, Rotation-Locked Highlights & Focus Suite

- **Fixed False Yellow Marks:** Converted annotation storage to canonical 0° page coordinates (`unrotateRect`/`rotateRect`), fixed PDF `.text-layer` baseline positioning at 90°/180°/270°, and rejected degenerate full-page selection rects.
- **Fixed Landscape & Zoomed Tap-to-Turn:** Always requests fullscreen before OS `screen.orientation.lock()`, automatically rotates Prev/Next tap zones & swipe directions at 90°/180°/270° (Top = Prev, Bottom = Next at 90°), and evaluates taps against viewport coordinates so both Prev and Next work reliably at every zoom level.
- **Per-PDF Persistent Zoom:** Zoom level and rotation are saved per PDF document (`book.zoom`, `book.rotation`) so zooming one page applies across all pages of that PDF and persists when reopened.
- **Instant 60fps GPU Zoom + Zero-Flicker Hi-DPI Render:** Added 0ms CSS `transform: scale()` preview on `+`/`-`/double-tap/live pinch-to-zoom, 220ms debounced offscreen double-buffered swap, cached `page.getTextContent()`, smart mobile DPR capping, and adjacent Next/Prev page pre-warming.
- **Non-Overlapping Reader Layout:** Floating lock buttons and custom toolbar strip now position cleanly above/below reader chrome without covering the page scrubber or header.
- **Unique Pro Features:** Added Focus Reading Ruler, Blue-Light Warm Amber Eye-Care filter, Hands-Free Auto-Scroll Teleprompter, Page Jump-Back History (`↩ Return to p.X`), One-Tap Page Snapshot PNG Share, and Tap-Zone Visual Preview.

## 3.0.2 — Quote deselect, PDF highlight tap & quote share fix

- Added one-tap **✕ Deselect** button on the selection popover, tap-outside-to-deselect behavior (without accidental page flips), and debounced `selectionchange` tracking for Android Chrome selection handles.
- Fixed tapping saved PDF highlights through `.text-layer` (`z-index: 5`) using normalized geometric coordinate hit-testing (`findAnnotationAtPoint`), allowing single-tap **Unhighlight / Delete**, **Share**, **Copy**, and editing directly on any PDF highlight.
- Fixed Quote Share: prevented `pointerdown` from collapsing selection before button clicks, preserved user activation for native `navigator.share`, ignored user-cancelled `AbortError` cleanly, added a reliable fallback Share Quote modal (WhatsApp, Email, guaranteed clipboard copy, PNG Quote Card), added **Share** & **Copy** directly inside the Quote Detail modal and Reader Studio Quotes drawer, and added **Share Image** inside the Quote Card Studio.

## 3.0.1 — Mobile footer fix, centered page viewport & full 6-tab bar

- Fixed mobile bottom navigation clipping on Android Chrome by switching `.mobile-nav` from `position: fixed; bottom: 0` to an in-flow `flex-shrink: 0` footer inside the `100dvh` flex column shell.
- Restored the **অগ্রগতি (Reading Analytics / Goals)** tab alongside **স্টুডিও (PDF Tools)** on the mobile bottom bar so all 6 views are directly accessible on phones.
- Centered book pages both vertically and horizontally in the exact middle of the screen (`margin: auto` + fit-to-width-and-height scaling in Horizontal & 2-Page Spread modes) while preserving smooth unclipped scrolling when zoomed in.

## 3.0.0 — Full PDF Studio, Rotation Engine, Exact Filename & Low-Storage Upgrade

### Core Fixes
- **Exact Book Name Preserved:** Always uses the actual imported filename as the primary book title instead of letting unrelated embedded PDF `Info.Title` metadata overwrite it. Embedded PDF metadata is displayed separately in the new **About Document** sheet. Added a monotonic `openRequestToken` so rapid taps never mix up documents.
- **Screen Rotation & Orientation Bar:** Added an in-reader **Orientation Bar** (Portrait Lock, Landscape Lock, Auto-Rotate, Reverse Landscape, and native PDF.js **Page Rotate 0°/90°/180°/270°**) plus automatic debounced re-rendering on `window.resize` and `screen.orientation.change`.
- **Minimal Local Storage Usage:** Added **Quick Open (0 Storage / RAM-Only)** mode, **Per-Book Binary Offload** (frees MBs while keeping cover, reading progress, bookmarks, tags, and quotes), smaller JPEG cover compression (~6–10 KB), RAM-first search indexing (opt-in disk cache), and a live **Storage Cleanup Manager**.

### New Studio Features
- **About Document Sheet:** Cover preview, READ & TTS buttons, Favorite / To Read / Have Read / Tags / Collections / Duplicate / Share / Offload / Delete actions, progress % & last read timestamp, file size, and **SHA-1 file identifier**.
- **Distraction-Free Progress Bar:** Minimal thin reading progress bar with bookmark and quote marker dots when reader chrome is hidden.
- **HD Document Scanner:** Rear camera & multi-photo scanner with HD B&W / Crisp Color / Original filters compiled directly into multi-page PDFs.
- **Complete PDF Editor Overlay:** Add Text (English & Bengali), Insert Image, Handwritten `eSign` Signature Pad (with saved reusable signatures), Freehand Ink, Stamps, visual Cover boxes (not secure redaction), Voice Note pins, Undo/Redo, and flattened `pdf-lib` export.
- **Non-Blocking Floating Sticky Notes:** Create, edit, and add threaded replies to sticky notes while keeping PDF content visible.
- **Customizable Quick Toolbar:** Pin or remove favorite reader tools via the **Create Custom Toolbar** dialog.
- **Go to Page Modal & Multi-Document Tabs:** Tap the page counter pill for numeric jump; switch cleanly between multiple open books.
- **PDF Reflow Mode, Creator, Merger, Page Organizer & Forms:** Toggle PDF Reflow for resizable phone typography, create blank/lined/grid notebooks, convert Text/Markdown/HTML/Images to PDF, merge PDFs, reorganize/delete/rotate/extract pages (with Flatten Annotations & Auto-Open), fill AcroForm fields, and export PDFs to `.txt` or `.html`.
- **AI Reading Assistant:** Summarize, Translate, Key Terms, Grammar, Smart Audio Podcast Overview, and persistent AI Chat History (100% offline extractive fallback + optional BYOK Gemini API key).

## 2.1.2 — Module path, offline HEAD & mobile UI patch
- Fixed `/vendor/pdf.min.mjs` dynamic import path, offline HEAD checks, and mobile search bar layout.
