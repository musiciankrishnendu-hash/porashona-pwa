/**
 * Geometric Annotation Engine v3.1 for পড়াশোনা
 * - Stores canonical unrotated (0°) normalized page-relative rectangles (0..1)
 * - Transforms rectangles accurately for 0°/90°/180°/270° page rotation so highlights NEVER drift
 * - Filters out degenerate/giant bounding rects from broken PDF font spans (eliminates false yellow marks!)
 * - Supports pdf-lib export and high-DPI Quote Card PNG rendering
 */
import { loadPdfLib } from './vendor-loader.js';

export const COLOR_PALETTE = {
  gold:   { fill: 'rgba(242, 198, 73, 0.42)',  stroke: '#d99b26', rgb: [0.95, 0.78, 0.29], label: 'Gold' },
  mint:   { fill: 'rgba(88, 196, 148, 0.38)',  stroke: '#3ea87b', rgb: [0.35, 0.77, 0.58], label: 'Mint' },
  rose:   { fill: 'rgba(232, 114, 144, 0.38)', stroke: '#d95d7e', rgb: [0.91, 0.45, 0.56], label: 'Rose' },
  sky:    { fill: 'rgba(96, 174, 232, 0.38)',  stroke: '#4794d4', rgb: [0.38, 0.68, 0.91], label: 'Sky' },
  violet: { fill: 'rgba(168, 134, 236, 0.38)', stroke: '#9370db', rgb: [0.66, 0.53, 0.93], label: 'Violet' }
};

function normRot(deg = 0) {
  return ((Number(deg) || 0) % 360 + 360) % 360;
}

/**
 * Convert a rectangle in display coordinates (at `rotation` degrees clockwise)
 * back into canonical 0° unrotated page coordinates.
 */
export function unrotateRect(r, rotation = 0) {
  const rot = normRot(rotation);
  if (rot === 0) return { ...r };
  if (rot === 90) {
    // Forward 90° CW: (x0, y0) -> (1 - y0 - h0, x0) with w'=h0, h'=w0
    return {
      x: Number(r.y.toFixed(5)),
      y: Number(Math.max(0, 1 - r.x - r.width).toFixed(5)),
      width: Number(r.height.toFixed(5)),
      height: Number(r.width.toFixed(5))
    };
  }
  if (rot === 180) {
    return {
      x: Number(Math.max(0, 1 - r.x - r.width).toFixed(5)),
      y: Number(Math.max(0, 1 - r.y - r.height).toFixed(5)),
      width: Number(r.width.toFixed(5)),
      height: Number(r.height.toFixed(5))
    };
  }
  if (rot === 270) {
    return {
      x: Number(Math.max(0, 1 - r.y - r.height).toFixed(5)),
      y: Number(r.x.toFixed(5)),
      width: Number(r.height.toFixed(5)),
      height: Number(r.width.toFixed(5))
    };
  }
  return { ...r };
}

/**
 * Convert a canonical 0° rectangle into display coordinates for `rotation` degrees clockwise.
 */
export function rotateRect(r, rotation = 0) {
  const rot = normRot(rotation);
  if (rot === 0) return { ...r };
  if (rot === 90) {
    return {
      x: Number(Math.max(0, 1 - r.y - r.height).toFixed(5)),
      y: Number(r.x.toFixed(5)),
      width: Number(r.height.toFixed(5)),
      height: Number(r.width.toFixed(5))
    };
  }
  if (rot === 180) {
    return {
      x: Number(Math.max(0, 1 - r.x - r.width).toFixed(5)),
      y: Number(Math.max(0, 1 - r.y - r.height).toFixed(5)),
      width: Number(r.width.toFixed(5)),
      height: Number(r.height.toFixed(5))
    };
  }
  if (rot === 270) {
    return {
      x: Number(r.y.toFixed(5)),
      y: Number(Math.max(0, 1 - r.x - r.width).toFixed(5)),
      width: Number(r.height.toFixed(5)),
      height: Number(r.width.toFixed(5))
    };
  }
  return { ...r };
}

/**
 * Captures active DOM text selection within a page container into canonical 0° normalized (0..1) rectangles.
 * Automatically discards degenerate/giant stray rects that cause false yellow marks.
 */

