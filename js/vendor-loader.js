/**
 * Vendor Loader for পড়াশোনা
 * Priority 1: Locally bundled ./vendor/* files (created automatically by Vercel/Netlify build or `npm run build`).
 * Priority 2: Pinned CDN mirrors, immediately cached into Service Worker Cache Storage for 100% offline reuse.
 */
const VENDOR_MAP = {
  pdfjs: {
    local: './vendor/pdf.min.mjs',
    workerLocal: './vendor/pdf.worker.min.mjs',
    cdn: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
    workerCdn: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs'
  },
  pdflib: {
    local: './vendor/pdf-lib.min.js',
    cdn: 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js'
  },
  jszip: {
    local: './vendor/jszip.min.js',
    cdn: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js'
  },
  tesseract: {
    local: './vendor/tesseract.min.js',
    cdn: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'
  }
};

let pdfjsCache = null;
const scriptPromises = new Map();

async function assetExistsLocally(url) {
  try {
    const res = await fetch(url, { method: 'HEAD' });
    return res.ok && Number(res.headers.get('content-length') || 100) > 50;
  } catch {
    return false;
  }
}

function loadClassicScript(src) {
  if (scriptPromises.has(src)) return scriptPromises.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.onload = () => resolve(true);
    s.onerror = () => {
      scriptPromises.delete(src);
      reject(new Error(`Failed to load ${src}`));
    };
    document.head.appendChild(s);
  });
  scriptPromises.set(src, p);
  return p;
}

export async function loadPdfJs() {
  if (pdfjsCache) return pdfjsCache;
  const hasLocal = await assetExistsLocally(VENDOR_MAP.pdfjs.local);
  const moduleUrl = hasLocal ? VENDOR_MAP.pdfjs.local : VENDOR_MAP.pdfjs.cdn;
  const workerUrl = hasLocal ? VENDOR_MAP.pdfjs.workerLocal : VENDOR_MAP.pdfjs.workerCdn;

  const pdfjs = await import(/* @vite-ignore */ moduleUrl);
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  pdfjsCache = pdfjs;
  return pdfjs;
}

export async function loadPdfLib() {
  if (window.PDFLib) return window.PDFLib;
  const hasLocal = await assetExistsLocally(VENDOR_MAP.pdflib.local);
  await loadClassicScript(hasLocal ? VENDOR_MAP.pdflib.local : VENDOR_MAP.pdflib.cdn);
  return window.PDFLib;
}

export async function loadJsZip() {
  if (window.JSZip) return window.JSZip;
  try {
    const hasLocal = await assetExistsLocally(VENDOR_MAP.jszip.local);
    await loadClassicScript(hasLocal ? VENDOR_MAP.jszip.local : VENDOR_MAP.jszip.cdn);
    return window.JSZip || null;
  } catch {
    return null; // zip-engine.js has a built-in zero-dependency native fallback
  }
}

export async function loadTesseract() {
  if (window.Tesseract) return window.Tesseract;
  const hasLocal = await assetExistsLocally(VENDOR_MAP.tesseract.local);
  await loadClassicScript(hasLocal ? VENDOR_MAP.tesseract.local : VENDOR_MAP.tesseract.cdn);
  return window.Tesseract;
}

export async function precacheOfflineEngines() {
  const urls = [];
  for (const key of ['pdfjs', 'pdflib', 'jszip']) {
    const entry = VENDOR_MAP[key];
    const hasLocal = await assetExistsLocally(entry.local);
    urls.push(hasLocal ? new URL(entry.local, location.href).href : entry.cdn);
    if (entry.workerLocal) {
      const hasLocalWorker = await assetExistsLocally(entry.workerLocal);
      urls.push(hasLocalWorker ? new URL(entry.workerLocal, location.href).href : entry.workerCdn);
    }
  }

  if (navigator.serviceWorker && navigator.serviceWorker.controller) {
    return new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => resolve(e.data);
      navigator.serviceWorker.controller.postMessage({ type: 'CACHE_URLS', urls }, [ch.port2]);
    });
  }
  return { ok: false, reason: 'Service Worker not active yet. Reload once over HTTPS or localhost.' };
}

export async function getVendorStatus() {
  const [localPdf, localPdfWorker, localPdfLib, localZip] = await Promise.all([
    assetExistsLocally(VENDOR_MAP.pdfjs.local),
    assetExistsLocally(VENDOR_MAP.pdfjs.workerLocal),
    assetExistsLocally(VENDOR_MAP.pdflib.local),
    assetExistsLocally(VENDOR_MAP.jszip.local)
  ]);
  let cache = null;
  if (navigator.serviceWorker?.controller) {
    cache = await new Promise((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(null), 1200);
      channel.port1.onmessage = (event) => { clearTimeout(timer); resolve(event.data || null); };
      navigator.serviceWorker.controller.postMessage({ type: 'GET_CACHE_STATUS' }, [channel.port2]);
    });
  }
  return {
    localPdf, localPdfWorker, localPdfLib, localZip,
    cachedPdf: Boolean(cache?.localPdfReady),
    cachedPdfWorker: Boolean(cache?.localPdfWorkerReady),
    cachedPdfLib: Boolean(cache?.localPdfLibReady),
    cachedZip: Boolean(cache?.localJsZipReady),
    cache
  };
}
