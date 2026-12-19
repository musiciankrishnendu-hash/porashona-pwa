/**
 * PDF Studio Tools v3.0 for পড়াশোনা
 * - Camera & Photo Scanner -> HD Enhanced Multi-Page PDF
 * - Create Blank PDF & Convert Text / Markdown / HTML / Images -> PDF
 * - Convert PDF -> Plain Text (.txt) or Clean HTML (.html)
 * - Combine / Merge Multiple PDFs into a New PDF
 * - Reorganize PDF Pages (Add blank, Rotate 90°, Delete, Reorder)
 * - Enhanced Page Extraction (Extract selected pages + Flatten Annotations + Auto-Open)
 * - Interactive AcroForm Filler
 */
import { loadPdfLib } from './vendor-loader.js';
import { COLOR_PALETTE } from './annotation-engine.js';

/**
 * Enhances a captured image canvas for crisp document scanning (B&W HD / Crisp Color / Original).
 */
export function enhanceScanCanvas(sourceCanvas, mode = 'bw') {
  const out = document.createElement('canvas');
  out.width = sourceCanvas.width;
  out.height = sourceCanvas.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(sourceCanvas, 0, 0);

  if (mode === 'original') return out;

  const imgData = ctx.getImageData(0, 0, out.width, out.height);
  const d = imgData.data;

  if (mode === 'bw') {
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      // High-contrast document threshold curve
      const v = lum > 165 ? 255 : lum < 85 ? 22 : Math.round((lum - 85) * (233 / 80) + 22);
      d[i] = d[i + 1] = d[i + 2] = v;
    }
  } else if (mode === 'crisp') {
    const contrast = 1.28;
    const intercept = 128 * (1 - contrast) + 12;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = Math.max(0, Math.min(255, d[i] * contrast + intercept));
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] * contrast + intercept));
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] * contrast + intercept));
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return out;
}

/**
 * Compiles an array of JPEG/PNG dataUrls into a crisp multi-page PDF ArrayBuffer.
 */