function getTextNodesIn(root) {
  const nodes = [];
  if (!root) return nodes;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let cur;
  let offset = 0;
  while ((cur = walker.nextNode())) {
    const len = cur.nodeValue ? cur.nodeValue.length : 0;
    nodes.push({ node: cur, start: offset, end: offset + len });
    offset += len;
  }
  return nodes;
}

function computeReflowOffsets(range, reflowContent) {
  if (!range || !reflowContent) return null;
  try {
    const pre = document.createRange();
    pre.selectNodeContents(reflowContent);
    pre.setEnd(range.startContainer, range.startOffset);
    const startOffset = pre.toString().length;
    const selectedLen = range.toString().length;
    if (selectedLen <= 0) return null;
    return { startOffset, endOffset: startOffset + selectedLen };
  } catch {
    return null;
  }
}

export function resolveReflowAnnotationRects(pageEl, ann) {
  const contentEl = pageEl?.querySelector('.reflow-content');
  if (!contentEl) return null;
  const pageRect = pageEl.getBoundingClientRect();
  if (pageRect.width < 10 || pageRect.height < 10) return null;

  const nodes = getTextNodesIn(contentEl);
  if (!nodes.length) return null;
  const fullText = nodes.map((n) => n.node.nodeValue || '').join('');
  if (!fullText) return null;

  let start = Number.isSafeInteger(ann.startOffset) ? ann.startOffset : -1;
  let end = Number.isSafeInteger(ann.endOffset) ? ann.endOffset : -1;

  // Verify stored offsets match the quote text; otherwise fall back to exact-text match
  // (automatically rescues highlights saved in earlier versions when rotating to landscape!)
  const needle = String(ann.text || '').trim();
  const sliceMatches = start >= 0 && end > start && end <= fullText.length &&
    fullText.slice(start, end).replace(/\s+/g, ' ').trim() === needle.replace(/\s+/g, ' ').trim();

  if (!sliceMatches && needle) {
    const idx = fullText.indexOf(needle);
    if (idx >= 0) {
      start = idx;
      end = idx + needle.length;
    } else {
      // Flexible whitespace regex match across spans/linebreaks
      const parts = needle.split(/\s+/).filter(Boolean).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      if (parts.length) {
        const m = new RegExp(parts.join('\\s+')).exec(fullText);
        if (m) {
          start = m.index;
          end = m.index + m[0].length;
        }
      }
    }
  }

  if (start < 0 || end <= start || end > fullText.length) return null;

  const locate = (charPos, isEnd = false) => {
    for (const item of nodes) {
      if (isEnd ? (charPos >= item.start && charPos <= item.end) : (charPos >= item.start && charPos < item.end)) {
        return { node: item.node, offset: Math.max(0, Math.min(item.node.nodeValue.length, charPos - item.start)) };
      }
    }
    const last = nodes[nodes.length - 1];
    return { node: last.node, offset: last.node.nodeValue.length };
  };

  try {
    const p1 = locate(start, false);
    const p2 = locate(end, true);
    const range = document.createRange();
    range.setStart(p1.node, p1.offset);
    range.setEnd(p2.node, p2.offset);
    const rects = Array.from(range.getClientRects())
      .filter((r) => r.width > 1.5 && r.height > 1.5)
      .map((r) => ({
        x: Number(Math.max(0, Math.min(1, (r.left - pageRect.left) / pageRect.width)).toFixed(5)),
        y: Number(Math.max(0, Math.min(1, (r.top - pageRect.top) / pageRect.height)).toFixed(5)),
        width: Number(Math.max(0, Math.min(1, r.width / pageRect.width)).toFixed(5)),
        height: Number(Math.max(0, Math.min(1, r.height / pageRect.height)).toFixed(5))
      }))
      .filter((r) => r.width > 0.002 && r.height > 0.002);
    return rects.length ? rects : null;
  } catch {
    return null;
  }
}

