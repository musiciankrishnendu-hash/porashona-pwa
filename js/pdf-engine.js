/**
 * Advanced PDF & Reflowable Document Rendering Engine v3.0 for পড়াশোনা
 * - Supports 0°/90°/180°/270° native PDF.js page rotation & auto-resize
 * - Lightweight compressed covers (~6-10 KB) to minimize local storage
 * - SHA-1 document fingerprint via Web Crypto API
 * - Horizontal, Two-Page Spread, Virtualized Vertical Scroll & PDF Reflow extraction
 */
import { loadPdfJs } from './vendor-loader.js';

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function computeSha1Hex(arrayBufferOrString) {
  try {
    const bytes = typeof arrayBufferOrString === 'string'
      ? new TextEncoder().encode(arrayBufferOrString)
      : new Uint8Array(arrayBufferOrString);
    if (crypto?.subtle?.digest) {
      const digest = await crypto.subtle.digest('SHA-1', bytes);
      return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {}
  return '';
}

export function paginatePlainText(text, charsPerPage = 2400) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [''];
  const paras = normalized.split(/\n{2,}/);
  const pages = [];
  let buf = '';
  for (const p of paras) {
    if (buf && (buf.length + p.length + 2) > charsPerPage) {
      pages.push(buf.trim());
      buf = p;
    } else {
      buf = buf ? `${buf}\n\n${p}` : p;
    }
  }
  if (buf.trim()) pages.push(buf.trim());
  return pages.length ? pages : [''];
}

export function renderReflowHtml(rawText, highlightQuery = null) {
  const lines = String(rawText || '').split('\n');
  let html = '';
  let paraBuf = [];
  let inList = false;
  let sentenceCounter = 0;

  const wrapSentences = (text) => {
    const parts = text.match(/[^.!?।]+[.!?।]*\s*/g) || [text];
    return parts.map((seg) => {
      const idx = sentenceCounter++;
      let safe = escapeHtml(seg)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>')
        .replace(/`([^`]+)`/g, '<code>$1</code>');

      if (highlightQuery && highlightQuery.regex) {
        safe = safe.replace(highlightQuery.regex, (m) => `<mark class="search-hit">${m}</mark>`);
      }
      return `<span class="tts-sentence" data-sidx="${idx}">${safe}</span>`;
    }).join('');
  };

  const flushPara = () => {
    if (!paraBuf.length) return;
    html += `<p>${wrapSentences(paraBuf.join(' '))}</p>`;
    paraBuf = [];
  };

  const closeList = () => {
    if (inList) {
      html += '</ul>';
      inList = false;
    }
  };

  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      flushPara();
      closeList();
      continue;
    }
    if (t.startsWith('### ')) {
      flushPara(); closeList();
      html += `<h3>${wrapSentences(t.slice(4))}</h3>`;
    } else if (t.startsWith('## ')) {
      flushPara(); closeList();
      html += `<h2>${wrapSentences(t.slice(3))}</h2>`;
    } else if (t.startsWith('# ')) {
      flushPara(); closeList();
      html += `<h1>${wrapSentences(t.slice(2))}</h1>`;
    } else if (t.startsWith('> ')) {
      flushPara(); closeList();
      html += `<blockquote>${wrapSentences(t.slice(2))}</blockquote>`;
    } else if (t.startsWith('- ') || t.startsWith('* ')) {
      flushPara();
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${wrapSentences(t.slice(2))}</li>`;
    } else {
      closeList();
      paraBuf.push(t);
    }
  }
  flushPara();
  closeList();
  return html;
}

export class PdfDocumentController {
  constructor() {
    this.pdfDoc = null;
    this.pdfjs = null;
    this.observer = null;
    this.renderTasks = new Map();
    this.renderedPages = new Set();
    this.pageTextCache = new Map();
    this.ocrTextOverrides = new Map();
  }

  async destroy() {
    this.disconnectObserver();
    for (const task of this.renderTasks.values()) {
      try { task.cancel(); } catch {}
    }
    this.renderTasks.clear();
    this.renderedPages.clear();
    this.pageTextCache.clear();
    this.ocrTextOverrides.clear();
    if (this.pdfDoc) {
      try { await this.pdfDoc.destroy(); } catch {}
      this.pdfDoc = null;
    }
  }

  disconnectObserver() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
  }

  async openPdf(arrayBuffer, onPasswordPrompt) {
    await this.destroy();
    this.pdfjs = await loadPdfJs();
    const dataCopy = new Uint8Array(arrayBuffer).slice();
    const loadingTask = this.pdfjs.getDocument({ data: dataCopy });

    loadingTask.onPassword = async (updatePassword, reason) => {
      if (typeof onPasswordPrompt === 'function') {
        const pw = await onPasswordPrompt(reason === 2);
        if (pw !== null) {
          updatePassword(pw);
        } else {
          loadingTask.destroy();
        }
      } else {
        loadingTask.destroy();
      }
    };

    this.pdfDoc = await loadingTask.promise;
    return {
      numPages: this.pdfDoc.numPages,
      metadata: await this.safeGetMetadata()
    };
  }

  async safeGetMetadata() {
    try {
      const m = await this.pdfDoc.getMetadata();
      return {
        title: (m?.info?.Title || '').trim(),
        author: (m?.info?.Author || '').trim(),
        subject: (m?.info?.Subject || '').trim(),
        keywords: (m?.info?.Keywords || '').trim()
      };
    } catch {
      return { title: '', author: '', subject: '', keywords: '' };
    }
  }

  async getOutline() {
    if (!this.pdfDoc) return [];
    try {
      const outline = await this.pdfDoc.getOutline();
      if (!outline) return [];
      const resolveItems = async (items, depth = 0) => {
        const out = [];
        for (const item of items) {
          let pageNum = null;
          try {
            let dest = item.dest;
            if (typeof dest === 'string') dest = await this.pdfDoc.getDestination(dest);
            if (Array.isArray(dest) && dest[0]) {
              const idx = await this.pdfDoc.getPageIndex(dest[0]);
              pageNum = idx + 1;
            }
          } catch {}
          out.push({ title: item.title || 'Untitled', page: pageNum, depth });
          if (item.items && item.items.length) {
            out.push(...await resolveItems(item.items, depth + 1));
          }
        }
        return out;
      };
      return await resolveItems(outline);
    } catch {
      return [];
    }
  }

  async extractCoverDataUrl(arrayBuffer) {
    const pdfjs = await loadPdfJs();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(arrayBuffer).slice() }).promise;
    try {
      const page = await doc.getPage(1);
      // Lightweight cover (~6-10 KB) to minimize local storage usage
      const vp = page.getViewport({ scale: 0.28 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const meta = await doc.getMetadata().catch(() => ({}));
      const numPages = doc.numPages;
      const url = canvas.toDataURL('image/jpeg', 0.55);
      await doc.destroy();
      return {
        coverUrl: url,
        numPages,
        title: (meta?.info?.Title || '').trim(),
        author: (meta?.info?.Author || '').trim(),
        subject: (meta?.info?.Subject || '').trim()
      };
    } catch (err) {
      await doc.destroy().catch(() => {});
      throw err;
    }
  }

  async getPageText(pageNum) {
    if (this.ocrTextOverrides.has(pageNum)) {
      return this.ocrTextOverrides.get(pageNum);
    }
    if (this.pageTextCache.has(pageNum)) {
      return this.pageTextCache.get(pageNum);
    }
    if (!this.pdfDoc) return '';
    const page = await this.pdfDoc.getPage(pageNum);
    const tc = await page.getTextContent();
    let text = '';
    let lastY = null;
    for (const item of tc.items) {
      if (!('str' in item)) continue;
      const y = item.transform ? Math.round(item.transform[5]) : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 14) {
        text += '\n';
      } else if (text && !text.endsWith(' ') && !text.endsWith('\n')) {
        text += ' ';
      }
      text += item.str;
      if (item.hasEOL) text += '\n';
      lastY = y;
    }
    const cleaned = text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    this.pageTextCache.set(pageNum, cleaned);
    return cleaned;
  }

  setOcrPageText(pageNum, text) {
    this.ocrTextOverrides.set(pageNum, text);
    this.pageTextCache.set(pageNum, text);
  }

  async renderPageIntoFrame(frameEl, pageNum, opts = {}) {
    if (!this.pdfDoc) return { textLength: 0 };
    const {
      zoom = 1,
      rotation = 0,
      containerWidth = 760,
      containerHeight = 0,
      fitBothAxes = false,
      marginCrop = false,
      invertPdf = true,
      onRendered = null
    } = opts;

    if (this.renderTasks.has(pageNum)) {
      try { this.renderTasks.get(pageNum).cancel(); } catch {}
    }

    const page = await this.pdfDoc.getPage(pageNum);
    const totalRotation = ((page.rotate || 0) + (rotation || 0)) % 360;
    const baseVp = page.getViewport({ scale: 1, rotation: totalRotation });
    const cropFactor = marginCrop ? 1.12 : 1;
    const widthScale = (containerWidth - 16) / baseVp.width;
    const heightScale = (fitBothAxes && containerHeight > 120) ? ((containerHeight - 28) / baseVp.height) : widthScale;
    const fitScale = Math.max(0.35, Math.min(2.6, fitBothAxes ? Math.min(widthScale, heightScale) : widthScale));
    const scale = fitScale * zoom * cropFactor;
    const viewport = page.getViewport({ scale, rotation: totalRotation });
    const dpr = Math.min(window.devicePixelRatio || 1, 2.2);

    frameEl.dataset.page = String(pageNum);
    frameEl.style.width = `${Math.floor(viewport.width)}px`;
    frameEl.style.height = `${Math.floor(viewport.height)}px`;
    frameEl.classList.toggle('invert-pdf', Boolean(invertPdf));
    frameEl.innerHTML = '';

    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-canvas';
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;

    const annSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    annSvg.setAttribute('class', 'annotation-svg-layer');
    annSvg.setAttribute('viewBox', '0 0 1000 1000');
    annSvg.setAttribute('preserveAspectRatio', 'none');

    const searchSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    searchSvg.setAttribute('class', 'search-svg-layer');
    searchSvg.setAttribute('viewBox', '0 0 1000 1000');
    searchSvg.setAttribute('preserveAspectRatio', 'none');

    const textLayer = document.createElement('div');
    textLayer.className = 'text-layer';
    textLayer.style.width = `${Math.floor(viewport.width)}px`;
    textLayer.style.height = `${Math.floor(viewport.height)}px`;

    const editorLayer = document.createElement('div');
    editorLayer.className = 'editor-overlay-layer';
    editorLayer.dataset.page = String(pageNum);

    frameEl.append(canvas, annSvg, searchSvg, textLayer, editorLayer);

    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const task = page.render({ canvasContext: ctx, viewport });
    this.renderTasks.set(pageNum, task);
    try {
      await task.promise;
    } catch (err) {
      if (err?.name === 'RenderingCancelledException') return { cancelled: true };
      throw err;
    } finally {
      this.renderTasks.delete(pageNum);
    }

    const textContent = await page.getTextContent();
    let totalChars = 0;
    const frag = document.createDocumentFragment();

    for (const item of textContent.items) {
      if (!item.str) continue;
      totalChars += item.str.trim().length;
      const span = document.createElement('span');
      span.textContent = item.str;
      const tx = this.pdfjs.Util.transform(viewport.transform, item.transform);
      const fontHeight = Math.hypot(tx[2], tx[3]);
      const angle = Math.atan2(tx[1], tx[0]);
      span.style.left = `${tx[4]}px`;
      span.style.top = `${tx[5] - fontHeight}px`;
      span.style.fontSize = `${Math.max(6, fontHeight)}px`;
      if (item.width && item.str.length) {
        span.style.width = `${item.width * scale}px`;
        span.style.display = 'inline-block';
      }
      if (Math.abs(angle) > 0.01) {
        span.style.transform = `rotate(${angle}rad)`;
      }
      frag.appendChild(span);
    }
    textLayer.appendChild(frag);
    this.renderedPages.add(pageNum);

    if (typeof onRendered === 'function') {
      onRendered(frameEl, pageNum, totalChars);
    }

    return { textLength: totalChars, canvas };
  }

  async setupVirtualizedScroll(stageEl, viewportEl, opts = {}) {
    this.disconnectObserver();
    if (!this.pdfDoc) return;
    stageEl.classList.remove('spread-mode');
    stageEl.innerHTML = '';

    const firstPage = await this.pdfDoc.getPage(1);
    const totalRotation = ((firstPage.rotate || 0) + (opts.rotation || 0)) % 360;
    const vp1 = firstPage.getViewport({ scale: 1, rotation: totalRotation });
    const estWidth = Math.min(viewportEl.clientWidth - 28, 860) * (opts.zoom || 1);
    const estHeight = Math.floor(estWidth * (vp1.height / vp1.width));

    for (let p = 1; p <= this.pdfDoc.numPages; p++) {
      const frame = document.createElement('div');
      frame.className = 'page-frame';
      frame.dataset.page = String(p);
      frame.style.width = `${Math.floor(estWidth)}px`;
      frame.style.height = `${estHeight}px`;
      frame.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--reader-paper-muted);font-size:0.85rem;">Page ${p}</div>`;
      stageEl.appendChild(frame);
    }

    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const frame = entry.target;
        const p = Number(frame.dataset.page);
        if (entry.isIntersecting) {
          if (!frame.querySelector('canvas.pdf-canvas')) {
            this.renderPageIntoFrame(frame, p, opts).catch(() => {});
          }
          if (entry.intersectionRatio > 0.35 && typeof opts.onVisiblePageChange === 'function') {
            opts.onVisiblePageChange(p);
          }
        } else if (Math.abs(p - (opts.getCurrentPage ? opts.getCurrentPage() : p)) > 4) {
          if (frame.querySelector('canvas.pdf-canvas')) {
            frame.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--reader-paper-muted);font-size:0.85rem;">Page ${p}</div>`;
            this.renderedPages.delete(p);
          }
        }
      }
    }, {
      root: viewportEl,
      rootMargin: '420px 0px',
      threshold: [0.05, 0.4]
    });

    stageEl.querySelectorAll('.page-frame').forEach((el) => this.observer.observe(el));
  }

  async renderThumbnail(canvasEl, pageNum) {
    if (!this.pdfDoc) return;
    const page = await this.pdfDoc.getPage(pageNum);
    const vp = page.getViewport({ scale: 0.25 });
    canvasEl.width = Math.floor(vp.width);
    canvasEl.height = Math.floor(vp.height);
    const ctx = canvasEl.getContext('2d', { alpha: false });
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
  }
}
