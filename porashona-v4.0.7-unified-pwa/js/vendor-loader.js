/**
 * Vendor Loader for পড়াশোনা (v4.0.2)
 * Priority 1: Locally bundled /vendor/* files resolved relative to this module (../vendor/*).
 * Priority 2: Pinned CDN mirrors, immediately cached into Service Worker Cache Storage.
 */
const resolveLocalVendor = (filename) => new URL(`../vendor/${filename}`, import.meta.url).href;

const VENDOR_MAP = {
  pdfjs: {
    local: resolveLocalVendor('pdf.min.mjs'),
    workerLocal: resolveLocalVendor('pdf.worker.min.mjs'),
    cdn: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
    workerCdn: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs'
  },
  pdflib: {
    local: resolveLocalVendor('pdf-lib.min.js'),
    cdn: 'https://cdn.jsdelivr.net/npm/@cantoo/pdf-lib@2.11.1/dist/pdf-lib.min.js'
  },
  jszip: {
    local: resolveLocalVendor('jszip.min.js'),
    cdn: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js'
  },
  tesseract: {
    local: resolveLocalVendor('tesseract.min.js'),
    cdn: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'
  }
};

let pdfjsCache = null;
const scriptPromises = new Map();

async function assetExistsLocally(url) {
  // Check Cache Storage first so offline detection works without a network HEAD request
  try {
    if ('caches' in window) {
      const cached = await caches.match(url);
      if (cached && cached.ok) return true;
    }
  } catch {}

  try {
    const res = await fetch(url, { method: 'HEAD' });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || contentType.includes('text/html')) return false;
    return Number(res.headers.get('content-length') || 100) > 50;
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
  const [hasLocalMod, hasLocalWorker] = await Promise.all([
    assetExistsLocally(VENDOR_MAP.pdfjs.local),
    assetExistsLocally(VENDOR_MAP.pdfjs.workerLocal)
  ]);
  const useLocal = hasLocalMod && hasLocalWorker;
  const moduleUrl = useLocal ? VENDOR_MAP.pdfjs.local : VENDOR_MAP.pdfjs.cdn;
  const workerUrl = useLocal ? VENDOR_MAP.pdfjs.workerLocal : VENDOR_MAP.pdfjs.workerCdn;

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
  if (typeof window === 'undefined') return null;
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
    urls.push(hasLocal ? entry.local : entry.cdn);
    if (entry.workerLocal) {
      const hasLocalWorker = await assetExistsLocally(entry.workerLocal);
      urls.push(hasLocalWorker ? entry.workerLocal : entry.workerCdn);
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