export function captureSelectionGeometry(selection, pageEl) {
  if (!selection || selection.rangeCount === 0 || !pageEl) return null;
  const text = selection.toString().replace(/\s+/g, ' ').trim();
  if (!text) return null;

  const range = selection.getRangeAt(0);
  const nodePage = (node) => (node?.nodeType === 1 ? node : node?.parentElement)?.closest('.page-frame, .reflow-page');
  // Reject cross-page drag ranges so they never generate false edge highlights on the anchor page
  if (nodePage(range.startContainer) !== pageEl || nodePage(range.endContainer) !== pageEl) return null;

  const pageRect = pageEl.getBoundingClientRect();
  if (pageRect.width < 10 || pageRect.height < 10) return null;

  const pageRot = normRot(pageEl.dataset.rotation || 0);
  const isSideways = pageRot === 90 || pageRot === 270;

  const rawDisplayRects = Array.from(range.getClientRects())
    .filter((r) => {
      if (r.width <= 1.5 || r.height <= 1.5) return false;
      // Ignore browser range boxes wholly outside page bounds instead of clamping them onto page edges
      return r.right > pageRect.left && r.left < pageRect.right &&
        r.bottom > pageRect.top && r.top < pageRect.bottom;
    })
    .map((r) => {
      const clippedLeft = Math.max(r.left, pageRect.left);
      const clippedTop = Math.max(r.top, pageRect.top);
      const clippedRight = Math.min(r.right, pageRect.right);
      const clippedBottom = Math.min(r.bottom, pageRect.bottom);
      const x1 = (clippedLeft - pageRect.left) / pageRect.width;
      const y1 = (clippedTop - pageRect.top) / pageRect.height;
      const x2 = (clippedRight - pageRect.left) / pageRect.width;
      const y2 = (clippedBottom - pageRect.top) / pageRect.height;
      return {
        x: Number(x1.toFixed(5)),
        y: Number(y1.toFixed(5)),
        width: Number(Math.max(0, x2 - x1).toFixed(5)),
        height: Number(Math.max(0, y2 - y1).toFixed(5))
      };
    })
    .filter((r) => {
      if (r.width <= 0.002 || r.height <= 0.002) return false;
      // Reject phantom giant box covering > 35% of the page from container/wrapper Range rects
      if (r.width * r.height > 0.35) return false;
      // Reject stray thin-line thickness anomalies on single-line spans (> 20% of page in line-thickness axis)
      const lineThickness = isSideways ? r.width : r.height;
      if (lineThickness > 0.16 && text.length < 180) return false;
      return true;
    });

  if (!rawDisplayRects.length) return null;

  // Convert display rects -> canonical 0° rects, then merge adjacent segments on the same canonical line
  const canonicalRects = rawDisplayRects.map((r) => unrotateRect(r, pageRot));
  canonicalRects.sort((a, b) => (Math.abs(a.y - b.y) < 0.008 ? a.x - b.x : a.y - b.y));

  const merged = [];
  for (const r of canonicalRects) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.y - r.y) < Math.max(prev.height, r.height) * 0.45 &&
      r.x <= prev.x + prev.width + 0.018
    ) {
      const right = Math.max(prev.x + prev.width, r.x + r.width);
      const bottom = Math.max(prev.y + prev.height, r.y + r.height);
      prev.x = Math.min(prev.x, r.x);
      prev.y = Math.min(prev.y, r.y);
      prev.width = Number((right - prev.x).toFixed(5));
      prev.height = Number((bottom - prev.y).toFixed(5));
    } else {
      merged.push({ ...r });
    }
  }

  const reflowContent = pageEl.classList.contains('reflow-page') ? pageEl.querySelector('.reflow-content') : null;
  const reflowOffsets = reflowContent ? computeReflowOffsets(range, reflowContent) : null;

  return {
    text,
    page: Number(pageEl.dataset.page || 1),
    rectangles: merged,
    ...(reflowOffsets ? { startOffset: reflowOffsets.startOffset, endOffset: reflowOffsets.endOffset } : {})
  };
}

/**
 * Renders all geometric annotations for a page onto its dedicated SVG overlay,
 * applying the current page rotation (`dataset.rotation`) so highlights stay locked to the exact text.
 */

function unwrapReflowHighlights(contentEl) {
  if (!contentEl) return;
  contentEl.querySelectorAll('.reflow-note-dot').forEach((d) => d.remove());
  contentEl.querySelectorAll('mark.reflow-ann-mark').forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
  });
  contentEl.normalize();
}

