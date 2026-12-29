/**
 * Interactive PDF Editor Overlay & Flattened Export Engine v3.2.1 for পড়াশোনা
 * - Safe DOM API construction (no raw dataUrl HTML interpolation — Finding #2)
 * - Honest "Cover / Obscure" box tool (never falsely claims confidential redaction — Finding #1)
 * - Respects PDF intrinsic /Rotate metadata on export (Finding #9)
 * - Normalizes non-PNG/JPEG images and surfaces embedding errors cleanly (Finding #11)
 */
import { loadPdfLib } from './vendor-loader.js';
import { COLOR_PALETTE, unrotateRect } from './annotation-engine.js';
import { normalizeImageToDataUrl } from './pdf-studio-tools.js';
import { db, uid, isSafeImageDataUrl, isSafeAudioDataUrl } from './db.js';

export class PdfEditManager {
  constructor() {
    this.undoStack = [];
    this.redoStack = [];
    this.activeTool = null; // null | 'text' | 'image' | 'signature' | 'ink' | 'stamp' | 'cover' | 'audio'
    this.inkColor = '#c85d42';
    this.inkWidth = 3;
    this.pendingStampText = 'APPROVED';
    this.pendingImageDataUrl = null;
    this.pendingSignatureDataUrl = null;
  }

  resetHistory() {
    this.undoStack = [];
    this.redoStack = [];
  }

  pushUndo(action) {
    this.undoStack.push(action);
    this.redoStack = [];
    if (this.undoStack.length > 40) this.undoStack.shift();
  }

