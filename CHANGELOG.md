# Changelog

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
- **Complete PDF Editor Overlay:** Add Text (English & Bengali), Insert Image, Handwritten `eSign` Signature Pad (with saved reusable signatures), Freehand Ink, Stamps, Permanent Redaction boxes, Voice Note pins, Undo/Redo, and flattened `pdf-lib` export.
- **Non-Blocking Floating Sticky Notes:** Create, edit, and add threaded replies to sticky notes while keeping PDF content visible.
- **Customizable Quick Toolbar:** Pin or remove favorite reader tools via the **Create Custom Toolbar** dialog.
- **Go to Page Modal & Multi-Document Tabs:** Tap the page counter pill for numeric jump; switch cleanly between multiple open books.
- **PDF Reflow Mode, Creator, Merger, Page Organizer & Forms:** Toggle PDF Reflow for resizable phone typography, create blank/lined/grid notebooks, convert Text/Markdown/HTML/Images to PDF, merge PDFs, reorganize/delete/rotate/extract pages (with Flatten Annotations & Auto-Open), fill AcroForm fields, and export PDFs to `.txt` or `.html`.
- **AI Reading Assistant:** Summarize, Translate, Key Terms, Grammar, Smart Audio Podcast Overview, and persistent AI Chat History (100% offline extractive fallback + optional BYOK Gemini API key).

## 2.1.2 — Module path, offline HEAD & mobile UI patch
- Fixed `/vendor/pdf.min.mjs` dynamic import path, offline HEAD checks, and mobile search bar layout.