function findReflowCharSpan(fullText, ann) {
  const needle = String(ann.text || '').trim();
  let start = Number.isSafeInteger(ann.startOffset) ? ann.startOffset : -1;
  let end = Number.isSafeInteger(ann.endOffset) ? ann.endOffset : -1;

  const sliceMatches = start >= 0 && end > start && end <= fullText.length &&
    fullText.slice(start, end).replace(/\s+/g, ' ').trim() === needle.replace(/\s+/g, ' ').trim();

  if (!sliceMatches && needle) {
    const idx = fullText.indexOf(needle);
    if (idx >= 0) {
      start = idx;
      end = idx + needle.length;
    } else {
      const parts = needle.split(/\s+/).filter(Boolean).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      if (parts.length) {
        const m = new RegExp(parts.join('\\s+')).exec(fullText);
        if (m) {
          start = m.index;
          end = m.index + m[0].length;
        }
      }
    }
  }
  if (start < 0 || end <= start || end > fullText.length) return null;
  return { start, end };
}

/**
 * Wraps exact character ranges inside `.reflow-content` with native inline `<mark>` elements.
 * Because the highlight lives inside the text flow itself, it can NEVER drift across Portrait,
 * Landscape, zoom, or font-size changes!
 */
export function applyReflowInlineHighlights(pageEl, annotations, onAnnotationClick) {
  const contentEl = pageEl?.querySelector('.reflow-content');
  if (!contentEl) return;
  unwrapReflowHighlights(contentEl);

  const pageNum = Number(pageEl.dataset.page || 1);
  const pageAnns = (annotations || []).filter((a) => Number(a.page) === pageNum);
  if (!pageAnns.length) return;

  for (const ann of pageAnns) {
    const nodes = getTextNodesIn(contentEl);
    if (!nodes.length) continue;
    const fullText = nodes.map((n) => n.node.nodeValue || '').join('');
    const span = findReflowCharSpan(fullText, ann);
    if (!span) continue;

    const style = COLOR_PALETTE[ann.color] || COLOR_PALETTE.gold;
    const intersecting = nodes.filter((n) => n.end > span.start && n.start < span.end);
    let lastMark = null;

    // Wrap from last node backwards so earlier offsets remain valid
    for (let i = intersecting.length - 1; i >= 0; i--) {
      const item = intersecting[i];
      const localStart = Math.max(0, span.start - item.start);
      const localEnd = Math.min(item.node.nodeValue.length, span.end - item.start);
      if (localEnd <= localStart) continue;

      let targetNode = item.node;
      if (localEnd < targetNode.nodeValue.length) {
        targetNode.splitText(localEnd);
      }
      if (localStart > 0) {
        targetNode = targetNode.splitText(localStart);
      }

      const mark = document.createElement('mark');
      mark.className = 'reflow-ann-mark ann-hit';
      mark.dataset.annId = String(ann.id);
      if (ann.type === 'underline') mark.classList.add('ann-underline');
      else if (ann.type === 'strikethrough') mark.classList.add('ann-strikethrough');
      else mark.style.background = style.fill;
      mark.style.setProperty('--ann-stroke', style.stroke);

      mark.addEventListener('click', (e) => {
        e.stopPropagation();
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
        if (typeof onAnnotationClick === 'function') onAnnotationClick(ann);
      });

      targetNode.parentNode.insertBefore(mark, targetNode);
      mark.appendChild(targetNode);
      if (!lastMark) lastMark = mark;
    }

    if (ann.note && lastMark && lastMark.parentNode) {
      const dot = document.createElement('span');
      dot.className = 'reflow-note-dot ann-hit';
      dot.style.background = style.stroke;
      dot.title = 'Sticky note attached';
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof onAnnotationClick === 'function') onAnnotationClick(ann);
      });
      lastMark.parentNode.insertBefore(dot, lastMark.nextSibling);
    }
  }
}

