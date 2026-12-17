/**
 * Geometric Annotation Engine for পড়াশোনা
 * Captures Range.getClientRects() into normalized page-relative rectangles (0..1),
 * renders them onto an independent SVG layer so highlights survive zooming, resizing,
 * multi-column wrapping, and reopening.
 * Also supports pdf-lib annotated PDF export and high-DPI Quote Card PNG rendering.
 */
import { loadPdfLib } from './vendor-loader.js';

export const COLOR_PALETTE = {
  gold:   { fill: 'rgba(242, 198, 73, 0.44)',  stroke: '#d99b26', rgb: [0.95, 0.78, 0.29], label: 'Gold' },
  mint:   { fill: 'rgba(88, 196, 148, 0.40)',  stroke: '#3ea87b', rgb: [0.35, 0.77, 0.58], label: 'Mint' },
  rose:   { fill: 'rgba(232, 114, 144, 0.40)', stroke: '#d95d7e', rgb: [0.91, 0.45, 0.56], label: 'Rose' },
  sky:    { fill: 'rgba(96, 174, 232, 0.40)',  stroke: '#4794d4', rgb: [0.38, 0.68, 0.91], label: 'Sky' },
  violet: { fill: 'rgba(168, 134, 236, 0.40)', stroke: '#9370db', rgb: [0.66, 0.53, 0.93], label: 'Violet' }
};

/**
 * Converts active DOM text selection within a page container into normalized (0..1) rectangles.
 */
export function captureSelectionGeometry(selection, pageEl) {
  if (!selection || selection.rangeCount === 0 || !pageEl) return null;
  const text = selection.toString().replace(/\s+/g, ' ').trim();
  if (!text) return null;

  const range = selection.getRangeAt(0);
  const pageRect = pageEl.getBoundingClientRect();
  if (pageRect.width < 10 || pageRect.height < 10) return null;

  const rawRects = Array.from(range.getClientRects())
    .filter((r) => r.width > 1.5 && r.height > 2)
    .map((r) => {
      const x1 = Math.max(0, Math.min(1, (r.left - pageRect.left) / pageRect.width));
      const y1 = Math.max(0, Math.min(1, (r.top - pageRect.top) / pageRect.height));
      const x2 = Math.max(0, Math.min(1, (r.right - pageRect.left) / pageRect.width));
      const y2 = Math.max(0, Math.min(1, (r.bottom - pageRect.top) / pageRect.height));
      return {
        x: Number(x1.toFixed(5)),
        y: Number(y1.toFixed(5)),
        width: Number(Math.max(0, x2 - x1).toFixed(5)),
        height: Number(Math.max(0, y2 - y1).toFixed(5))
      };
    })
    .filter((r) => r.width > 0.002 && r.height > 0.002);

  // Merge overlapping/adjacent rectangles on the same horizontal visual line
  const merged = [];
  rawRects.sort((a, b) => (Math.abs(a.y - b.y) < 0.008 ? a.x - b.x : a.y - b.y));
  for (const r of rawRects) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.y - r.y) < Math.max(prev.height, r.height) * 0.45 &&
      r.x <= prev.x + prev.width + 0.015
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

  return {
    text,
    page: Number(pageEl.dataset.page || 1),
    rectangles: merged
  };
}

/**
 * Renders all geometric annotations for a page onto its dedicated SVG overlay.
 * ViewBox is 0..1000 x 0..1000 so normalized (0..1) coordinates map cleanly at ANY zoom!
 */