  renderEditsOnPage(pageEl, edits, callbacks = {}) {
    const layer = pageEl.querySelector('.editor-overlay-layer');
    if (!layer) return;
    layer.innerHTML = '';

    const pageNum = Number(pageEl.dataset.page || 1);
    const pageEdits = (edits || []).filter((e) => Number(e.page) === pageNum);
    const isEditing = Boolean(this.activeTool);
    layer.classList.toggle('edit-active', isEditing);
    layer.classList.toggle('ink-mode', this.activeTool === 'ink');

    const inkCanvas = document.createElement('canvas');
    inkCanvas.className = 'editor-ink-canvas';
    const rect = pageEl.getBoundingClientRect();
    const cw = Math.max(1, Math.floor(rect.width || parseFloat(pageEl.style.width) || 600));
    const ch = Math.max(1, Math.floor(rect.height || parseFloat(pageEl.style.height) || 800));
    inkCanvas.width = cw;
    inkCanvas.height = ch;
    const ictx = inkCanvas.getContext('2d');

    const drawStroke = (pts, color, width) => {
      if (!pts || pts.length < 2) return;
      ictx.strokeStyle = color || '#c85d42';
      ictx.lineWidth = width || 3;
      ictx.lineCap = 'round';
      ictx.lineJoin = 'round';
      ictx.beginPath();
      ictx.moveTo(pts[0].x * cw, pts[0].y * ch);
      for (let i = 1; i < pts.length; i++) ictx.lineTo(pts[i].x * cw, pts[i].y * ch);
      ictx.stroke();
    };

    for (const ed of pageEdits) {
      if (ed.kind === 'ink' && Array.isArray(ed.points)) drawStroke(ed.points, ed.color, ed.strokeWidth);
    }
    layer.appendChild(inkCanvas);

    if (this.activeTool === 'ink') {
      let drawing = false;
      let pts = [];
      inkCanvas.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        drawing = true;
        const r = inkCanvas.getBoundingClientRect();
        pts = [{ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }];
        inkCanvas.setPointerCapture(e.pointerId);
      });
      inkCanvas.addEventListener('pointermove', (e) => {
        if (!drawing) return;
        const r = inkCanvas.getBoundingClientRect();
        const pt = {
          x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
          y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
        };
        pts.push(pt);
        drawStroke(pts.slice(-2), this.inkColor, this.inkWidth);
      });
      inkCanvas.addEventListener('pointerup', async () => {
        if (!drawing) return;
        drawing = false;
        if (pts.length >= 2 && typeof callbacks.onCreateEdit === 'function') {
          await callbacks.onCreateEdit({
            page: pageNum,
            kind: 'ink',
            points: pts,
            color: this.inkColor,
            strokeWidth: this.inkWidth
          });
        }
      });
    }

    for (const ed of pageEdits) {
      if (ed.kind === 'ink') continue;
      const item = document.createElement('div');
      item.className = 'editor-item';
      item.dataset.editId = String(ed.id);
      item.style.left = `${(ed.x || 0.1) * 100}%`;
      item.style.top = `${(ed.y || 0.1) * 100}%`;

      if (ed.kind === 'text') {
        item.classList.add('editor-item-text');
        item.style.fontSize = `${ed.fontSize || 15}px`;
        item.style.color = ed.color || '#141923';
        item.textContent = ed.text || '';
      } else if (ed.kind === 'stamp') {
        item.classList.add('editor-item-stamp');
        item.style.color = ed.color || '#c83e37';
        item.style.borderColor = ed.color || '#c83e37';
        item.textContent = ed.text || 'APPROVED';
      } else if (ed.kind === 'cover' || ed.kind === 'redaction') {
        item.classList.add('editor-item-redaction');
        item.title = 'Visual cover box (not secure redaction)';
        item.style.width = `${(ed.width || 0.28) * 100}%`;
        item.style.height = `${(ed.height || 0.05) * 100}%`;
      } else if (ed.kind === 'image' || ed.kind === 'signature') {
        item.classList.add('editor-item-img');
        item.style.width = `${(ed.width || 0.28) * 100}%`;
        item.style.height = `${(ed.height || 0.12) * 100}%`;
        if (isSafeImageDataUrl(ed.dataUrl)) {
          const imgEl = document.createElement('img');
          imgEl.src = ed.dataUrl;
          imgEl.alt = ed.kind;
          item.appendChild(imgEl);
        }
      } else if (ed.kind === 'audio') {
        item.classList.add('editor-item-audio');
        const iconSpan = document.createElement('span');
        iconSpan.textContent = '🎙';
        const labelSpan = document.createElement('span');
        labelSpan.textContent = ed.label || 'Voice Note';
        item.append(iconSpan, labelSpan);
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          if (isSafeAudioDataUrl(ed.dataUrl)) {
            const audio = new Audio(ed.dataUrl);
            audio.play().catch(() => {});
          }
        });
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'editor-del-chip';
      delBtn.title = 'Delete item';
      delBtn.textContent = '×';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof callbacks.onDeleteEdit === 'function') callbacks.onDeleteEdit(ed);
      });
      item.appendChild(delBtn);

      let dragging = false;
      let startX = 0, startY = 0, origX = ed.x || 0.1, origY = ed.y || 0.1;
      item.addEventListener('pointerdown', (e) => {
        if (e.target === delBtn) return;
        e.stopPropagation();
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        origX = ed.x || 0.1;
        origY = ed.y || 0.1;
        item.classList.add('selected');
        item.setPointerCapture(e.pointerId);
      });
      item.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const r = layer.getBoundingClientRect();
        const nx = Math.max(0, Math.min(0.92, origX + (e.clientX - startX) / r.width));
        const ny = Math.max(0, Math.min(0.95, origY + (e.clientY - startY) / r.height));
        item.style.left = `${nx * 100}%`;
        item.style.top = `${ny * 100}%`;
        ed.x = Number(nx.toFixed(4));
        ed.y = Number(ny.toFixed(4));
      });
      item.addEventListener('pointerup', () => {
        if (!dragging) return;
        dragging = false;
        if (typeof callbacks.onUpdateEdit === 'function') callbacks.onUpdateEdit(ed);
      });

      layer.appendChild(item);
    }

    if (isEditing && this.activeTool !== 'ink') {
      layer.addEventListener('click', (e) => {
        if (e.target !== layer) return;
        e.stopPropagation();
        const r = layer.getBoundingClientRect();
        const x = Number(Math.max(0.02, Math.min(0.85, (e.clientX - r.left) / r.width)).toFixed(4));
        const y = Number(Math.max(0.02, Math.min(0.90, (e.clientY - r.top) / r.height)).toFixed(4));
        if (typeof callbacks.onTapPlace === 'function') {
          callbacks.onTapPlace({ page: pageNum, x, y, tool: this.activeTool });
        }
      });
    }
  }
}

