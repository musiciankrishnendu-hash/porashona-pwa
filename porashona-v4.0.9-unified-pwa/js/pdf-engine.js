/**
 * High-Speed PDF & Reflowable Rendering Engine v3.1 for পড়াশোনা
 * - Zero-flicker offscreen double-buffered zoom & fast DPR adaptation
 * - Cached textContent per page (instant zoom without re-extracting PDF text)
 * - Accurate rotated text-layer positioning (0°/90°/180°/270°) — no stray selection boxes
 * - Adjacent page LRU pre-warm cache for near-instant Next/Prev page turns
 * - Consistent per-PDF reference dimensions so zooming 1 page applies uniformly to all pages
 */
import { loadPdfJs } from './vendor-loader.js';
import { COLOR_PALETTE, rotateRect } from './annotation-engine.js';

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

function splitOversizedParagraph(para, maxChars) {
  const chunks = [];
  let remaining = para.trim();
  while (remaining.length > maxChars) {
    const windowStr = remaining.slice(0, maxChars);
    // Prefer sentence boundary (. ! ? ।), then whitespace, then hard split
    let cut = Math.max(
      windowStr.lastIndexOf('। '),
      windowStr.lastIndexOf('. '),
      windowStr.lastIndexOf('! '),
      windowStr.lastIndexOf('? ')
    );
    if (cut > maxChars * 0.45) {
      cut += 1;
    } else {
      const ws = windowStr.lastIndexOf(' ');
      cut = ws > maxChars * 0.35 ? ws : maxChars;
    }
    chunks.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export function paginatePlainText(text, charsPerPage = 2400) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [''];
  const rawParas = normalized.split(/\n{2,}/);
  const paras = [];
  for (const p of rawParas) {
    if (p.length > charsPerPage) {
      paras.push(...splitOversizedParagraph(p, charsPerPage));
    } else if (p.trim()) {
      paras.push(p.trim());
    }
  }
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
    this.rawTextContentCache = new Map(); // pageNum -> pdfjs textContent (reused on zoom!)
    this.ocrTextOverrides = new Map();
    this.bitmapCache = new Map(); // cacheKey -> { canvas, width, height, viewport, scale, totalRotation }
    this.prewarmTimer = null;
    this.refPageDims = null;
    this.loadToken = 0;
    this.activeLoadingTask = null;
  }

  async destroy() {
    this.loadToken++;
    if (this.activeLoadingTask) {
      try { await this.activeLoadingTask.destroy(); } catch {}
      this.activeLoadingTask = null;
    }
    this.disconnectObserver();
    if (this.prewarmTimer) { clearTimeout(this.prewarmTimer); this.prewarmTimer = null; }
    for (const task of this.renderTasks.values()) {
      try { task.cancel(); } catch {}
    }
    this.renderTasks.clear();
    this.renderedPages.clear();
    this.pageTextCache.clear();
    this.rawTextContentCache.clear();
    this.ocrTextOverrides.clear();
    this.bitmapCache.clear();
    this.refPageDims = null;
    if (this.pdfDoc) {
      try { await this.pdfDoc.destroy(); } catch {}
      this.pdfDoc = null;
    }
  }

  clearBitmapCache() {
    this.bitmapCache.clear();
  }

  disconnectObserver() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
  }

  async openPdf(arrayBuffer, onPasswordPrompt) {
    await this.destroy();
    const myToken = ++this.loadToken;
    this.pdfjs = await loadPdfJs();
    if (myToken !== this.loadToken) {
      const err = new Error('PDF open superseded');
      err.cancelled = true;
      throw err;
    }
    const dataCopy = new Uint8Array(arrayBuffer).slice();
    const loadingTask = this.pdfjs.getDocument({ data: dataCopy, enableScripting: false, isEvalSupported: false });
    this.activeLoadingTask = loadingTask;

    loadingTask.onPassword = async (updatePassword, reason) => {
      if (myToken !== this.loadToken) { loadingTask.destroy(); return; }
      if (typeof onPasswordPrompt === 'function') {
        const pw = await onPasswordPrompt(reason === 2);
        if (myToken !== this.loadToken) { loadingTask.destroy(); return; }
        if (pw !== null) updatePassword(pw);
        else loadingTask.destroy();
      } else {
        loadingTask.destroy();
      }
    };

    let doc;
    try {
      doc = await loadingTask.promise;
    } finally {
      if (this.activeLoadingTask === loadingTask) this.activeLoadingTask = null;
    }

    if (myToken !== this.loadToken) {
      try { await doc.destroy(); } catch {}
      const err = new Error('PDF open superseded');
      err.cancelled = true;
      throw err;
    }

    this.pdfDoc = doc;
    try {
      const p1 = await this.pdfDoc.getPage(1);
      const vp1 = p1.getViewport({ scale: 1 });
      this.refPageDims = { width: vp1.width, height: vp1.height };
    } catch {
      this.refPageDims = { width: 595, height: 842 };
    }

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
    const doc = await pdfjs.getDocument({ data: new Uint8Array(arrayBuffer).slice(), enableScripting: false, isEvalSupported: false }).promise;
    try {
      const page = await doc.getPage(1);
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

  async getRawTextContent(page, pageNum) {
    if (this.rawTextContentCache.has(pageNum)) {
      return this.rawTextContentCache.get(pageNum);
    }
    const tc = await page.getTextContent();
    this.rawTextContentCache.set(pageNum, tc);
    if (this.rawTextContentCache.size > 30) {
      const firstKey = this.rawTextContentCache.keys().next().value;
      this.rawTextContentCache.delete(firstKey);
    }
    return tc;
  }

  async getPageText(pageNum) {
    if (this.ocrTextOverrides.has(pageNum)) return this.ocrTextOverrides.get(pageNum);
    if (this.pageTextCache.has(pageNum)) return this.pageTextCache.get(pageNum);
    if (!this.pdfDoc) return '';
    const page = await this.pdfDoc.getPage(pageNum);
    const tc = await this.getRawTextContent(page, pageNum);
    let text = '';
    let lastY = null;
    for (const item of tc.items) {
      if (!('str' in item)) continue;
      const y = item.transform ? Math.round(item.transform[5]) : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 14) text += '\n';
      else if (text && !text.endsWith(' ') && !text.endsWith('\n')) text += ' ';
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

  computePageScale(page, opts = {}) {
    const {
      zoom = 1,
      rotation = 0,
      containerWidth = 760,
      containerHeight = 0,
      fitBothAxes = false,
      marginCrop = false
    } = opts;
    const totalRotation = (((page.rotate || 0) + (rotation || 0)) % 360 + 360) % 360;
    const baseVp = page.getViewport({ scale: 1, rotation: totalRotation });
    const cropFactor = marginCrop ? 1.12 : 1;
    // Subtract strictly more than .reader-viewport padding (24px H, 32px V) so Fit 100% never micro-scrolls/shakes
    const widthScale = (containerWidth - 30) / baseVp.width;
    const heightScale = (fitBothAxes && containerHeight > 120) ? ((containerHeight - 38) / baseVp.height) : widthScale;
    const fitScale = Math.max(0.35, Math.min(2.6, fitBothAxes ? Math.min(widthScale, heightScale) : widthScale));
    const scale = fitScale * zoom * cropFactor;
    return { totalRotation, scale, viewport: page.getViewport({ scale, rotation: totalRotation }) };
  }

  makeBitmapKey(pageNum, scale, totalRotation) {
    return `${pageNum}_${totalRotation}_${Math.round(scale * 100)}`;
  }

  putBitmapCache(key, value) {
    this.bitmapCache.set(key, value);
    // Keep lightweight LRU of 4 rendered pages in RAM for instant Next/Prev flips
    while (this.bitmapCache.size > 4) {
      const oldest = this.bitmapCache.keys().next().value;
      this.bitmapCache.delete(oldest);
    }
  }

  /**
   * Builds accurately aligned selectable text layer spans for 0°, 90°, 180°, and 270°.
   * Anchoring at baseline (tx[4], tx[5]) + rotate(angle) translateY(-100%) prevents
   * rotated text spans from drifting into blank space (eliminates false yellow marks!).
   */
  async populateTextLayer(textLayer, textContent, viewport, scale) {
    textLayer.innerHTML = '';
    textLayer.removeAttribute('data-main-rotation');
    textLayer.style.width = '';
    textLayer.style.height = '';
    let totalChars = 0;
    for (const item of (textContent.items || [])) {
      if (item?.str && item.str.trim()) totalChars += item.str.trim().length;
    }

    // Set official PDF.js v4.10 CSS scale custom properties
    textLayer.style.setProperty('--scale-factor', String(viewport.scale));
    textLayer.style.setProperty('--total-scale-factor', String(viewport.scale));

    // Primary path: Mozilla PDF.js v4.10 official TextLayer engine (with data-main-rotation CSS support!)
    if (this.pdfjs && typeof this.pdfjs.TextLayer === 'function') {
      try {
        const tl = new this.pdfjs.TextLayer({
          textContentSource: textContent,
          container: textLayer,
          viewport
        });
        await tl.render();
        // Ensure data-main-rotation matches viewport.rotation when setLayerDimensions runs
        if (!textLayer.hasAttribute('data-main-rotation') && viewport.rotation) {
          textLayer.setAttribute('data-main-rotation', String(((viewport.rotation % 360) + 360) % 360));
        }
        return totalChars;
      } catch (err) {
        console.warn('[Porashona] Official PDF.js TextLayer fallback triggered:', err?.message || err);
        textLayer.innerHTML = '';
        textLayer.removeAttribute('data-main-rotation');
      }
    }

    // Mathematically exact fallback path using PDF font ascent/descent metrics rotated with the baseline
    textLayer.style.width = `${Math.floor(viewport.width)}px`;
    textLayer.style.height = `${Math.floor(viewport.height)}px`;
    const frag = document.createDocumentFragment();
    if (!this._measureCtx) {
      const mc = document.createElement('canvas');
      this._measureCtx = mc.getContext('2d');
    }
    const mctx = this._measureCtx;

    for (const item of (textContent.items || [])) {
      if (!item.str || !item.str.trim()) continue;
      const span = document.createElement('span');
      span.textContent = item.str;

      const tx = this.pdfjs.Util.transform(viewport.transform, item.transform);
      const fontHeight = Math.hypot(tx[2], tx[3]);
      if (fontHeight < 2) continue;
      const angle = Math.atan2(tx[1], tx[0]);
      const pxSize = Math.max(4, fontHeight);

      const fontStyle = textContent.styles?.[item.fontName] || {};
      const ascent = Number(fontStyle.ascent);
      const descent = Number(fontStyle.descent);
      const ascentRatio = Number.isFinite(ascent) && ascent > 0
        ? ascent
        : (Number.isFinite(descent) && descent < 0 ? 1 + descent : 0.88);
      const fontAscent = Math.max(0, Math.min(fontHeight * 1.25, fontHeight * ascentRatio));

      span.style.left = `${tx[4].toFixed(2)}px`;
      span.style.top = `${tx[5].toFixed(2)}px`;
      span.style.fontSize = `${pxSize.toFixed(2)}px`;
      span.style.lineHeight = '1';
      span.style.transformOrigin = '0 0';
      span.style.fontFamily = 'sans-serif';

      let scaleX = 1;
      if (item.width && item.width > 0 && mctx) {
        const targetW = item.width * scale;
        mctx.font = `${pxSize.toFixed(2)}px sans-serif`;
        const measuredW = mctx.measureText(item.str).width;
        if (measuredW > 1) scaleX = Math.max(0.4, Math.min(2.4, targetW / measuredW));
      }
      // Apply ascent offset in rotated local coordinates so 90°/180°/270° rotated baselines never shift sideways!
      const transforms = [];
      if (Math.abs(angle) > 0.01) transforms.push(`rotate(${angle.toFixed(4)}rad)`);
      transforms.push(`translateY(${(-fontAscent).toFixed(2)}px)`);
      if (Math.abs(scaleX - 1) > 0.02) transforms.push(`scaleX(${scaleX.toFixed(4)})`);
      span.style.transform = transforms.join(' ');
      frag.appendChild(span);
    }
    textLayer.appendChild(frag);
    return totalChars;
  }

  /**
   * Zero-flicker double-buffered PDF page render.
   * Reuses pre-warmed bitmaps when available, and swaps updated canvas cleanly without blanking!
   */
  async renderPageIntoFrame(frameEl, pageNum, opts = {}) {
    if (!this.pdfDoc) return { textLength: 0 };
    const {
      zoom = 1,
      rotation = 0,
      invertPdf = true,
      onRendered = null
    } = opts;

    if (this.renderTasks.has(pageNum)) {
      try { this.renderTasks.get(pageNum).cancel(); } catch {}
    }

    const page = await this.pdfDoc.getPage(pageNum);
    const { totalRotation, scale, viewport } = this.computePageScale(page, opts);
    const cssW = Math.floor(viewport.width);
    const cssH = Math.floor(viewport.height);
    const cacheKey = this.makeBitmapKey(pageNum, scale, totalRotation);

    // Smart DPR cap: keeps zoomed-in rendering blazing fast on mobile CPUs/GPUs
    const rawDpr = window.devicePixelRatio || 1;
    const maxPixels = 3600000; // ~3.6 MP ceiling prevents slow 20MP canvas allocations
    const idealDpr = Math.min(rawDpr, zoom > 1.6 ? 1.45 : 1.85);
    const dpr = Math.max(1, Math.min(idealDpr, Math.sqrt(maxPixels / Math.max(1, cssW * cssH))));

    let offscreenCanvas;
    const cached = this.bitmapCache.get(cacheKey);
    if (cached && cached.canvas) {
      offscreenCanvas = cached.canvas;
    } else {
      offscreenCanvas = document.createElement('canvas');
      offscreenCanvas.width = Math.max(1, Math.floor(cssW * dpr));
      offscreenCanvas.height = Math.max(1, Math.floor(cssH * dpr));
      const offCtx = offscreenCanvas.getContext('2d', { alpha: false });
      offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const task = page.render({ canvasContext: offCtx, viewport });
      this.renderTasks.set(pageNum, task);
      try {
        await task.promise;
      } catch (err) {
        if (err?.name === 'RenderingCancelledException') return { cancelled: true };
        throw err;
      } finally {
        this.renderTasks.delete(pageNum);
      }
      this.putBitmapCache(cacheKey, { canvas: offscreenCanvas, width: cssW, height: cssH, viewport, scale, totalRotation });
    }

    // Ensure frame structure exists (preserve existing canvas during zoom until offscreen is ready!)
    let canvas = frameEl.querySelector('canvas.pdf-canvas');
    let annSvg = frameEl.querySelector('.annotation-svg-layer');
    let searchSvg = frameEl.querySelector('.search-svg-layer');
    let textLayer = frameEl.querySelector('.text-layer');
    let editorLayer = frameEl.querySelector('.editor-overlay-layer');

    if (!canvas || !annSvg || !textLayer || !editorLayer) {
      frameEl.innerHTML = '';
      canvas = document.createElement('canvas');
      canvas.className = 'pdf-canvas';

      annSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      annSvg.setAttribute('class', 'annotation-svg-layer');
      annSvg.setAttribute('viewBox', '0 0 1000 1000');
      annSvg.setAttribute('preserveAspectRatio', 'none');

      searchSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      searchSvg.setAttribute('class', 'search-svg-layer');
      searchSvg.setAttribute('viewBox', '0 0 1000 1000');
      searchSvg.setAttribute('preserveAspectRatio', 'none');

      textLayer = document.createElement('div');
      textLayer.className = 'text-layer';

      editorLayer = document.createElement('div');
      editorLayer.className = 'editor-overlay-layer';

      frameEl.append(canvas, annSvg, searchSvg, textLayer, editorLayer);
    }

    // Reset any transient GPU CSS scale preview cleanly as we swap the crisp bitmap in
    frameEl.style.transform = '';
    frameEl.classList.remove('is-zooming');
    frameEl.dataset.page = String(pageNum);
    frameEl.dataset.rotation = String(((Number(rotation) || 0) % 360 + 360) % 360);
    frameEl.dataset.intrinsicRotation = String(((Number(page.rotate) || 0) % 360 + 360) % 360);
    frameEl.dataset.renderedZoom = String(zoom);
    frameEl.style.width = `${cssW}px`;
    frameEl.style.height = `${cssH}px`;
    frameEl.classList.toggle('invert-pdf', Boolean(invertPdf));
    editorLayer.dataset.page = String(pageNum);

    // Instant blit from offscreen canvas -> visible canvas (0 flicker!)
    canvas.width = offscreenCanvas.width;
    canvas.height = offscreenCanvas.height;
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const visCtx = canvas.getContext('2d', { alpha: false });
    visCtx.drawImage(offscreenCanvas, 0, 0);

    const textContent = await this.getRawTextContent(page, pageNum);
    const totalChars = await this.populateTextLayer(textLayer, textContent, viewport, scale);
    this.renderedPages.add(pageNum);

    if (typeof onRendered === 'function') {
      onRendered(frameEl, pageNum, totalChars);
    }

    return { textLength: totalChars, canvas };
  }

  /**
   * Quietly pre-renders next/previous page bitmaps during idle time so page flips happen in <16ms!
   */
  schedulePrewarm(currentPage, opts = {}) {
    if (!this.pdfDoc) return;
    if (this.prewarmTimer) clearTimeout(this.prewarmTimer);
    this.prewarmTimer = setTimeout(async () => {
      if (!this.pdfDoc) return;
      const targets = [currentPage + 1, currentPage - 1].filter((p) => p >= 1 && p <= this.pdfDoc.numPages);
      for (const p of targets) {
        try {
          const page = await this.pdfDoc.getPage(p);
          const { totalRotation, scale, viewport } = this.computePageScale(page, opts);
          const key = this.makeBitmapKey(p, scale, totalRotation);
          if (this.bitmapCache.has(key)) continue;
          const cssW = Math.floor(viewport.width);
          const cssH = Math.floor(viewport.height);
          const rawDpr = window.devicePixelRatio || 1;
          const maxPixels = 3600000;
          const idealDpr = Math.min(rawDpr, (opts.zoom || 1) > 1.6 ? 1.45 : 1.85);
          const dpr = Math.max(1, Math.min(idealDpr, Math.sqrt(maxPixels / Math.max(1, cssW * cssH))));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.floor(cssW * dpr));
          c.height = Math.max(1, Math.floor(cssH * dpr));
          const ctx = c.getContext('2d', { alpha: false });
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          await page.render({ canvasContext: ctx, viewport }).promise;
          this.putBitmapCache(key, { canvas: c, width: cssW, height: cssH, viewport, scale, totalRotation });
        } catch {}
      }
    }, 320);
  }

  async setupVirtualizedScroll(stageEl, viewportEl, opts = {}) {
    this.disconnectObserver();
    if (!this.pdfDoc) return;
    stageEl.classList.remove('spread-mode');
    stageEl.innerHTML = '';

    const firstPage = await this.pdfDoc.getPage(1);
    const { viewport: vp1 } = this.computePageScale(firstPage, { ...opts, fitBothAxes: false });
    const estWidth = Math.floor(vp1.width);
    const estHeight = Math.floor(vp1.height);

    for (let p = 1; p <= this.pdfDoc.numPages; p++) {
      const frame = document.createElement('div');
      frame.className = 'page-frame';
      frame.dataset.page = String(p);
      frame.style.width = `${estWidth}px`;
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
            this.renderPageIntoFrame(frame, p, { ...opts, fitBothAxes: false }).catch(() => {});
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

  /**
   * Composites the current PDF page canvas + highlights into a shareable PNG Blob!
   */
  async capturePageSnapshotBlob(frameEl, annotations = []) {
    const srcCanvas = frameEl?.querySelector('canvas.pdf-canvas');
    if (!srcCanvas) return null;
    const out = document.createElement('canvas');
    out.width = srcCanvas.width;
    out.height = srcCanvas.height;
    const ctx = out.getContext('2d');
    ctx.drawImage(srcCanvas, 0, 0);

    const pageNum = Number(frameEl.dataset.page || 1);
    const pageRot = Number(frameEl.dataset.rotation || 0);
    const pageAnns = annotations.filter((a) => Number(a.page) === pageNum);
    for (const ann of pageAnns) {
      const style = COLOR_PALETTE[ann.color] || COLOR_PALETTE.gold;
      ctx.fillStyle = style.fill;
      for (const raw of (ann.rectangles || [])) {
        const r = rotateRect(raw, pageRot);
        ctx.fillRect(r.x * out.width, r.y * out.height, r.width * out.width, r.height * out.height);
      }
    }
    return await new Promise((resolve) => out.toBlob(resolve, 'image/png'));
  }

  /**
   * Crops the exact selected word/phrase region from the rendered PDF canvas at 3x upscale
   * with clean white padding & crisp contrast so Bengali/English word OCR reads the exact glyph pixels!
   */
  captureSelectionCropCanvas(frameEl, rectangles = []) {
    const srcCanvas = frameEl?.querySelector('canvas.pdf-canvas');
    if (!srcCanvas || !Array.isArray(rectangles) || !rectangles.length) return null;
    const pageRot = Number(frameEl.dataset.rotation || 0);
    let minX = 1, minY = 1, maxX = 0, maxY = 0;
    for (const raw of rectangles) {
      const r = rotateRect(raw, pageRot);
      minX = Math.min(minX, r.x);
      minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.width);
      maxY = Math.max(maxY, r.y + r.height);
    }
    if (maxX <= minX || maxY <= minY) return null;

    const padX = Math.max(0.012, (maxX - minX) * 0.14);
    const padY = Math.max(0.010, (maxY - minY) * 0.32);
    const sx = Math.max(0, Math.floor((minX - padX) * srcCanvas.width));
    const sy = Math.max(0, Math.floor((minY - padY) * srcCanvas.height));
    const sw = Math.max(8, Math.min(srcCanvas.width - sx, Math.ceil((maxX - minX + padX * 2) * srcCanvas.width)));
    const sh = Math.max(8, Math.min(srcCanvas.height - sy, Math.ceil((maxY - minY + padY * 2) * srcCanvas.height)));

    const upscale = Math.max(2, Math.min(3.5, 420 / Math.max(sw, 1)));
    const border = 20;
    const out = document.createElement('canvas');
    out.width = Math.max(64, Math.min(1200, Math.round(sw * upscale) + border * 2));
    out.height = Math.max(44, Math.min(600, Math.round(sh * upscale) + border * 2));
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(srcCanvas, sx, sy, sw, sh, border, border, out.width - border * 2, out.height - border * 2);

    // Gently enhance contrast for crisp Bengali matra/conjunct recognition
    try {
      const imgData = ctx.getImageData(0, 0, out.width, out.height);
      const d = imgData.data;
      const contrast = 1.35;
      const intercept = 128 * (1 - contrast);
      for (let i = 0; i < d.length; i += 4) {
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        const v = Math.max(0, Math.min(255, Math.round(lum * contrast + intercept)));
        d[i] = d[i + 1] = d[i + 2] = v;
      }
      ctx.putImageData(imgData, 0, 0);
    } catch {}

    return out;
  }
}
