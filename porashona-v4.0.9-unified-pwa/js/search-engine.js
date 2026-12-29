/**
 * Indexed Full-Text Search Engine & Optional OCR (English + Bengali) v3.2.1
 * - Per-occurrence DOM Range + SVG highlight overlay so multiple matches in one span
 *   AND multi-span phrases highlight accurately 1:1 with the reported occurrence count (Finding #10).
 * - Keeps indexes in RAM by default to minimize local storage.
 */
import { db } from './db.js';
import { loadTesseract } from './vendor-loader.js';

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class DocumentSearchEngine {
  constructor() {
    this.activeToken = 0;
    this.indexCache = new Map();
    this.persistToDisk = false;
    this.lastResults = [];
    this.activeMatchIndex = -1;
  }

  async ensureIndex(book, getPageTextFn, onProgress, isCancelled = () => false) {
    if (this.indexCache.has(book.id)) return this.indexCache.get(book.id);

    if (this.persistToDisk) {
      const stored = await db.get('searchIndex', book.id);
      if (stored && Array.isArray(stored.pages) && stored.pages.length === book.totalPages) {
        this.indexCache.set(book.id, stored.pages);
        return stored.pages;
      }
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
    if (this.persistToDisk) {
      await db.put('searchIndex', { id: book.id, pages, updatedAt: Date.now() });
    }
    return pages;
  }

  async updatePageInIndex(docId, pageNum, text) {
    const cached = this.indexCache.get(docId);
    if (cached) {
      const entry = cached.find((x) => x.page === pageNum);
      if (entry) entry.text = text;
      else cached.push({ page: pageNum, text });
      if (this.persistToDisk) {
        await db.put('searchIndex', { id: docId, pages: cached, updatedAt: Date.now() });
      }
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

  /**
   * Accurate per-occurrence Range highlighting rendered onto `.search-svg-layer`.
   * Handles multiple matches within one span AND phrases crossing multiple spans!
   */
  highlightMatchesOnPdfPage(pageEl, query, options, activePageOccurrence = -1) {
    const textLayer = pageEl?.querySelector('.text-layer');
    const searchSvg = pageEl?.querySelector('.search-svg-layer');
    if (!textLayer || !searchSvg) return;

    searchSvg.innerHTML = '';
    textLayer.querySelectorAll('span').forEach((s) => s.classList.remove('search-match-span', 'search-match-active'));

    const regex = this.buildRegex(query, options);
    if (!regex) return;

    const pageRect = pageEl.getBoundingClientRect();
    if (pageRect.width < 10 || pageRect.height < 10) return;

    // Build flat text buffer + offset map across all text nodes in .text-layer
    const nodes = [];
    let fullText = '';
    const spans = Array.from(textLayer.querySelectorAll('span'));
    for (const span of spans) {
      const tn = span.firstChild;
      if (!tn || tn.nodeType !== Node.TEXT_NODE) continue;
      const val = tn.nodeValue || '';
      if (!val) continue;
      if (fullText && !fullText.endsWith(' ') && !val.startsWith(' ')) {
        fullText += ' ';
      }
      const start = fullText.length;
      fullText += val;
      nodes.push({ node: tn, span, start, end: fullText.length });
    }

    if (!fullText) return;

    const findPos = (offset, preferEnd = false) => {
      for (const n of nodes) {
        if (preferEnd ? (offset > n.start && offset <= n.end) : (offset >= n.start && offset < n.end)) {
          return { node: n.node, span: n.span, offset: Math.max(0, Math.min(n.node.nodeValue.length, offset - n.start)) };
        }
      }
      // If offset fell on synthetic space separator, snap to nearest neighbor node
      for (const n of nodes) {
        if (offset <= n.start) return { node: n.node, span: n.span, offset: 0 };
      }
      const last = nodes[nodes.length - 1];
      return { node: last.node, span: last.span, offset: last.node.nodeValue.length };
    };

    const ns = 'http://www.w3.org/2000/svg';
    regex.lastIndex = 0;
    let m;
    let occIdx = 0;
    let activeSpanToScroll = null;

    while ((m = regex.exec(fullText)) !== null) {
      if (m[0].length === 0) { regex.lastIndex++; continue; }
      const pStart = findPos(m.index, false);
      const pEnd = findPos(m.index + m[0].length, true);
      const isActive = occIdx === activePageOccurrence;

      try {
        const range = document.createRange();
        range.setStart(pStart.node, pStart.offset);
        range.setEnd(pEnd.node, pEnd.offset);
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
        for (const r of rects) {
          const x = Math.max(0, Math.min(1, (r.left - pageRect.left) / pageRect.width)) * 1000;
          const y = Math.max(0, Math.min(1, (r.top - pageRect.top) / pageRect.height)) * 1000;
          const w = Math.max(0, Math.min(1, r.width / pageRect.width)) * 1000;
          const h = Math.max(0, Math.min(1, r.height / pageRect.height)) * 1000;
          const el = document.createElementNS(ns, 'rect');
          el.setAttribute('x', x.toFixed(2));
          el.setAttribute('y', y.toFixed(2));
          el.setAttribute('width', w.toFixed(2));
          el.setAttribute('height', h.toFixed(2));
          el.setAttribute('rx', '2');
          el.setAttribute('fill', isActive ? 'rgba(200, 93, 66, 0.56)' : 'rgba(217, 155, 38, 0.44)');
          if (isActive) {
            el.setAttribute('stroke', '#c85d42');
            el.setAttribute('stroke-width', '2.5');
          }
          searchSvg.appendChild(el);
        }
        if (isActive && !activeSpanToScroll) activeSpanToScroll = pStart.span;
      } catch {}
      occIdx++;
    }

    if (activeSpanToScroll) {
      activeSpanToScroll.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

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

  async runOcrOnWordCanvas(canvas, onStatus) {
    if (typeof onStatus === 'function') onStatus('Loading Bengali/English OCR…');
    const Tesseract = await loadTesseract();
    if (typeof onStatus === 'function') onStatus('Reading exact word from PDF image…');
    const result = await Tesseract.recognize(canvas, 'ben+eng', {
      logger: (m) => {
        if (m.status === 'recognizing text' && typeof onStatus === 'function') {
          onStatus(`Reading word ${Math.round((m.progress || 0) * 100)}%…`);
        }
      }
    });
    return (result?.data?.text || '').replace(/\s+/g, ' ').trim();
  }
}
