# Porashona PWA v4.0.3 — Senior Engineering Review & Release Gate

**Review date:** 21 December 2026  
**Base artifact:** `porashona-v4.0.2-unified-pwa.zip`  
**Release artifact:** `porashona-v4.0.3-ai-document-summary-source-candidate.zip`  
**Status:** SOURCE RELEASE CANDIDATE — NOT PRODUCTION CERTIFIED

## Executive verdict

The v4.0.2 source was reviewed and extended with a whole-document AI study summary feature. The feature is available from **Reader Studio → AI → Summarize Entire Selected File**. It extracts readable text across all pages of the currently open/selected document, processes it in bounded sections, and synthesizes a structured study summary. Bengali, English, and mixed-language source text are supported.

The code-level checks listed below passed. A complete vendor build and real-device acceptance test could not be completed in this environment. Therefore this release must not be described as production-certified.

## New feature: AI summary of selected file

- Adds a clearly labeled selected-document summary card in the AI drawer.
- Extracts text page-by-page from the active PDF or paginated Markdown/TXT document.
- Captures the active document ID and open-request token; aborts if the user switches documents during extraction or generation so a summary is never attached to another document.
- Uses bounded hierarchical summarization: source text is split into sections, each section is summarized, and section summaries are synthesized into a whole-document study guide.
- Output asks for an overview, section/chapter key points where identifiable, concepts/definitions, key facts/formulas, takeaways, and revision questions.
- Keeps source language, including Bengali and mixed Bengali/English.
- Shows extraction and summarization progress.
- If Gemini is configured and online, displays a separate privacy confirmation before sending the full extracted document text to Google Gemini using the existing API-key header flow.
- If no key is configured or the device is offline, creates a local extractive summary. If online generation fails, falls back to the local extractive summary and explains the failure.
- Enforces an 800,000-character cap and 60-section cap to bound mobile memory and API usage.
- Scanned PDFs need OCR first; pages with no extracted/OCR text cannot be semantically summarized.
- Summary is saved to that document's AI chat history.

## Validation performed

| Check | Result |
|---|---|
| ZIP archive integrity | Passed on source archive |
| JavaScript syntax (`js/*.js`, scripts, tests) | Passed |
| Automated tests | 7/7 passed |
| HTML IDs | 167 checked; no duplicates |
| Service-worker shell paths | 29 checked; all present |
| Relative JS imports | All resolved |
| PWA manifest JSON | Valid |
| Whole-document chunking regression test | Passed (Bengali + English, bounded chunk sizes, page labels) |

## Deployment blockers / limitations

### P1 — Vendor build not completed in this environment

`npm run build` was executed. The three required vendor files could not be fetched from either jsDelivr or unpkg because outbound network access failed:

- `pdf.min.mjs` (PDF.js)
- `pdf.worker.min.mjs` (PDF.js worker)
- `pdf-lib.min.js` (@cantoo/pdf-lib)

The build script correctly failed closed. `vendor/jszip.min.js` was present and matched its pinned SHA-256. The ZIP is therefore a source release candidate, not a fully bundled offline deployment artifact. Run `npm run build` in an internet-enabled Vercel/Netlify build environment and verify all assets are present before deploying.

### P1 — Real-device acceptance not performed

No live Android Chrome / iOS Safari acceptance run was possible here. Test PDF extraction, OCR, Gemini confirmation, long-document progress, document switching mid-summary, vault-opened PDFs, offline fallback, and AI history persistence on a real device.

### Product limitations

- Offline mode is extractive, not generative; it selects representative source sentences and cannot infer relationships like Gemini.
- Image-only/scanned pages require OCR before they contribute to the summary.
- Whole-document online summary sends the document's extracted text to Google Gemini only after the explicit confirmation step. Users should not send confidential material unless they accept that disclosure.
- Current summary scope is the document currently open in the reader, not an arbitrary multi-select batch from the library.

## Release decision

**Conditional source approval only.** The new AI feature is implemented and the available static/unit checks pass. Do not issue a production deployment certificate until the vendor build succeeds with all pinned/verified vendor assets and the real-device acceptance checklist is completed.