export async function buildPdfFromImageDataUrls(dataUrls, title = 'Scanned Document') {
  const PDFLib = await loadPdfLib();
  const { PDFDocument } = PDFLib;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(title);
  pdfDoc.setCreator('পড়াশোনা Scanner Studio');

  for (const dataUrl of dataUrls) {
    const bytes = await (await fetch(dataUrl)).arrayBuffer();
    const img = dataUrl.startsWith('data:image/png')
      ? await pdfDoc.embedPng(bytes)
      : await pdfDoc.embedJpg(bytes);
    // Fit cleanly on A4 (595 x 842 pt) preserving orientation
    const isLandscape = img.width > img.height;
    const pw = isLandscape ? 842 : 595;
    const ph = isLandscape ? 595 : 842;
    const page = pdfDoc.addPage([pw, ph]);
    const scale = Math.min((pw - 24) / img.width, (ph - 24) / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    page.drawImage(img, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
  }

  const outBytes = await pdfDoc.save();
  return outBytes.buffer.slice(outBytes.byteOffset, outBytes.byteOffset + outBytes.byteLength);
}

/**
 * Creates a blank/lined/grid PDF from scratch.
 */
export async function createBlankPdf({ pageCount = 4, size = 'A4', template = 'lined', title = 'Untitled Notebook' }) {
  const PDFLib = await loadPdfLib();
  const { PDFDocument, rgb } = PDFLib;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(title);

  const dims = size === 'Letter' ? [612, 792] : [595, 842];
  const count = Math.max(1, Math.min(50, Number(pageCount) || 4));
  for (let i = 0; i < count; i++) {
    const page = pdfDoc.addPage(dims);
    const [w, h] = dims;
    if (template === 'lined') {
      for (let y = h - 72; y > 54; y -= 24) {
        page.drawLine({ start: { x: 48, y }, end: { x: w - 48, y }, thickness: 0.6, color: rgb(0.82, 0.85, 0.9) });
      }
      page.drawLine({ start: { x: 76, y: 48 }, end: { x: 76, y: h - 48 }, thickness: 0.8, color: rgb(0.9, 0.72, 0.72) });
    } else if (template === 'grid') {
      for (let y = 48; y <= h - 48; y += 22) {
        page.drawLine({ start: { x: 48, y }, end: { x: w - 48, y }, thickness: 0.4, color: rgb(0.85, 0.87, 0.9) });
      }
      for (let x = 48; x <= w - 48; x += 22) {
        page.drawLine({ start: { x, y: 48 }, end: { x, y: h - 48 }, thickness: 0.4, color: rgb(0.85, 0.87, 0.9) });
      }
    }
  }
  const bytes = await pdfDoc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/**
 * Converts Bengali/English Text, Markdown, or stripped HTML into a crisp multi-page PDF
 * by rendering clean typographic pages on high-DPI canvas (ensuring 100% Bengali Unicode support!).
 */
export async function convertTextToPdf(rawText, title = 'Converted Document') {
  const cleanText = String(rawText || '').replace(/<[^>]+>/g, ' ').replace(/\r\n/g, '\n').trim() || 'Empty document';
  const pageImages = [];
  const W = 1240;
  const H = 1754;
  const margin = 104;
  const maxWidth = W - margin * 2;
  const lineH = 44;

  const makePageCanvas = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fbf8f1';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#1d222b';
    ctx.font = '28px "Noto Serif Bengali", Georgia, serif';
    return { c, ctx };
  };

  let { c, ctx } = makePageCanvas();
  let y = margin + 40;

  // Title header on page 1
  ctx.font = 'bold 40px "Noto Serif Bengali", Georgia, serif';
  ctx.fillText(title.slice(0, 48), margin, y);
  y += 28;
  ctx.strokeStyle = '#d99b26';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(margin, y); ctx.lineTo(W - margin, y); ctx.stroke();
  y += 56;
  ctx.font = '28px "Noto Serif Bengali", Georgia, serif';

  const paragraphs = cleanText.split('\n');
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) {
      y += lineH * 0.6;
      continue;
    }
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        if (y > H - margin) {
          pageImages.push(c.toDataURL('image/jpeg', 0.84));
          ({ c, ctx } = makePageCanvas());
          y = margin + 30;
        }
        ctx.fillText(line, margin, y);
        y += lineH;
        line = word;
      } else {
        line = test;
      }
    }
    if (line) {
      if (y > H - margin) {
        pageImages.push(c.toDataURL('image/jpeg', 0.84));
        ({ c, ctx } = makePageCanvas());
        y = margin + 30;
      }
      ctx.fillText(line, margin, y);
      y += lineH * 1.25;
    }
  }
  pageImages.push(c.toDataURL('image/jpeg', 0.84));
  return await buildPdfFromImageDataUrls(pageImages, title);
}

/**
 * Merges 2+ PDF ArrayBuffers into a single combined PDF ArrayBuffer.
 */
export async function mergePdfBuffers(buffers, title = 'Merged Document') {
  const PDFLib = await loadPdfLib();
  const { PDFDocument } = PDFLib;
  const merged = await PDFDocument.create();
  merged.setTitle(title);

  for (const buf of buffers) {
    const src = await PDFDocument.load(buf);
    const copied = await merged.copyPages(src, src.getPageIndices());
    for (const p of copied) merged.addPage(p);
  }
  const out = await merged.save();
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}

/**
 * Reorganizes a PDF according to an explicit page plan:
 * plan = [{ sourceIndex: 0 (or -1 for blank), extraRotate: 0|90|180|270 }, ...]
 */
