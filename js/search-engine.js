/**
 * Indexed Full-Text Search Engine & Optional OCR (English + Bengali) for পড়াশোনা
 * Builds and persists a reusable per-document page text index in IndexedDB,
 * cancels obsolete searches via monotonic tokens, supports Case-Sensitive & Whole-Word,
 * returns exact occurrence counts, sentence snippets, and highlights on-page spans.
 */
import { db } from './db.js';
import { loadTesseract } from './vendor-loader.js';

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class DocumentSearchEngine {
  constructor() {
    this.activeToken = 0;
    this.indexCache = new Map(); // docId -> [{ page, text }]
    this.lastResults = [];
    this.activeMatchIndex = -1;
  }

  async ensureIndex(book, getPageTextFn, onProgress, isCancelled = () => false) {
    if (this.indexCache.has(book.id)) {
      return this.indexCache.get(book.id);
    }

    const stored = await db.get('searchIndex', book.id);
    if (stored && Array.isArray(stored.pages) && stored.pages.length === book.totalPages) {
      this.indexCache.set(book.id, stored.pages);
      return stored.pages;
    }

    const pages = [];
    for (let p = 1; p <= book.totalPages; p++) {
      if (isCancelled()) return null;
      const text = await getPageTextFn(p);
      if (isCancelled()) return null;
      pages.push({ page: p, text: text || '' });
      if (typeof onProgress === 'function' && (p % 5 === 0 || p === book.totalPages)) {
        onProgress(p, book.totalPages);
      }
    }

    this.indexCache.set(book.id, pages);
    await db.put('searchIndex', { id: book.id, pages, updatedAt: Date.now() });
    return pages;
  }

  async updatePageInIndex(docId, pageNum, text) {
    const cached = this.indexCache.get(docId);
    if (cached) {
      const entry = cached.find((x) => x.page === pageNum);
      if (entry) entry.text = text;
      else cached.push({ page: pageNum, text });
      await db.put('searchIndex', { id: docId, pages: cached, updatedAt: Date.now() });
    }
  }

  invalidate(docId) {
    this.indexCache.delete(docId);
    this.lastResults = [];
    this.activeMatchIndex = -1;
  }

  buildRegex(query, { caseSensitive = false, wholeWord = false } = {}) {
    const escaped = escapeRegex(query.trim());
    if (!escaped) return null;
    // Unicode-friendly word boundaries (works better for Bengali + English than ASCII \b alone)
    const pattern = wholeWord
      ? `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`
      : escaped;
    return new RegExp(pattern, caseSensitive ? 'gu' : 'giu');
  }

  async search(book, query, options, getPageTextFn, onProgress) {
    const token = ++this.activeToken;
    const trimmed = String(query || '').trim();
    if (!trimmed) {
      this.lastResults = [];
      this.activeMatchIndex = -1;
      return { cancelled: false, matches: [], totalOccurrences: 0, pageCount: 0, regex: null };
    }

    const pages = await this.ensureIndex(book, getPageTextFn, onProgress, () => token !== this.activeToken);
    if (!pages || token !== this.activeToken) {
      return { cancelled: true, matches: [], totalOccurrences: 0, pageCount: 0, regex: null };
    }

    const regex = this.buildRegex(trimmed, options);
    const matches = [];
    const matchedPages = new Set();

    for (const p of pages) {
      if (token !== this.activeToken) {
        return { cancelled: true, matches: [], totalOccurrences: 0, pageCount: 0, regex: null };
      }
      if (!p.text) continue;
      regex.lastIndex = 0;
      let m;
      let pageOcc = 0;
      while ((m = regex.exec(p.text)) !== null) {
        if (m[0].length === 0) { regex.lastIndex++; continue; }
        matchedPages.add(p.page);
        const start = Math.max(0, m.index - 55);
        const end = Math.min(p.text.length, m.index + m[0].length + 75);
        const snippet = (start > 0 ? '…' : '') + p.text.slice(start, end).replace(/\s+/g, ' ') + (end < p.text.length ? '…' : '');
        matches.push({
          globalIndex: matches.length,
          page: p.page,
          pageOccurrence: pageOcc++,
          matchText: m[0],
          snippet
        });
      }
    }

    this.lastResults = matches;
    this.activeMatchIndex = matches.length ? 0 : -1;
    return {
      cancelled: false,
      matches,
      totalOccurrences: matches.length,
      pageCount: matchedPages.size,
      regex
    };
  }

  highlightMatchesOnPdfPage(pageEl, query, options, activePageOccurrence = -1) {
    const textLayer = pageEl?.querySelector('.text-layer');
    if (!textLayer) return;
    const spans = textLayer.querySelectorAll('span');
    spans.forEach((s) => s.classList.remove('search-match-span', 'search-match-active'));

    const regex = this.buildRegex(query, options);
    if (!regex) return;

    let hitCount = 0;
    spans.forEach((span) => {
      regex.lastIndex = 0;
      if (regex.test(span.textContent || '')) {
        span.classList.add('search-match-span');
        if (hitCount === activePageOccurrence) {
          span.classList.add('search-match-active');
          span.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
        hitCount++;
      }
    });
  }

  /**
   * Optional OCR for scanned image-only PDF pages using Tesseract.js (English + Bengali).
   */
  async runOcrOnCanvas(canvas, onStatus) {
    if (typeof onStatus === 'function') onStatus('Loading OCR engine…');
    const Tesseract = await loadTesseract();
    if (typeof onStatus === 'function') onStatus('Recognizing English + Bengali text…');
    const result = await Tesseract.recognize(canvas, 'eng+ben', {
      logger: (m) => {
        if (m.status === 'recognizing text' && typeof onStatus === 'function') {
          onStatus(`OCR ${Math.round((m.progress || 0) * 100)}%…`);
        }
      }
    });
    return (result?.data?.text || '').trim();
  }
}