export function renderAnnotationsOnPage(pageEl, annotations, onAnnotationClick) {
  const isReflowPage = pageEl.classList.contains('reflow-page');
  const svg = pageEl.querySelector('.annotation-svg-layer');
  if (svg) svg.innerHTML = '';

  // For reflowable pages (.reflow-page), paint native inline <mark> highlights directly in text flow!
  if (isReflowPage) {
    applyReflowInlineHighlights(pageEl, annotations, onAnnotationClick);
    return;
  }

  if (!svg) return;
  const ns = 'http://www.w3.org/2000/svg';
  const pageNum = Number(pageEl.dataset.page || 1);
  const pageRot = normRot(pageEl.dataset.rotation || 0);
  const pageAnns = (annotations || []).filter((a) => Number(a.page) === pageNum);

  for (const ann of pageAnns) {
    const style = COLOR_PALETTE[ann.color] || COLOR_PALETTE.gold;
    const rects = Array.isArray(ann.rectangles) ? ann.rectangles : [];
    const group = document.createElementNS(ns, 'g');
    group.setAttribute('data-ann-id', ann.id);

    const displayRects = rects.map((raw) => rotateRect(raw, pageRot));

    for (const r of displayRects) {
      const x = r.x * 1000;
      const y = r.y * 1000;
      const w = r.width * 1000;
      const h = r.height * 1000;

      if (ann.type === 'underline') {
        const line = document.createElementNS(ns, 'line');
        if (pageRot === 90) {
          line.setAttribute('x1', x); line.setAttribute('x2', x);
          line.setAttribute('y1', y); line.setAttribute('y2', y + h);
        } else if (pageRot === 270) {
          line.setAttribute('x1', x + w); line.setAttribute('x2', x + w);
          line.setAttribute('y1', y); line.setAttribute('y2', y + h);
        } else {
          line.setAttribute('x1', x); line.setAttribute('x2', x + w);
          line.setAttribute('y1', y + h); line.setAttribute('y2', y + h);
        }
        line.setAttribute('stroke', style.stroke);
        line.setAttribute('stroke-width', '3.2');
        line.setAttribute('class', 'ann-hit');
        group.appendChild(line);

        const hit = document.createElementNS(ns, 'rect');
        hit.setAttribute('x', x); hit.setAttribute('y', y);
        hit.setAttribute('width', w); hit.setAttribute('height', h);
        hit.setAttribute('fill', 'transparent');
        hit.setAttribute('class', 'ann-hit');
        group.appendChild(hit);
      } else if (ann.type === 'strikethrough') {
        const line = document.createElementNS(ns, 'line');
        if (pageRot === 90 || pageRot === 270) {
          line.setAttribute('x1', x + w * 0.5); line.setAttribute('x2', x + w * 0.5);
          line.setAttribute('y1', y); line.setAttribute('y2', y + h);
        } else {
          line.setAttribute('x1', x); line.setAttribute('x2', x + w);
          line.setAttribute('y1', y + h * 0.52); line.setAttribute('y2', y + h * 0.52);
        }
        line.setAttribute('stroke', style.stroke);
        line.setAttribute('stroke-width', '3');
        line.setAttribute('class', 'ann-hit');
        group.appendChild(line);

        const hit = document.createElementNS(ns, 'rect');
        hit.setAttribute('x', x); hit.setAttribute('y', y);
        hit.setAttribute('width', w); hit.setAttribute('height', h);
        hit.setAttribute('fill', 'transparent');
        hit.setAttribute('class', 'ann-hit');
        group.appendChild(hit);
      } else {
        const rect = document.createElementNS(ns, 'rect');
        rect.setAttribute('x', x);
        rect.setAttribute('y', y);
        rect.setAttribute('width', w);
        rect.setAttribute('height', h);
        rect.setAttribute('rx', '3');
        rect.setAttribute('fill', style.fill);
        rect.setAttribute('class', 'ann-hit');
        group.appendChild(rect);
      }
    }

    if (ann.note && displayRects.length) {
      const first = displayRects[0];
      const badge = document.createElementNS(ns, 'circle');
      badge.setAttribute('cx', Math.min(990, (first.x + first.width) * 1000 + 6));
      badge.setAttribute('cy', Math.max(10, first.y * 1000));
      badge.setAttribute('r', '7');
      badge.setAttribute('fill', style.stroke);
      badge.setAttribute('stroke', '#141923');
      badge.setAttribute('stroke-width', '2');
      badge.setAttribute('class', 'ann-hit');
      group.appendChild(badge);
    }

    group.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof onAnnotationClick === 'function') onAnnotationClick(ann);
    });

    svg.appendChild(group);
  }
}