export function renderAnnotationsOnPage(pageEl, annotations, onAnnotationClick) {
  const svg = pageEl.querySelector('.annotation-svg-layer');
  if (!svg) return;
  svg.innerHTML = '';

  const ns = 'http://www.w3.org/2000/svg';
  const pageNum = Number(pageEl.dataset.page || 1);
  const pageAnns = (annotations || []).filter((a) => Number(a.page) === pageNum);

  for (const ann of pageAnns) {
    const style = COLOR_PALETTE[ann.color] || COLOR_PALETTE.gold;
    const rects = Array.isArray(ann.rectangles) ? ann.rectangles : [];
    const group = document.createElementNS(ns, 'g');
    group.setAttribute('data-ann-id', ann.id);

    for (const r of rects) {
      const x = r.x * 1000;
      const y = r.y * 1000;
      const w = r.width * 1000;
      const h = r.height * 1000;

      if (ann.type === 'underline') {
        const line = document.createElementNS(ns, 'line');
        line.setAttribute('x1', x);
        line.setAttribute('x2', x + w);
        line.setAttribute('y1', y + h);
        line.setAttribute('y2', y + h);
        line.setAttribute('stroke', style.stroke);
        line.setAttribute('stroke-width', '3.2');
        line.setAttribute('class', 'ann-hit');
        group.appendChild(line);

        // Invisible click target box
        const hit = document.createElementNS(ns, 'rect');
        hit.setAttribute('x', x); hit.setAttribute('y', y);
        hit.setAttribute('width', w); hit.setAttribute('height', h);
        hit.setAttribute('fill', 'transparent');
        hit.setAttribute('class', 'ann-hit');
        group.appendChild(hit);
      } else if (ann.type === 'strikethrough') {
        const line = document.createElementNS(ns, 'line');
        line.setAttribute('x1', x);
        line.setAttribute('x2', x + w);
        line.setAttribute('y1', y + h * 0.52);
        line.setAttribute('y2', y + h * 0.52);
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

    // Sticky note indicator dot if a personal note is attached
    if (ann.note && rects.length) {
      const first = rects[0];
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

/**
 * Exports a real PDF file with all geometric highlights/underlines/strikethroughs embedded via pdf-lib.
 */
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
    const style = COLOR_PALETTE[ann.color] || COLOR_PALETTE.gold;
    const color = rgb(style.rgb[0], style.rgb[1], style.rgb[2]);

    for (const r of (ann.rectangles || [])) {
      const x = r.x * pw;
      const w = r.width * pw;
      const h = r.height * ph;
      // Convert top-left normalized Y to PDF bottom-left coordinate system
      const y = ph * (1 - r.y - r.height);

      if (ann.type === 'underline') {
        page.drawLine({
          start: { x, y },
          end: { x: x + w, y },
          thickness: 1.5,
          color
        });
      } else if (ann.type === 'strikethrough') {
        page.drawLine({
          start: { x, y: y + h * 0.5 },
          end: { x: x + w, y: y + h * 0.5 },
          thickness: 1.4,
          color
        });
      } else {
        page.drawRectangle({
          x, y, width: w, height: h,
          color,
          opacity: 0.34
        });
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

/**
 * Generates an editorial high-DPI Quote Card PNG on <canvas> with book & page attribution.
 */
export function renderQuoteCardCanvas(canvas, { text, note = '', bookTitle = '', author = '', page = 1, color = 'gold' }) {
  const W = 1080;
  const H = 1350;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const accent = (COLOR_PALETTE[color] || COLOR_PALETTE.gold).stroke;

  // Background gradient: deep literary indigo
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#182032');
  grad.addColorStop(1, '#0e131e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle decorative parchment frame
  ctx.strokeStyle = 'rgba(217, 155, 38, 0.35)';
  ctx.lineWidth = 3;
  ctx.strokeRect(54, 54, W - 108, H - 108);

  // Top accent bar
  ctx.fillStyle = accent;
  ctx.fillRect(108, 128, 96, 8);

  // Opening typographic quote mark
  ctx.fillStyle = accent;
  ctx.font = 'bold 120px Georgia, serif';
  ctx.fillText('“', 100, 275);

  // Wrap quote text cleanly (works for both Bengali and English!)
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

  // Personal note block if provided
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

  // Bottom attribution block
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