export async function rebuildPdfWithPagePlan(rawBuffer, plan) {
  const PDFLib = await loadPdfLib();
  const { PDFDocument, degrees } = PDFLib;
  const src = await PDFDocument.load(rawBuffer);
  const out = await PDFDocument.create();

  for (const step of plan) {
    if (step.sourceIndex === -1) {
      out.addPage([595, 842]);
    } else {
      const [copied] = await out.copyPages(src, [step.sourceIndex]);
      if (step.extraRotate) {
        const cur = copied.getRotation().angle || 0;
        copied.setRotation(degrees((cur + step.extraRotate) % 360));
      }
      out.addPage(copied);
    }
  }
  const bytes = await out.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/**
 * Enhanced Page Extraction: Extracts selected 1-based page numbers into a new PDF,
 * optionally flattening geometric annotations onto the extracted pages!
 */
export async function extractPagesToNewPdf(rawBuffer, selectedPages1Based, { flattenAnnotations = true, annotations = [], title = 'Extracted Pages' } = {}) {
  const PDFLib = await loadPdfLib();
  const { PDFDocument, rgb } = PDFLib;
  const src = await PDFDocument.load(rawBuffer);
  const out = await PDFDocument.create();
  out.setTitle(title);

  const uniqueSorted = [...new Set(selectedPages1Based.map(Number).filter((p) => p >= 1 && p <= src.getPageCount()))].sort((a, b) => a - b);
  if (!uniqueSorted.length) throw new Error('No valid pages selected for extraction.');

  const copiedPages = await out.copyPages(src, uniqueSorted.map((p) => p - 1));
  copiedPages.forEach((page, idx) => {
    out.addPage(page);
    if (flattenAnnotations && annotations.length) {
      const origPageNum = uniqueSorted[idx];
      const pageAnns = annotations.filter((a) => Number(a.page) === origPageNum);
      const { width: pw, height: ph } = page.getSize();
      for (const ann of pageAnns) {
        const style = COLOR_PALETTE[ann.color] || COLOR_PALETTE.gold;
        const color = rgb(style.rgb[0], style.rgb[1], style.rgb[2]);
        for (const r of (ann.rectangles || [])) {
          const x = r.x * pw;
          const w = r.width * pw;
          const h = r.height * ph;
          const y = ph * (1 - r.y - r.height);
          page.drawRectangle({ x, y, width: w, height: h, color, opacity: 0.34 });
        }
      }
    }
  });

  const bytes = await out.save();
  return {
    buffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    pageCount: uniqueSorted.length
  };
}

/**
 * Reads interactive AcroForm fields from a PDF using pdf-lib.
 */
export async function inspectPdfFormFields(rawBuffer) {
  const PDFLib = await loadPdfLib();
  const { PDFDocument } = PDFLib;
  const pdfDoc = await PDFDocument.load(rawBuffer);
  const form = pdfDoc.getForm();
  const fields = form.getFields();
  return fields.map((f) => {
    const typeName = f.constructor.name;
    let value = '';
    let options = [];
    try {
      if (typeName === 'PDFTextField') value = f.getText() || '';
      else if (typeName === 'PDFCheckBox') value = f.isChecked();
      else if (typeName === 'PDFDropdown' || typeName === 'PDFOptionList') {
        options = f.getOptions() || [];
        value = (f.getSelected() || [])[0] || '';
      } else if (typeName === 'PDFRadioGroup') {
        options = f.getOptions() || [];
        value = f.getSelected() || '';
      }
    } catch {}
    return { name: f.getName(), type: typeName, value, options };
  });
}

/**
 * Saves filled AcroForm values back into a PDF ArrayBuffer.
 */
export async function saveFilledPdfForm(rawBuffer, fieldValues, flatten = false) {
  const PDFLib = await loadPdfLib();
  const { PDFDocument } = PDFLib;
  const pdfDoc = await PDFDocument.load(rawBuffer);
  const form = pdfDoc.getForm();

  for (const [name, val] of Object.entries(fieldValues)) {
    try {
      const f = form.getField(name);
      const t = f.constructor.name;
      if (t === 'PDFTextField') f.setText(String(val ?? ''));
      else if (t === 'PDFCheckBox') { if (val) f.check(); else f.uncheck(); }
      else if (t === 'PDFDropdown' || t === 'PDFRadioGroup') { if (val) f.select(String(val)); }
    } catch {}
  }
  if (flatten) {
    try { form.flatten(); } catch {}
  }
  const bytes = await pdfDoc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/**
 * Exports extracted document pages to plain .txt or clean .html file.
 */
export function downloadConvertedDocument(pagesTextArray, title, format = 'txt') {
  let content = '';
  let mime = 'text/plain;charset=utf-8';
  let ext = 'txt';

  if (format === 'html') {
    ext = 'html';
    mime = 'text/html;charset=utf-8';
    const body = pagesTextArray.map((t, i) =>
      `<section><h2>Page ${i + 1}</h2><p>${t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p></section>`
    ).join('\n');
    content = `<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8"><title>${title}</title><style>body{max-width:760px;margin:32px auto;padding:0 18px;font-family:Georgia,serif;line-height:1.8;background:#fbf8f1;color:#1e232a;}section{margin-bottom:36px;padding-bottom:18px;border-bottom:1px solid #ddd;}</style></head><body><h1>${title}</h1>${body}</body></html>`;
  } else {
    content = pagesTextArray.map((t, i) => `--- Page ${i + 1} ---\n${t}`).join('\n\n');
  }

  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${title.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 48)}.${ext}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
