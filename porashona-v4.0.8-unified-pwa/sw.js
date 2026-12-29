/* পড়াশোনা (Porashona) Service Worker v4.0.8
 * - Precaches full local app shell + optional bundled /vendor/ libraries
 * - Handles Android Web Share Target (POST /share-target) so users can Share PDFs directly into পড়াশোনা
 * - Preserves unrelated origin caches, supports offline HEAD for /vendor/, and reports accurate offline readiness
 */
const SHELL_CACHE = 'porashona-shell-v4.0.8';
const VENDOR_CACHE = 'porashona-vendor-v4.0.8';
const SHARED_CACHE = 'porashona-shared-v4.0.8';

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
  './js/pdf-editor.js',
  './js/pdf-studio-tools.js',
  './js/ai-assistant.js',
  './js/search-engine.js',
  './js/tts-engine.js',
  './js/vocab-engine.js',
  './js/backup-engine.js',
  './js/stats-engine.js',
  './js/vault-engine.js',
  './js/pro-v4-suite.js',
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

    const vendor = await caches.open(VENDOR_CACHE);
    await Promise.allSettled(
      OPTIONAL_LOCAL_VENDORS.map(async (url) => {
        const res = await fetch(url);
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && !ct.includes('text/html')) await vendor.put(url, res);
      })
    );
    // Safe Update Gate (v4.0.8): wait for explicit SKIP_WAITING when no active saves/exports are running.
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith('porashona-') && k !== SHELL_CACHE && k !== VENDOR_CACHE && k !== SHARED_CACHE)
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
        version: '4.0.8',
        sharedCacheName: SHARED_CACHE,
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
  const url = new URL(req.url);

  // Android Web Share Target API: receive shared PDF/MD/TXT files via POST /share-target
  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share-target')) {
    event.respondWith((async () => {
      try {
        const formData = await req.formData();
        const files = formData.getAll('files').filter((f) => f && typeof f.arrayBuffer === 'function');
        const cache = await caches.open(SHARED_CACHE);
        // Clear stale entries first
        const oldKeys = await cache.keys();
        await Promise.all(oldKeys.map((k) => cache.delete(k)));

        const metaList = [];
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          const key = new URL(`./__shared_file_${i}`, self.location.href).href;
          const headers = new Headers({
            'Content-Type': f.type || 'application/pdf',
            'X-Porashona-Filename': encodeURIComponent(f.name || `Shared_Document_${i + 1}.pdf`)
          });
          await cache.put(key, new Response(f, { headers }));
          metaList.push({ key, name: f.name || `Shared_Document_${i + 1}.pdf`, type: f.type || 'application/pdf' });
        }
        await cache.put(
          new URL('./__shared_manifest.json', self.location.href).href,
          new Response(JSON.stringify({ files: metaList, receivedAt: Date.now() }), {
            headers: { 'Content-Type': 'application/json' }
          })
        );
      } catch (err) {
        console.warn('Share target handling error:', err);
      }
      return Response.redirect(new URL('./index.html?shared=1', self.location.href).href, 303);
    })());
    return;
  }

  if (req.method === 'HEAD') {
    if (url.pathname.includes('/vendor/')) {
      event.respondWith((async () => {
        const cache = await caches.open(VENDOR_CACHE);
        const cached = await cache.match(url.href);
        if (cached) {
          return new Response(null, { status: 200, headers: cached.headers });
        }
        return fetch(req).catch(() => new Response(null, { status: 503 }));
      })());
    }
    return;
  }
  if (req.method !== 'GET') return;

  // Never intercept dictionary API, Gemini API, or external lookup links
  if (
    url.hostname.includes('dictionaryapi.dev') ||
    url.hostname.includes('google.com') ||
    url.hostname.includes('googleapis.com')
  ) {
    return;
  }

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

  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) {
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
