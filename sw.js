/* পড়াশোনা (Porashona) Service Worker v2.1.2
 * Precaches full local app shell + optional bundled /vendor/ libraries
 * Caches the app shell and explicitly reports whether local PDF engines are present.
 * Runtime CDN fallbacks require a connection and are not represented as offline-ready.
 */
const SHELL_CACHE = 'porashona-shell-v2.1.2';
const VENDOR_CACHE = 'porashona-vendor-v2.1.2';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon.svg',
  './css/tokens.css',
  './css/layout.css',
  './css/reader.css',
  './css/components.css',
  './js/icons.js',
  './js/db.js',
  './js/vendor-loader.js',
  './js/zip-engine.js',
  './js/demo-content.js',
  './js/pdf-engine.js',
  './js/annotation-engine.js',
  './js/search-engine.js',
  './js/tts-engine.js',
  './js/vocab-engine.js',
  './js/backup-engine.js',
  './js/stats-engine.js',
  './js/app.js'
];

const OPTIONAL_LOCAL_VENDORS = [
  './vendor/pdf.min.mjs',
  './vendor/pdf.worker.min.mjs',
  './vendor/pdf-lib.min.js',
  './vendor/jszip.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    await shell.addAll(APP_SHELL);

    // Precache local /vendor/ bundles if present (added by Vercel/Netlify build)
    const vendor = await caches.open(VENDOR_CACHE);
    await Promise.allSettled(
      OPTIONAL_LOCAL_VENDORS.map(async (url) => {
        const res = await fetch(url);
        if (res.ok) await vendor.put(url, res);
      })
    );
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith('porashona-') && k !== SHELL_CACHE && k !== VENDOR_CACHE)
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (data.type === 'CACHE_URLS' && Array.isArray(data.urls)) {
    event.waitUntil((async () => {
      const cache = await caches.open(VENDOR_CACHE);
      const results = [];
      for (const url of data.urls) {
        try {
          const existing = await cache.match(url);
          if (!existing) {
            const res = await fetch(url, { mode: 'cors' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            await cache.put(url, res.clone());
          }
          results.push({ url, ok: true });
        } catch (err) {
          results.push({ url, ok: false, error: err.message });
        }
      }
      if (event.ports && event.ports[0]) {
        event.ports[0].postMessage({ ok: results.every((item) => item.ok), results });
      }
    })());
  } else if (data.type === 'GET_CACHE_STATUS') {
    event.waitUntil((async () => {
      const shell = await caches.open(SHELL_CACHE);
      const vendor = await caches.open(VENDOR_CACHE);
      const shellKeys = await shell.keys();
      const vendorKeys = await vendor.keys();
      const shellChecks = await Promise.all(APP_SHELL.map((path) => shell.match(new URL(path, self.location.href).href)));
      const vendorPaths = vendorKeys.map((r) => new URL(r.url).pathname);
      const hasVendorPath = (suffix) => vendorPaths.some((path) => path.endsWith(suffix));
      const reply = {
        shellCount: shellKeys.length,
        expectedShellCount: APP_SHELL.length,
        vendorCount: vendorKeys.length,
        vendorUrls: vendorKeys.map((r) => r.url),
        shellComplete: shellChecks.every(Boolean),
        requiredVendorUrls: OPTIONAL_LOCAL_VENDORS,
        localPdfReady: hasVendorPath('/vendor/pdf.min.mjs') || hasVendorPath('/build/pdf.min.mjs'),
        localPdfWorkerReady: hasVendorPath('/vendor/pdf.worker.min.mjs') || hasVendorPath('/build/pdf.worker.min.mjs'),
        localPdfLibReady: hasVendorPath('/vendor/pdf-lib.min.js') || hasVendorPath('/dist/pdf-lib.min.js'),
        localJsZipReady: hasVendorPath('/vendor/jszip.min.js') || hasVendorPath('/dist/jszip.min.js')
      };
      if (event.ports && event.ports[0]) {
        event.ports[0].postMessage(reply);
      }
    })());
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method === 'HEAD') {
    const headUrl = new URL(req.url);
    if (headUrl.pathname.includes('/vendor/')) {
      event.respondWith((async () => {
        const cache = await caches.open(VENDOR_CACHE);
        const cached = await cache.match(headUrl.href);
        if (cached) {
          return new Response(null, { status: 200, headers: cached.headers });
        }
        return fetch(req);
      })());
    }
    return;
  }
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never intercept dictionary API or external lookup links
  if (url.hostname.includes('dictionaryapi.dev') || url.hostname.includes('google.com')) {
    return;
  }

  // Vendor assets -> Cache First. CDN fallbacks are cached only after a successful fetch.
  const isVendor =
    url.pathname.includes('/vendor/') ||
    url.hostname.includes('jsdelivr.net') ||
    url.hostname.includes('unpkg.com') ||
    url.hostname.includes('cdnjs.cloudflare.com');

  if (isVendor) {
    event.respondWith((async () => {
      const cache = await caches.open(VENDOR_CACHE);
      const cached = await cache.match(req);
      if (cached) return cached;
      try {
        const fresh = await fetch(req);
        if (fresh && (fresh.ok || fresh.type === 'opaque')) {
          cache.put(req, fresh.clone());
        }
        return fresh;
      } catch (err) {
        return new Response('Offline vendor asset unavailable', { status: 503 });
      }
    })());
    return;
  }

  // Same-origin App Shell -> Cache-first with background refresh, offline fallback to index.html
  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) {
        // Revalidate in background
        fetch(req).then((fresh) => {
          if (fresh && fresh.ok) cache.put(req, fresh.clone());
        }).catch(() => {});
        return cached;
      }
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      } catch (err) {
        if (req.mode === 'navigate') {
          return (await cache.match('./index.html')) || new Response('Offline', { status: 503 });
        }
        return new Response('Offline resource unavailable', { status: 503 });
      }
    })());
  }
});