export function hexToRgbNorm(hex = '#141923') {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full, 16) || 0;
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
}

function unrotatePoint(pt, intrinsicRot) {
  const r = unrotateRect({ x: pt.x, y: pt.y, width: 0, height: 0 }, intrinsicRot);
  return { x: r.x, y: r.y };
}

/**
 * Exports a PDF with geometric highlights, editor items (text, images, signatures,
 * ink drawings, stamps, visual cover boxes), and metadata — respecting intrinsic PDF /Rotate!
 */
export async function exportFullEditedPdf(rawPdfBuffer, { annotations = [], edits = [], metadata = null, filename = 'edited.pdf' }) {
  const PDFLib = await loadPdfLib();
  const { PDFDocument, rgb, StandardFonts } = PDFLib;
  const pdfDoc = await PDFDocument.load(rawPdfBuffer);
  const pages = pdfDoc.getPages();
  const helvetica = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  if (metadata) {
    if (metadata.title) pdfDoc.setTitle(metadata.title);
    if (metadata.author) pdfDoc.setAuthor(metadata.author);
    if (metadata.subject) pdfDoc.setSubject(metadata.subject);
    if (metadata.keywords) pdfDoc.setKeywords(String(metadata.keywords).split(',').map((s) => s.trim()).filter(Boolean));
  }

  const warnings = [];

  for (const ann of annotations) {
    const pageIdx = Number(ann.page) - 1;
    if (pageIdx < 0 || pageIdx >= pages.length) continue;
    const page = pages[pageIdx];
    const { width: pw, height: ph } = page.getSize();
    const intrinsicRot = (((page.getRotation()?.angle || 0) % 360) + 360) % 360;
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

  for (const ed of edits) {
    const pageIdx = Number(ed.page) - 1;
    if (pageIdx < 0 || pageIdx >= pages.length) continue;
    const page = pages[pageIdx];
    const { width: pw, height: ph } = page.getSize();
    const intrinsicRot = (((page.getRotation()?.angle || 0) % 360) + 360) % 360;

    if (ed.kind === 'cover' || ed.kind === 'redaction') {
      const r = unrotateRect({ x: ed.x || 0, y: ed.y || 0, width: ed.width || 0.25, height: ed.height || 0.05 }, intrinsicRot);
      page.drawRectangle({
        x: r.x * pw,
        y: ph * (1 - r.y - r.height),
        width: r.width * pw,
        height: r.height * ph,
        color: rgb(0, 0, 0),
        opacity: 1
      });
    } else if (ed.kind === 'text' || ed.kind === 'stamp') {
      const textStr = String(ed.text || '');
      const isAscii = /^[\x20-\x7E\n]*$/.test(textStr);
      if (isAscii && ed.kind === 'text' && intrinsicRot === 0) {
        const [r, g, b] = hexToRgbNorm(ed.color || '#141923');
        const fs = Math.max(9, Math.min(48, Number(ed.fontSize) || 14));
        page.drawText(textStr, {
          x: (ed.x || 0.1) * pw,
          y: ph * (1 - (ed.y || 0.1)) - fs,
          size: fs,
          font: helvetica,
          color: rgb(r, g, b)
        });
      } else {
        const c = document.createElement('canvas');
        const fontSize = (Number(ed.fontSize) || 18) * 2;
        const ctx = c.getContext('2d');
        ctx.font = `bold ${fontSize}px "Noto Sans Bengali", sans-serif`;
        const metrics = ctx.measureText(textStr);
        c.width = Math.max(120, Math.ceil(metrics.width + 44));
        c.height = Math.max(60, Math.ceil(fontSize * 1.8));
        ctx.font = `bold ${fontSize}px "Noto Sans Bengali", sans-serif`;
        if (ed.kind === 'stamp') {
          ctx.strokeStyle = ed.color || '#c83e37';
          ctx.lineWidth = 5;
          ctx.strokeRect(4, 4, c.width - 8, c.height - 8);
        }
        ctx.fillStyle = ed.color || (ed.kind === 'stamp' ? '#c83e37' : '#141923');
        ctx.fillText(textStr, 20, fontSize * 1.25);
        const pngBytes = await (await fetch(c.toDataURL('image/png'))).arrayBuffer();
        const pngImg = await pdfDoc.embedPng(pngBytes);
        const normW = Math.min(0.6, (c.width * 0.45) / pw);
        const normH = (normW * pw * (c.height / c.width)) / ph;
        const r = unrotateRect({ x: ed.x || 0.1, y: ed.y || 0.1, width: normW, height: normH }, intrinsicRot);
        page.drawImage(pngImg, {
          x: r.x * pw,
          y: ph * (1 - r.y - r.height),
          width: r.width * pw,
          height: r.height * ph
        });
      }
    } else if ((ed.kind === 'image' || ed.kind === 'signature') && ed.dataUrl) {
      try {
        let safeUrl = ed.dataUrl;
        if (!/^data:image\/(png|jpeg|jpg);base64,/i.test(safeUrl)) {
          const norm = await normalizeImageToDataUrl(safeUrl, { maxDim: 1600, preferPng: true });
          safeUrl = norm.dataUrl;
        }
        const imgBytes = await (await fetch(safeUrl)).arrayBuffer();
        const embedded = /^data:image\/jpeg|data:image\/jpg/i.test(safeUrl)
          ? await pdfDoc.embedJpg(imgBytes)
          : await pdfDoc.embedPng(imgBytes);
        const r = unrotateRect({ x: ed.x || 0.1, y: ed.y || 0.1, width: ed.width || 0.28, height: ed.height || 0.12 }, intrinsicRot);
        page.drawImage(embedded, {
          x: r.x * pw,
          y: ph * (1 - r.y - r.height),
          width: r.width * pw,
          height: r.height * ph
        });
      } catch (imgErr) {
        warnings.push(`Image on page ${ed.page} failed to embed (${imgErr.message})`);
      }
    } else if (ed.kind === 'ink' && Array.isArray(ed.points) && ed.points.length >= 2) {
      const [r, g, b] = hexToRgbNorm(ed.color || '#c85d42');
      for (let i = 1; i < ed.points.length; i++) {
        const p0 = unrotatePoint(ed.points[i - 1], intrinsicRot);
        const p1 = unrotatePoint(ed.points[i], intrinsicRot);
        page.drawLine({
          start: { x: p0.x * pw, y: ph * (1 - p0.y) },
          end: { x: p1.x * pw, y: ph * (1 - p1.y) },
          thickness: Math.max(1, (ed.strokeWidth || 3) * 0.65),
          color: rgb(r, g, b)
        });
      }
    }
  }

  const bytes = await pdfDoc.save();
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { bytes, warnings };
}

export async function saveReusableSignature(dataUrl, label = 'My Signature') {
  if (!isSafeImageDataUrl(dataUrl)) throw new Error('Invalid signature image data.');
  const rec = { id: uid('sig'), label, dataUrl, createdAt: Date.now() };
  await db.put('signatures', rec);
  return rec;
}
