/**
 * PDF Studio Tools v3.2.1 for পড়াশোনা
 * - Normalizes ANY uploaded image format (WebP, GIF, AVIF, BMP, PNG, JPEG) via canvas + mobile downscale cap (Findings #11, #22)
 * - Camera & Photo Scanner -> HD Enhanced Multi-Page PDF
 * - Create Blank PDF & Convert Text / Markdown / HTML / Images -> PDF
 * - Combine / Merge Multiple PDFs
 * - Reorganize PDF Pages & Enhanced Page Extraction (rotation-aware annotation flattening — Finding #9)
 * - Interactive AcroForm Filler
 */
import { loadPdfLib } from './vendor-loader.js';
import { COLOR_PALETTE, unrotateRect } from './annotation-engine.js';

/**
 * Normalizes any File/Blob/DataURL image (WebP, GIF, BMP, AVIF, PNG, JPEG) into a safe,
 * downscaled PNG or JPEG data URL suitable for storage and pdf-lib embedding.
 */
export async function normalizeImageToDataUrl(source, { maxDim = 1800, preferPng = false, quality = 0.86 } = {}) {
  let bitmap = null;
  let imgEl = null;
  let objectUrl = null;

  try {
    if (typeof source === 'string') {
      const res = await fetch(source);
      const blob = await res.blob();
      if (typeof createImageBitmap === 'function') {
        bitmap = await createImageBitmap(blob);
      } else {
        objectUrl = URL.createObjectURL(blob);
      }
    } else if (source instanceof Blob) {
      if (typeof createImageBitmap === 'function') {
        bitmap = await createImageBitmap(source);
      } else {
        objectUrl = URL.createObjectURL(source);
      }
    } else {
      throw new Error('Unsupported image source');
    }

    let srcW, srcH, drawable;
    if (bitmap) {
      srcW = bitmap.width;
      srcH = bitmap.height;
      drawable = bitmap;
    } else {
      imgEl = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not decode image format.'));
        img.src = objectUrl;
      });
      srcW = imgEl.naturalWidth || imgEl.width;
      srcH = imgEl.naturalHeight || imgEl.height;
      drawable = imgEl;
    }

    if (!srcW || !srcH) throw new Error('Image has invalid dimensions.');
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const outW = Math.max(1, Math.round(srcW * scale));
    const outH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!preferPng) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outW, outH);
    }
    ctx.drawImage(drawable, 0, 0, outW, outH);

    const mime = preferPng ? 'image/png' : 'image/jpeg';
    return {
      dataUrl: canvas.toDataURL(mime, quality),
      width: outW,
      height: outH,
      canvas
    };
  } finally {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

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

export async function buildPdfFromImageDataUrls(dataUrls, title = 'Scanned Document') {
  const PDFLib = await loadPdfLib();
  const { PDFDocument } = PDFLib;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(title);
  pdfDoc.setCreator('পড়াশোনা Scanner Studio');

  for (const rawUrl of dataUrls) {
    let safeUrl = rawUrl;
    if (!/^data:image\/(png|jpeg|jpg);base64,/i.test(safeUrl)) {
      const normalized = await normalizeImageToDataUrl(rawUrl, { maxDim: 1800, preferPng: false });
      safeUrl = normalized.dataUrl;
    }
    const bytes = await (await fetch(safeUrl)).arrayBuffer();
    const img = /^data:image\/png/i.test(safeUrl)
      ? await pdfDoc.embedPng(bytes)
      : await pdfDoc.embedJpg(bytes);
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
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fbf8f1';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#1d222b';
    ctx.font = '28px "Noto Serif Bengali", Georgia, serif';
    return { c, ctx };
  };

  let { c, ctx } = makePageCanvas();
  let y = margin + 40;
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
    if (!words.length) { y += lineH * 0.6; continue; }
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
      const intrinsicRot = (((page.getRotation()?.angle || 0) % 360) + 360) % 360;
      for (const ann of pageAnns) {
        const style = COLOR_PALETTE[ann.color] || COLOR_PALETTE.gold;
        const color = rgb(style.rgb[0], style.rgb[1], style.rgb[2]);
        for (const canonRect of (ann.rectangles || [])) {
          const r = unrotateRect(canonRect, intrinsicRot);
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


/* =========================================================
   PRO PDF TOOLKIT v4.0.0 (Split, Watermark/Bates, Metadata Scrub,
   AES-256 PDF Encrypt, Persistent Crop, Calibrated Measurement)
   ========================================================= */

function hexToRgbNorm(hex) {
  const clean = String(hex || '#dc2626').replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = Number.parseInt(full, 16);
  if (Number.isNaN(num)) return [0.85, 0.15, 0.15];
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
}

export function parsePageRangeSpec(spec, totalPages) {
  const maxPages = Number(totalPages);
  if (!Number.isSafeInteger(maxPages) || maxPages < 1) {
    throw new Error('Document has no valid pages.');
  }
  const result = new Set();
  const parts = String(spec || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error('Enter at least one page number or range (e.g. 1-3, 5).');

  const parseStrictInt = (token) => {
    if (!/^[0-9]+$/.test(token)) return NaN;
    return Number.parseInt(token, 10);
  };

  for (const part of parts) {
    if (part.includes('-')) {
      const segs = part.split('-').map((s) => s.trim());
      if (segs.length !== 2) throw new Error(`Invalid range "${part}".`);
      const a = parseStrictInt(segs[0]);
      const b = parseStrictInt(segs[1]);
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < 1 || a > maxPages || b > maxPages) {
        throw new Error(`Range "${part}" is out of bounds (valid pages: 1..${maxPages}).`);
      }
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      for (let p = lo; p <= hi; p++) result.add(p);
    } else {
      const p = parseStrictInt(part);
      if (!Number.isSafeInteger(p) || p < 1 || p > maxPages) {
        throw new Error(`Page "${part}" is out of bounds (valid pages: 1..${maxPages}).`);
      }
      result.add(p);
    }
  }
  if (!result.size) throw new Error('No valid pages selected.');
  return Array.from(result).sort((a, b) => a - b);
}

export async function splitPdfEveryNPages(rawBuffer, chunkSize) {
  const n = Math.max(1, Number.parseInt(chunkSize, 10) || 1);
  const PDFLib = await loadPdfLib();
  const src = await PDFLib.PDFDocument.load(rawBuffer);
  const total = src.getPageCount();
  const chunks = [];
  for (let start = 0; start < total; start += n) {
    const out = await PDFLib.PDFDocument.create();
    const indices = [];
    for (let i = start; i < Math.min(start + n, total); i++) indices.push(i);
    const copied = await out.copyPages(src, indices);
    for (const pg of copied) out.addPage(pg);
    const bytes = await out.save();
    chunks.push({
      startPage: start + 1,
      endPage: Math.min(start + n, total),
      buffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    });
  }
  return chunks;
}

export async function applyWatermarkAndBates(rawBuffer, opts = {}) {
  const PDFLib = await loadPdfLib();
  const { PDFDocument, StandardFonts, rgb, degrees } = PDFLib;
  const doc = await PDFDocument.load(rawBuffer);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const [r, g, b] = hexToRgbNorm(opts.colorHex || '#dc2626');
  const color = rgb(r, g, b);
  const opacity = Math.max(0.05, Math.min(1, Number(opts.opacity) || 0.25));
  const fontSize = Math.max(10, Math.min(96, Number(opts.fontSize) || 40));
  const position = opts.position || 'diagonal';
  const cleanText = String(opts.text || '').trim().replace(/[^\x20-\x7E]/g, '');
  const batesPrefix = String(opts.batesPrefix || '').trim().replace(/[^\x20-\x7E]/g, '');
  const pages = doc.getPages();

  pages.forEach((page, idx) => {
    const { width, height } = page.getSize();
    if (cleanText) {
      if (position === 'diagonal') {
        page.drawText(cleanText, {
          x: width * 0.16,
          y: height * 0.42,
          size: fontSize,
          font,
          color,
          opacity,
          rotate: degrees(Number(opts.angleDeg) || 40)
        });
      } else if (position === 'header') {
        page.drawText(cleanText, { x: 36, y: height - 28, size: Math.min(14, fontSize), font, color, opacity });
      } else {
        page.drawText(cleanText, { x: 36, y: 18, size: Math.min(14, fontSize), font, color, opacity });
      }
    }
    if (batesPrefix || opts.includePageNumbers) {
      const stamp = batesPrefix
        ? `${batesPrefix}-${String(idx + 1).padStart(4, '0')}`
        : `Page ${idx + 1} / ${pages.length}`;
      page.drawText(stamp, {
        x: Math.max(24, width - 128),
        y: 18,
        size: 10,
        font,
        color: rgb(0.28, 0.34, 0.42),
        opacity: 0.88
      });
    }
  });

  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

export async function inspectPdfMetadata(rawBuffer) {
  const PDFLib = await loadPdfLib();
  const doc = await PDFLib.PDFDocument.load(rawBuffer);
  return {
    title: doc.getTitle() || '',
    author: doc.getAuthor() || '',
    subject: doc.getSubject() || '',
    keywords: doc.getKeywords() || '',
    creator: doc.getCreator() || '',
    producer: doc.getProducer() || '',
    pageCount: doc.getPageCount()
  };
}

export async function updateOrScrubPdfMetadata(rawBuffer, info = {}, scrubAll = false) {
  const PDFLib = await loadPdfLib();
  const doc = await PDFLib.PDFDocument.load(rawBuffer);
  if (scrubAll) {
    doc.setTitle('');
    doc.setAuthor('');
    doc.setSubject('');
    doc.setKeywords([]);
    doc.setCreator('');
    doc.setProducer('');
  } else {
    if (info.title !== undefined) doc.setTitle(String(info.title));
    if (info.author !== undefined) doc.setAuthor(String(info.author));
    if (info.subject !== undefined) doc.setSubject(String(info.subject));
    if (info.keywords !== undefined) {
      doc.setKeywords(String(info.keywords).split(',').map((k) => k.trim()).filter(Boolean));
    }
    if (info.creator !== undefined) doc.setCreator(String(info.creator));
    if (info.producer !== undefined) doc.setProducer(String(info.producer));
  }
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

export async function encryptPdfWithPassword(rawBuffer, opts = {}) {
  const userPassword = String(opts.userPassword || '');
  const ownerPassword = String(opts.ownerPassword || userPassword);
  if (!userPassword && !ownerPassword) {
    throw new Error('Provide a user or owner password to encrypt this PDF.');
  }
  const PDFLib = await loadPdfLib();
  const doc = await PDFLib.PDFDocument.load(rawBuffer);
  if (typeof doc.encrypt !== 'function') {
    throw new Error('AES-256 PDF encryption requires @cantoo/pdf-lib (run npm run build to refresh vendor bundle).');
  }
  doc.encrypt({
    userPassword: userPassword || undefined,
    ownerPassword,
    permissions: {
      printing: opts.allowPrint !== false ? 'highResolution' : false,
      copying: Boolean(opts.allowCopy),
      modifying: Boolean(opts.allowModify),
      annotating: opts.allowAnnotate !== false,
      fillingForms: opts.allowAnnotate !== false,
      contentAccessibility: true,
      documentAssembly: Boolean(opts.allowModify)
    }
  });
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

export async function cropPdfMarginsAllPages(rawBuffer, marginPt = 24) {
  const m = Number(marginPt);
  if (!Number.isFinite(m) || m <= 0 || m > 180) {
    throw new Error('Margin must be between 1 and 180 points.');
  }
  const PDFLib = await loadPdfLib();
  const doc = await PDFLib.PDFDocument.load(rawBuffer);
  const pages = doc.getPages();
  pages.forEach((page, idx) => {
    const { width, height } = page.getSize();
    const maxSafeMargin = Math.floor((Math.min(width, height) - 72) / 2);
    if (maxSafeMargin <= 0 || m > maxSafeMargin) {
      throw new Error(`Margin ${m}pt is too large for Page ${idx + 1} (${Math.round(width)}×${Math.round(height)}pt; max ${Math.max(0, maxSafeMargin)}pt).`);
    }
    page.setCropBox(m, m, width - m * 2, height - m * 2);
  });
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

const PT_UNIT_FACTOR = { pt: 1, in: 1 / 72, cm: 2.54 / 72, mm: 25.4 / 72 };
export function computeCalibratedDistance(p1, p2, pageWidthPt = 595.28, pageHeightPt = 841.89, unit = 'mm') {
  const dx = (p2.x - p1.x) * pageWidthPt;
  const dy = (p2.y - p1.y) * pageHeightPt;
  const distPt = Math.hypot(dx, dy);
  const factor = PT_UNIT_FACTOR[unit] || PT_UNIT_FACTOR.mm;
  return `${(distPt * factor).toFixed(1)} ${unit}`;
}
