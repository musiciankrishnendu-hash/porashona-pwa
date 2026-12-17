# পড়াশোনা (Porashona) — Literary PDF & Bilingual Book Studio PWA

An offline-first, production-ready Progressive Web App built for distraction-free reading in **Bengali & English**, with zero CSS/Icon/Font CDN dependencies.

## Key Features
- **True Offline PWA:** Dedicated `manifest.webmanifest`, `sw.js` service worker, File Handling API (`.pdf`, `.md`, `.txt`), auto-bundled `/vendor/` engines on Vercel/Netlify deploy, and live offline cache verification.
- **Advanced PDF Engine:** Horizontal tap-zone reading, Two-page landscape spread, Virtualized continuous vertical scroll, pinch-to-zoom & double-tap zoom, margin crop, thumbnails grid, PDF outline (TOC), and password-protected PDF support.
- **Geometric Annotation Engine:** Normalized `(0..1)` multi-line rectangle geometry rendered on an independent SVG overlay that survives zooming, rotation, and reopening. Includes 5 colors, highlight/underline/strikethrough, sticky notes, **Annotated PDF export** (`pdf-lib`), and **PNG Quote Cards**.
- **Indexed Full-Text Search + OCR:** Reusable cached text index, case-sensitive & whole-word toggles, abortable searches, match counts, sentence previews, occurrence navigation, and optional **Tesseract.js OCR (English + Bengali)** for scanned image-only PDFs.
- **Multilingual English/Bengali TTS:** Automatic Bengali (`\u0980-\u09FF`) vs English sentence detection, dual voice selectors, live active-sentence highlight, speed control (`0.5x–2.5x`), resume from last sentence, and sleep timer.
- **Vocabulary & Flashcards:** Google Meaning & Google Translate quick actions, live English dictionary + built-in offline Eng↔Ben literary glossary, personal word bank, and spaced-repetition flashcard review.
- **Complete ZIP Library Backup:** Versioned `.zip` archive containing actual PDF/MD/TXT files, geometric annotations, bookmarks, vocabulary, collections, reading stats, and settings — with restore preview & Merge/Replace modes.
- **Reading Comfort & Locks:** Day (Parchment), Sepia, Twilight, and Night themes, Smart Image Invert, software screen dimmer, Floating Horizontal Pan Lock (`|<->| Lock`), Hold-to-Unlock Full Touch Shield, and Screen Wake Lock.

## One-Click Deployment

### Vercel (Recommended)
1. Extract this ZIP and push the folder to a GitHub repository.
2. Import the repository in **Vercel** (`vercel.com/new`).
3. Vercel automatically reads `vercel.json`, runs `node scripts/fetch-vendors.mjs` to bundle `pdf.min.mjs`, `pdf.worker.min.mjs`, `pdf-lib.min.js`, and `jszip.min.js` directly into `/vendor/`, and deploys over HTTPS.

### Netlify
1. Push to GitHub and connect to **Netlify** (or drag-and-drop after running `npm run build` locally).
2. `netlify.toml` automatically bundles `/vendor/` and configures Service Worker headers.

### Local Testing
```bash
npm run build
npx serve .
```
Open `http://localhost:3000` in Chrome/Edge/Android Chrome and click **Install App**.


## V2.1.1 safety and offline-readiness notes

- Offline-ready status is shown only when the app shell and both PDF.js + worker assets are present locally or verified in the service-worker cache.
- The service worker deletes only older caches whose names begin with `porashona-`; unrelated caches on the same origin are preserved.
- The vendor build is fail-closed: missing or obviously invalid required bundles fail the build instead of silently producing a deploy that cannot read PDFs offline. Run `npm run build` with network access before deployment.
- OCR still requires online-loaded Tesseract assets; offline OCR is not claimed.
- Backup restore validates the archive and all referenced document payloads before writes. Replace mode uses one IndexedDB transaction so a failed write rolls back rather than leaving a cleared/partial library.
- Search indexing can stop when a newer query supersedes it, and occurrence totals are no longer silently capped at 600.
- Browser/device validation is still required for installability, PDF rendering, TTS voice availability, and offline behavior.


## Deployment gate

This source ZIP does not contain the proprietary third-party engine binaries. Before deployment, run `npm run build` on a Node.js 18+ machine with internet access. The build downloads and validates PDF.js, its worker, pdf-lib, and JSZip into `vendor/`; it now exits non-zero if any required file is unavailable. Deploy the resulting build directory only after that command succeeds. If you deploy the source ZIP without running the build, the app shell can be cached but offline PDF reading is not guaranteed.
