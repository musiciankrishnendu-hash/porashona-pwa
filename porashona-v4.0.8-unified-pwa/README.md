# পড়াশোনা (Porashona) PWA v4.0.8

Bilingual offline-first study reader with PDF Studio, local encrypted Vault, backups, and AI assistance.

## New in v4.0.8
- **AI Summary of Selected File:** From Reader Studio → AI, choose **Summarize Entire Selected File** to extract text across all readable pages and generate a structured study summary with overview, section points, key concepts, facts/formulas, takeaways, and revision questions.
- **Hierarchical summarization:** Long files are processed in bounded sections and then synthesized, with visible progress.
- **Bengali + English support:** The summary prompt preserves the source language and supports mixed-language explanations.
- **Privacy confirmation:** If an online Gemini key is configured, the app asks before transmitting the selected document's extracted text to Google. Without a key/offline, a local extractive summary is used.
- **Safety limits:** Whole-document summarization is capped at 800,000 characters and 60 sections; scanned PDFs require OCR before summarization.

## Build & test
- Node.js 18+
- `npm test`
- `npm run build` (fetches and verifies the PDF.js, PDF worker, pdf-lib and JSZip vendor bundles; requires internet access unless all vendor files are already present and valid).

Deploy the complete project folder to Vercel or Netlify only after `npm run build` and `npm test` both pass.