export async function exportAnnotatedPdf(rawPdfBuffer, annotations, filename = 'annotated.pdf') {
  const PDFLib = await loadPdfLib();
  const { PDFDocument, rgb } = PDFLib;
  const pdfDoc = await PDFDocument.load(rawPdfBuffer);
  const pages = pdfDoc.getPages();

  for (const ann of annotations) {
    const pageIdx = Number(ann.page) - 1;
    if (pageIdx < 0 || pageIdx >= pages.length) continue;
    const page = pages[pageIdx];
    const { width: pw, height: ph } = page.getSize();
    const intrinsicRot = normRot(page.getRotation()?.angle || 0);
    const style = COLOR_PALETTE[ann.color] || COLOR_PALETTE.gold;
    const color = rgb(style.rgb[0], style.rgb[1], style.rgb[2]);

    for (const canonRect of (ann.rectangles || [])) {
      const r = unrotateRect(canonRect, intrinsicRot);
      const x = r.x * pw;
      const w = r.width * pw;
      const h = r.height * ph;
      const y = ph * (1 - r.y - r.height);

      if (ann.type === 'underline') {
        page.drawLine({ start: { x, y }, end: { x: x + w, y }, thickness: 1.5, color });
      } else if (ann.type === 'strikethrough') {
        page.drawLine({ start: { x, y: y + h * 0.5 }, end: { x: x + w, y: y + h * 0.5 }, thickness: 1.4, color });
      } else {
        page.drawRectangle({ x, y, width: w, height: h, color, opacity: 0.34 });
      }
    }
  }

  const bytes = await pdfDoc.save();
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.pdf') ? filename : `${filename}-annotated.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function renderQuoteCardCanvas(canvas, { text, note = '', bookTitle = '', author = '', page = 1, color = 'gold' }) {
  const W = 1080;
  const H = 1350;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const accent = (COLOR_PALETTE[color] || COLOR_PALETTE.gold).stroke;

  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#182032');
  grad.addColorStop(1, '#0e131e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(217, 155, 38, 0.35)';
  ctx.lineWidth = 3;
  ctx.strokeRect(54, 54, W - 108, H - 108);

  ctx.fillStyle = accent;
  ctx.fillRect(108, 128, 96, 8);

  ctx.fillStyle = accent;
  ctx.font = 'bold 120px Georgia, serif';
  ctx.fillText('“', 100, 275);

  const maxWidth = W - 216;
  const fontSize = text.length > 260 ? 36 : text.length > 140 ? 44 : 52;
  const lineHeight = fontSize * 1.52;
  ctx.fillStyle = '#fbf8f1';
  ctx.font = `500 ${fontSize}px "Noto Serif Bengali", Georgia, serif`;

  const words = text.trim().split(/\s+/);
  const lines = [];
  let current = '';
  for (const w of words) {
    const test = current ? `${current} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = w;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);

  const visibleLines = lines.slice(0, 12);
  let y = 330;
  for (const line of visibleLines) {
    ctx.fillText(line, 108, y);
    y += lineHeight;
  }

  if (note) {
    y += 26;
    ctx.fillStyle = 'rgba(251, 248, 241, 0.08)';
    ctx.fillRect(108, y - 34, maxWidth, 94);
    ctx.fillStyle = accent;
    ctx.fillRect(108, y - 34, 6, 94);
    ctx.fillStyle = '#d4d9e3';
    ctx.font = 'italic 28px "Noto Sans Bengali", system-ui, sans-serif';
    ctx.fillText(note.slice(0, 96), 132, y + 22);
  }

  ctx.strokeStyle = 'rgba(251, 248, 241, 0.16)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(108, H - 235);
  ctx.lineTo(W - 108, H - 235);
  ctx.stroke();

  ctx.fillStyle = '#fbf8f1';
  ctx.font = 'bold 34px "Noto Serif Bengali", Georgia, serif';
  ctx.fillText((bookTitle || 'পড়াশোনা').slice(0, 44), 108, H - 172);

  ctx.fillStyle = '#b9c1d0';
  ctx.font = '26px "Noto Sans Bengali", system-ui, sans-serif';
  const sub = `${author ? author + '  ·  ' : ''}Page ${page}`;
  ctx.fillText(sub.slice(0, 56), 108, H - 126);

  ctx.fillStyle = '#d99b26';
  ctx.font = 'bold 28px "Noto Serif Bengali", Georgia, serif';
  ctx.textAlign = 'right';
  ctx.fillText('পড়াশোনা', W - 108, H - 126);
  ctx.textAlign = 'left';
}
