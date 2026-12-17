/**
 * পড়াশোনা (Porashona) — Main PWA Controller
 * Coordinates Library, Immersive PDF/Markdown/TXT Reader, Geometric Annotations,
 * Indexed Search + OCR, Bilingual English/Bengali TTS, Vocabulary Flashcards,
 * Reading Stats, Full ZIP Backups, Touch/Pan Locks, Wake Lock, and Offline Service Worker.
 */
import { hydrateIcons, iconHtml } from './icons.js';
import { db, uid } from './db.js';
import { precacheOfflineEngines, getVendorStatus } from './vendor-loader.js';
import { DEMO_BOOKS } from './demo-content.js';
import { PdfDocumentController, paginatePlainText, renderReflowHtml, escapeHtml } from './pdf-engine.js';
import { captureSelectionGeometry, renderAnnotationsOnPage, exportAnnotatedPdf, renderQuoteCardCanvas, COLOR_PALETTE } from './annotation-engine.js';
import { DocumentSearchEngine } from './search-engine.js';
import { BilingualTtsEngine } from './tts-engine.js';
import { lookupWord, saveVocabEntry, rateFlashcard, getGoogleMeaningUrl, getGoogleTranslateUrl } from './vocab-engine.js';
import { exportFullLibraryZip, inspectBackupZip, applyBackupRestore, exportQuotesMarkdown } from './backup-engine.js';
import { recordReadingActivity, getReadingDashboardData, renderStatsViewHtml } from './stats-engine.js';

const $ = (id) => document.getElementById(id);

const DEFAULT_PREFS = {
  uiTheme: 'indigo',          // indigo | parchment
  readerTheme: 'day',         // day | sepia | twilight | night
  layoutMode: 'horizontal',   // horizontal | spread | vertical
  zoom: 1.0,
  fontSize: 19,
  lineHeight: 1.85,
  dimmer: 0,                  // 0..0.75
  invertPdf: true,
  marginCrop: false,
  tapZonesEnabled: true,
  wakeLockEnabled: false,
  ttsRate: 1.0,
  ttsEnVoice: '',
  ttsBnVoice: '',
  ttsContinuous: true,
  listView: false
};

const state = {
  prefs: { ...DEFAULT_PREFS },
  activeNav: 'library',
  activeCollection: 'all',
  sortBy: 'recent',
  globalSearch: '',
  quoteColorFilter: 'all',
  vocabLangFilter: 'all',

  // Active Reader state
  activeBook: null,
  activeFile: null,
  currentPage: 1,
  chromeVisible: true,
  panLocked: false,
  touchLocked: false,
  drawerTab: 'settings',
  activeSearchQuery: '',
  activeSearchOpts: { caseSensitive: false, wholeWord: false },
  activeSearchRegex: null,
  activeSelection: null,
  activeAnnotations: [],
  activeBookmarks: [],
  wakeLockSentinel: null,
  readingTimerInterval: null,
  deferredInstallPrompt: null
};

const pdfCtrl = new PdfDocumentController();
const searchEngine = new DocumentSearchEngine();
const ttsEngine = new BilingualTtsEngine({
  onSegmentChange: (seg) => handleTtsSegmentChange(seg),
  onStateChange: (ttsState) => updateTtsDockUi(ttsState),
  onPageComplete: () => handleTtsPageComplete(),
  onSleepTick: (label) => { $('ttsSleepBadge').textContent = label; },
  onSleepComplete: () => showToast('Sleep timer finished — TTS paused.')
});

/* =========================================================
   UTILITIES & TOASTS
   ========================================================= */
function showToast(msg, ms = 2600) {
  const rack = $('toastRack');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  rack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, ms);
}

function openModal(title, bodyHtml, footButtons = []) {
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = bodyHtml;
  const foot = $('modalFoot');
  foot.innerHTML = '';
  for (const btnCfg of footButtons) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn ${btnCfg.cls || 'btn-ghost'}`;
    b.innerHTML = btnCfg.html || escapeHtml(btnCfg.label || 'OK');
    b.addEventListener('click', () => btnCfg.onClick && btnCfg.onClick(closeModal));
    foot.appendChild(b);
  }
  hydrateIcons($('modalBackdrop'));
  $('modalBackdrop').classList.remove('hidden');
}

function closeModal() {
  $('modalBackdrop').classList.add('hidden');
}

async function savePrefs() {
  await db.setSetting('prefs', state.prefs);
  applyPrefsToDom();
}

function applyPrefsToDom() {
  document.documentElement.setAttribute('data-ui-theme', state.prefs.uiTheme);
  document.documentElement.setAttribute('data-reader-theme', state.prefs.readerTheme);
  document.documentElement.style.setProperty('--reflow-font-size', `${state.prefs.fontSize}px`);
  document.documentElement.style.setProperty('--reflow-line-height', String(state.prefs.lineHeight));
  $('dimmerVeil').style.opacity = String(state.prefs.dimmer || 0);
  $('booksGrid').classList.toggle('list-mode', Boolean(state.prefs.listView));
  $('toggleViewModeBtn').innerHTML = iconHtml(state.prefs.listView ? 'grid' : 'list');
  $('zoomLabel').textContent = `${Math.round(state.prefs.zoom * 100)}%`;
  const modeNames = { horizontal: 'Horizontal', spread: '2-Page Spread', vertical: 'Vertical Scroll' };
  $('layoutModeLabel').textContent = modeNames[state.prefs.layoutMode] || 'Horizontal';
  ttsEngine.rate = state.prefs.ttsRate;
  ttsEngine.enVoiceUri = state.prefs.ttsEnVoice;
  ttsEngine.bnVoiceUri = state.prefs.ttsBnVoice;
  ttsEngine.continuousPages = state.prefs.ttsContinuous;
  $('ttsRateQuick').value = String(state.prefs.ttsRate);
}

/* =========================================================
   BOOT, SERVICE WORKER & FILE HANDLING API
   ========================================================= */
async function init() {
  hydrateIcons(document);
  const savedPrefs = await db.getSetting('prefs', null);
  if (savedPrefs) state.prefs = { ...DEFAULT_PREFS, ...savedPrefs };
  applyPrefsToDom();

  await seedStarterLibraryIfEmpty();
  bindGlobalEvents();
  bindReaderGestures();
  await registerServiceWorkerAndPwa();
  await refreshAllViews();

  // OS File Handling API (open .pdf / .md / .txt directly into installed PWA)
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (launchParams) => {
      if (!launchParams.files || !launchParams.files.length) return;
      const imported = [];
      for (const handle of launchParams.files) {
        const file = await handle.getFile();
        const book = await importSingleFile(file);
        if (book) imported.push(book);
      }
      await refreshAllViews();
      if (imported[0]) openBookInReader(imported[0].id);
    });
  }

  // Handle shortcut hash navigation
  const hash = location.hash.replace('#', '');
  if (['library', 'quotes', 'vocab', 'stats', 'backup'].includes(hash)) {
    switchNav(hash);
  }
}

async function seedStarterLibraryIfEmpty(force = false) {
  const existing = await db.getAll('books');
  const seeded = await db.getSetting('demoSeeded', false);
  if (!force && (existing.length > 0 || seeded)) return;

  const now = Date.now();
  for (const d of DEMO_BOOKS) {
    await db.put('books', {
      id: d.id,
      title: d.title,
      author: d.author,
      format: d.format,
      palette: d.palette,
      collection: d.collection,
      favorite: d.favorite,
      totalPages: d.totalPages,
      currentPage: d.currentPage,
      coverUrl: '',
      addedAt: now,
      lastReadAt: now
    });
    await db.put('files', {
      id: d.id,
      mime: d.format === 'md' ? 'text/markdown' : 'text/plain',
      pages: d.contentPages
    });
  }
  await db.bulkPut('collections', [
    { id: 'col_bn', name: 'বাংলা সাহিত্য', createdAt: now },
    { id: 'col_travel', name: 'ভ্রমণকাহিনি', createdAt: now },
    { id: 'col_study', name: 'Study & Notes', createdAt: now }
  ]);
  await db.setSetting('demoSeeded', true);
}

async function registerServiceWorkerAndPwa() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('installPwaBtn').classList.remove('hidden');
    $('mobileInstallBtn').classList.remove('hidden');
  });

  const triggerInstall = async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    const res = await state.deferredInstallPrompt.userChoice;
    if (res.outcome === 'accepted') {
      showToast('পড়াশোনা installed!');
      $('installPwaBtn').classList.add('hidden');
      $('mobileInstallBtn').classList.add('hidden');
    }
    state.deferredInstallPrompt = null;
  };
  $('installPwaBtn').addEventListener('click', triggerInstall);
  $('mobileInstallBtn').addEventListener('click', triggerInstall);

  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (nw) {
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              showToast('New version ready — refresh to update.');
            }
          });
        }
      });
    } catch (err) {
      console.warn('SW registration skipped:', err.message);
    }
  }

  window.addEventListener('online', updatePwaDiagnostics);
  window.addEventListener('offline', updatePwaDiagnostics);
  setTimeout(updatePwaDiagnostics, 500);
}

async function updatePwaDiagnostics() {
  const dot = $('offlineStatusDot');
  const txt = $('offlineStatusText');
  const box = $('pwaDiagnosticsBox');
  const swActive = Boolean(navigator.serviceWorker && navigator.serviceWorker.controller);
  const vendor = await getVendorStatus();
  const est = await db.getStorageEstimate();

  let cacheInfo = null;
  if (swActive) {
    cacheInfo = await new Promise((resolve) => {
      const ch = new MessageChannel();
      const timer = setTimeout(() => resolve(null), 1200);
      ch.port1.onmessage = (e) => { clearTimeout(timer); resolve(e.data); };
      navigator.serviceWorker.controller.postMessage({ type: 'GET_CACHE_STATUS' }, [ch.port2]);
    });
  }

  const shellReady = Boolean(cacheInfo?.shellComplete);
  const pdfOfflineReady = Boolean(vendor.localPdf && vendor.localPdfWorker) || Boolean(vendor.cachedPdf && vendor.cachedPdfWorker);
  const offlineReady = swActive && shellReady && pdfOfflineReady;
  if (!navigator.onLine) {
    dot.className = 'status-dot offline';
    txt.textContent = offlineReady ? 'Offline Mode · Reader Engines Cached' : 'Offline Mode · PDF Engine Not Verified';
  } else if (swActive && offlineReady) {
    dot.className = 'status-dot ready';
    txt.textContent = `Offline Ready (${cacheInfo.shellCount} shell files + PDF engine)`;
  } else if (swActive) {
    dot.className = 'status-dot';
    txt.textContent = 'App Cached · PDF Offline Engine Incomplete';
  } else {
    dot.className = 'status-dot';
    txt.textContent = 'SW Activating (HTTPS/localhost)';
  }

  const usedMb = (est.usage / (1024 * 1024)).toFixed(2);
  const quotaMb = est.quota ? Math.round(est.quota / (1024 * 1024)) : '—';

  if (box) {
    box.innerHTML = `
      <div><strong>Network:</strong> ${navigator.onLine ? 'Online' : 'Offline'}</div>
      <div><strong>Service Worker:</strong> ${swActive ? 'Active & Controlling App Shell' : 'Pending first HTTPS reload'}</div>
      <div><strong>App Shell Cache:</strong> ${cacheInfo ? `${cacheInfo.shellCount}/${cacheInfo.expectedShellCount} files${shellReady ? ' · Complete' : ' · Incomplete'}` : 'Checking…'}</div>
      <div><strong>PDF.js + Worker:</strong> ${vendor.localPdf && vendor.localPdfWorker ? 'Bundled locally' : vendor.cachedPdf && vendor.cachedPdfWorker ? 'Cached for offline use' : 'Not verified · online fallback only'}</div>
      <div><strong>PDF editing / ZIP:</strong> pdf-lib (${vendor.localPdfLib ? 'Local' : vendor.cachedPdfLib ? 'Cached' : 'Online fallback'}), JSZip (${vendor.localZip ? 'Local' : vendor.cachedZip ? 'Cached' : 'Native ZIP fallback'})</div>
      <div><strong>OCR:</strong> Online fallback only; OCR language/core assets are not bundled for offline use.</div>
      <div><strong>IndexedDB Storage:</strong> ${usedMb} MB used of ${quotaMb} MB ${est.persisted ? '· Persistent ✓' : ''}</div>
    `;
  }
}

/* =========================================================
   NAVIGATION & GLOBAL EVENTS
   ========================================================= */
function switchNav(view) {
  state.activeNav = view;
  document.querySelectorAll('.rail-btn, .mnav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.nav === view);
  });
  document.querySelectorAll('.view-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `view-${view}`);
  });
  if (view === 'quotes') renderQuotesDirectory();
  if (view === 'vocab') renderVocabDirectory();
  if (view === 'stats') renderStatsDashboard();
  if (view === 'backup') updatePwaDiagnostics();
}

function bindGlobalEvents() {
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => switchNav(btn.dataset.nav));
  });

  const openPicker = () => $('fileImportInput').click();
  $('railImportBtn').addEventListener('click', openPicker);
  $('topImportBtn').addEventListener('click', openPicker);
  $('fileImportInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    showToast(`Importing ${files.length} file(s)…`);
    let lastBook = null;
    for (const f of files) {
      lastBook = await importSingleFile(f);
    }
    e.target.value = '';
    await refreshAllViews();
    if (lastBook) showToast(`Added "${lastBook.title}" to library.`);
  });

  // Drag & Drop files onto workspace
  document.addEventListener('dragover', (e) => { e.preventDefault(); });
  document.addEventListener('drop', async (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files).filter((f) => /\.(pdf|md|markdown|txt)$/i.test(f.name));
    if (!files.length) return;
    for (const f of files) await importSingleFile(f);
    await refreshAllViews();
    showToast(`Imported ${files.length} document(s).`);
  });

  $('globalSearchInput').addEventListener('input', (e) => {
    state.globalSearch = e.target.value.trim().toLowerCase();
    if (state.activeNav === 'library') renderLibrary();
    else if (state.activeNav === 'quotes') renderQuotesDirectory();
    else if (state.activeNav === 'vocab') renderVocabDirectory();
  });

  $('librarySortSelect').addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    renderLibrary();
  });

  $('toggleViewModeBtn').addEventListener('click', () => {
    state.prefs.listView = !state.prefs.listView;
    savePrefs();
  });

  $('toggleShellThemeBtn').addEventListener('click', () => {
    state.prefs.uiTheme = state.prefs.uiTheme === 'indigo' ? 'parchment' : 'indigo';
    savePrefs();
  });

  $('newCollectionBtn').addEventListener('click', () => {
    openModal('Create Collection', `
      <div class="field-group">
        <label class="field-label">Collection Name</label>
        <input id="newColNameInput" class="text-input" placeholder="e.g., রবীন্দ্রসাহিত্য, Optometry, Poetry">
      </div>
    `, [
      { label: 'Cancel', cls: 'btn-ghost', onClick: (close) => close() },
      {
        label: 'Create', cls: 'btn-primary', onClick: async (close) => {
          const name = $('newColNameInput').value.trim();
          if (!name) return;
          await db.put('collections', { id: uid('col'), name, createdAt: Date.now() });
          close();
          renderLibrary();
          showToast(`Collection "${name}" created.`);
        }
      }
    ]);
  });

  // Quote filters
  $('quoteColorFilters').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-qcolor]');
    if (!chip) return;
    state.quoteColorFilter = chip.dataset.qcolor;
    $('quoteColorFilters').querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderQuotesDirectory();
  });

  // Vocab filters & modals
  $('vocabLangFilters').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-vlang]');
    if (!chip) return;
    state.vocabLangFilter = chip.dataset.vlang;
    $('vocabLangFilters').querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderVocabDirectory();
  });
  $('openLookupModalBtn').addEventListener('click', () => openDictionaryModal(''));
  $('startFlashcardsBtn').addEventListener('click', startFlashcardsSession);

  // Stats daily goal editor
  $('editGoalBtn').addEventListener('click', async () => {
    const cur = await db.getSetting('dailyGoalMinutes', 25);
    openModal('Daily Reading Goal', `
      <div class="field-group">
        <label class="field-label">Target Minutes Per Day</label>
        <input id="goalMinutesInput" type="number" min="5" max="360" value="${cur}" class="text-input">
      </div>
    `, [
      { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
      {
        label: 'Save Goal', cls: 'btn-primary', onClick: async (c) => {
          const val = Math.max(5, Number($('goalMinutesInput').value) || 25);
          await db.setSetting('dailyGoalMinutes', val);
          c();
          renderStatsDashboard();
          showToast(`Daily goal set to ${val} mins.`);
        }
      }
    ]);
  });

  // Backup & Offline Actions
  $('exportFullZipBtn').addEventListener('click', async () => {
    try {
      await exportFullLibraryZip((msg) => { $('backupProgressText').textContent = msg; });
      showToast('Full ZIP library backup exported!');
    } catch (err) {
      showToast(`Backup failed: ${err.message}`);
    }
  });

  $('importFullZipBtn').addEventListener('click', () => $('zipRestoreInput').click());
  $('zipRestoreInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      $('backupProgressText').textContent = 'Validating ZIP backup…';
      const parsed = await inspectBackupZip(file);
      $('backupProgressText').textContent = '';
      openModal('Restore Backup Preview', `
        <div class="editorial-card" style="margin-bottom:12px;">
          <div class="eyebrow">Validated Schema v${parsed.manifest.schemaVersion}</div>
          <div style="font-size:0.86rem;line-height:1.7;">
            <div><strong>Exported:</strong> ${new Date(parsed.summary.exportedAt).toLocaleString()}</div>
            <div><strong>Books:</strong> ${parsed.summary.books} (${parsed.summary.documents} full document files)</div>
            <div><strong>Annotations &amp; Quotes:</strong> ${parsed.summary.annotations}</div>
            <div><strong>Bookmarks:</strong> ${parsed.summary.bookmarks} · <strong>Vocabulary:</strong> ${parsed.summary.vocab}</div>
          </div>
        </div>
        <p style="font-size:0.84rem;color:var(--text-secondary);margin:0;">
          Choose <strong>Merge</strong> to safely add backup contents without removing existing books, or <strong>Replace All</strong> for a clean restore.
        </p>
      `, [
        { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
        {
          label: 'Replace All', cls: 'btn-danger', onClick: async (c) => {
            c();
            try {
              await applyBackupRestore(parsed, 'replace', (m) => { $('backupProgressText').textContent = m; });
              const restoredPrefs = await db.getSetting('prefs', null);
              if (restoredPrefs) {
                state.prefs = { ...DEFAULT_PREFS, ...restoredPrefs };
                applyPrefsToDom();
              }
              await refreshAllViews();
              showToast('Full library replaced from backup.');
            } catch (restoreErr) {
              $('backupProgressText').textContent = '';
              showToast(`Restore failed: ${restoreErr.message}`);
            }
          }
        },
        {
          label: 'Merge (Recommended)', cls: 'btn-primary', onClick: async (c) => {
            c();
            try {
              await applyBackupRestore(parsed, 'merge', (m) => { $('backupProgressText').textContent = m; });
              const restoredPrefs = await db.getSetting('prefs', null);
              if (restoredPrefs) {
                state.prefs = { ...DEFAULT_PREFS, ...restoredPrefs };
                applyPrefsToDom();
              }
              await refreshAllViews();
              showToast('Backup merged into library!');
            } catch (restoreErr) {
              $('backupProgressText').textContent = '';
              showToast(`Restore failed: ${restoreErr.message}`);
            }
          }
        }
      ]);
    } catch (err) {
      $('backupProgressText').textContent = '';
      showToast(`Restore error: ${err.message}`);
    }
  });

  $('cacheOfflineEngineBtn').addEventListener('click', async () => {
    showToast('Caching PDF.js, pdf-lib, and JSZip for offline use…');
    const res = await precacheOfflineEngines();
    await updatePwaDiagnostics();
    showToast(res.ok ? 'Offline engines cached and verified.' : (res.reason || `Some engine assets could not be cached: ${(res.results || []).filter(x => !x.ok).map(x => x.url).join(', ')}`));
  });

  $('requestPersistStorageBtn').addEventListener('click', async () => {
    if (navigator.storage && navigator.storage.persist) {
      const granted = await navigator.storage.persist();
      await updatePwaDiagnostics();
      showToast(granted ? 'Persistent storage granted by browser.' : 'Browser managed storage active.');
    } else {
      showToast('Persistent storage API not available on this browser.');
    }
  });

  $('exportQuotesMdBtn').addEventListener('click', () => exportQuotesMarkdown());
  $('resetDemoBooksBtn').addEventListener('click', async () => {
    await seedStarterLibraryIfEmpty(true);
    await refreshAllViews();
    showToast('Starter bilingual books restored.');
  });

  $('closeModalBtn').addEventListener('click', closeModal);
  $('modalBackdrop').addEventListener('click', (e) => {
    if (e.target === $('modalBackdrop')) closeModal();
  });

  // Reader Top / Bottom Bar Buttons
  $('closeReaderBtn').addEventListener('click', closeReader);
  $('readerQuickThemeBtn').addEventListener('click', () => {
    const order = ['day', 'sepia', 'twilight', 'night'];
    const idx = (order.indexOf(state.prefs.readerTheme) + 1) % order.length;
    state.prefs.readerTheme = order[idx];
    savePrefs();
    showToast(`Theme: ${state.prefs.readerTheme.toUpperCase()}`);
  });
  $('readerBookmarkBtn').addEventListener('click', toggleCurrentBookmark);
  $('readerSearchBtn').addEventListener('click', () => openStudioDrawer('search'));
  $('readerTtsBtn').addEventListener('click', toggleTtsDock);
  $('readerDrawerBtn').addEventListener('click', () => openStudioDrawer('settings'));
  $('closeDrawerBtn').addEventListener('click', closeStudioDrawer);
  $('studioDrawerBackdrop').addEventListener('click', closeStudioDrawer);
  $('drawerTabs').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-dtab]');
    if (!tab) return;
    openStudioDrawer(tab.dataset.dtab);
  });

  $('prevPageBtn').addEventListener('click', () => stepPage(-1));
  $('nextPageBtn').addEventListener('click', () => stepPage(1));
  $('pageScrubber').addEventListener('change', (e) => goToPage(Number(e.target.value)));
  $('zoomOutBtn').addEventListener('click', () => adjustZoom(-0.15));
  $('zoomInBtn').addEventListener('click', () => adjustZoom(0.15));
  $('zoomResetBtn').addEventListener('click', () => { state.prefs.zoom = 1.0; savePrefs(); renderActiveDocument(); });
  $('cycleModeBtn').addEventListener('click', () => {
    const modes = ['horizontal', 'spread', 'vertical'];
    state.prefs.layoutMode = modes[(modes.indexOf(state.prefs.layoutMode) + 1) % modes.length];
    savePrefs();
    renderActiveDocument();
    showToast(`Layout: ${$('layoutModeLabel').textContent}`);
  });

  $('exportAnnotatedPdfBtn').addEventListener('click', async () => {
    if (!state.activeBook || state.activeBook.format !== 'pdf' || !state.activeFile?.binary) return;
    try {
      showToast('Embedding geometric highlights into PDF…');
      await exportAnnotatedPdf(state.activeFile.binary, state.activeAnnotations, `${state.activeBook.title}-annotated.pdf`);
      showToast('Annotated PDF downloaded!');
    } catch (err) {
      showToast(`Export error: ${err.message}`);
    }
  });

  // Floating Controls: Horizontal Pan Lock, Screen Touch Lock Shield, OCR
  $('panLockBtn').addEventListener('click', () => {
    state.panLocked = !state.panLocked;
    $('readerViewport').classList.toggle('pan-locked', state.panLocked);
    $('panLockBtn').classList.toggle('active', state.panLocked);
    $('panLockLabel').textContent = state.panLocked ? '|↔| Locked' : '|↔| Lock';
    showToast(state.panLocked ? 'Horizontal movement locked.' : 'Horizontal pan unlocked.');
  });

  $('screenLockBtn').addEventListener('click', () => {
    state.touchLocked = true;
    $('touchLockShield').classList.remove('hidden');
    setReaderChrome(false);
    showToast('Screen touch locked. Hold unlock pill 1.5s to exit.');
  });

  setupHoldToUnlock();

  $('ocrPageFloatBtn').addEventListener('click', runOcrOnCurrentPage);

  // TTS Dock controls
  $('ttsPlayPauseBtn').addEventListener('click', async () => {
    if (ttsEngine.isPlaying) {
      ttsEngine.pause();
    } else {
      if (!ttsEngine.segments.length) {
        const text = await getActivePagePlainText(state.currentPage);
        const resumeIdx = state.activeBook?.ttsResumePage === state.currentPage ? (state.activeBook.ttsResumeIdx || 0) : 0;
        ttsEngine.loadPageText(text, resumeIdx);
      }
      ttsEngine.play();
    }
  });
  $('ttsPrevBtn').addEventListener('click', () => ttsEngine.prev());
  $('ttsNextBtn').addEventListener('click', () => ttsEngine.next());
  $('ttsCloseDockBtn').addEventListener('click', () => {
    ttsEngine.stop(false);
    $('ttsDock').classList.add('hidden');
    clearTtsHighlight();
  });
  $('ttsRateQuick').addEventListener('change', (e) => {
    state.prefs.ttsRate = Number(e.target.value);
    savePrefs();
    ttsEngine.setRate(state.prefs.ttsRate);
  });
  $('ttsSleepQuick').addEventListener('change', (e) => {
    ttsEngine.setSleepTimer(Number(e.target.value));
    if (Number(e.target.value) > 0) showToast(`Sleep timer set for ${e.target.value} min.`);
  });

  // Selection Popover Actions
  $('selectionPopover').addEventListener('click', async (e) => {
    const colorBtn = e.target.closest('[data-hl-color]');
    if (colorBtn) {
      await createAnnotationFromSelection({ type: 'highlight', color: colorBtn.dataset.hlColor });
      return;
    }
    const styleBtn = e.target.closest('[data-hl-style]');
    if (styleBtn) {
      await createAnnotationFromSelection({ type: styleBtn.dataset.hlStyle, color: 'gold' });
      return;
    }
  });

  $('selNoteBtn').addEventListener('click', () => {
    const sel = state.activeSelection;
    if (!sel) return;
    hideSelectionPopover();
    openModal('Add Highlight & Note', `
      <div class="quote-text" style="margin-bottom:12px;border-left:3px solid var(--accent-gold);padding-left:10px;">“${escapeHtml(sel.text)}”</div>
      <div class="field-group">
        <label class="field-label">Highlight Color</label>
        <select id="noteColorSelect" class="select-input">
          <option value="gold">Antique Gold</option>
          <option value="mint">Sage Mint</option>
          <option value="rose">Terracotta Rose</option>
          <option value="sky">Cerulean Sky</option>
          <option value="violet">Plum Violet</option>
        </select>
      </div>
      <div class="field-group">
        <label class="field-label">Personal Note</label>
        <textarea id="noteTextArea" rows="3" class="textarea-input" placeholder="Write your reflection or margin note…"></textarea>
      </div>
    `, [
      { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
      {
        label: 'Save Quote & Note', cls: 'btn-primary', onClick: async (c) => {
          const color = $('noteColorSelect').value;
          const note = $('noteTextArea').value.trim();
          state.activeSelection = sel;
          await createAnnotationFromSelection({ type: 'highlight', color, note });
          c();
        }
      }
    ]);
  });

  $('selCopyBtn').addEventListener('click', async () => {
    if (!state.activeSelection) return;
    await copyQuoteText(state.activeSelection.text, state.activeBook?.title, state.activeSelection.page);
    hideSelectionPopover();
  });

  $('selShareBtn').addEventListener('click', async () => {
    if (!state.activeSelection) return;
    await shareQuoteText(state.activeSelection.text, state.activeBook?.title, state.activeSelection.page);
    hideSelectionPopover();
  });

  $('selCardBtn').addEventListener('click', () => {
    if (!state.activeSelection) return;
    const sel = state.activeSelection;
    hideSelectionPopover();
    openQuoteCardModal({
      text: sel.text,
      bookTitle: state.activeBook?.title || 'পড়াশোনা',
      author: state.activeBook?.author || '',
      page: sel.page,
      color: 'gold'
    });
  });

  $('selDictBtn').addEventListener('click', () => {
    if (!state.activeSelection) return;
    const text = state.activeSelection.text;
    hideSelectionPopover();
    openDictionaryModal(text);
  });

  $('selGoogleBtn').addEventListener('click', () => {
    if (!state.activeSelection) return;
    window.open(getGoogleMeaningUrl(state.activeSelection.text), '_blank', 'noopener');
    hideSelectionPopover();
  });

  $('selTranslateBtn').addEventListener('click', () => {
    if (!state.activeSelection) return;
    window.open(getGoogleTranslateUrl(state.activeSelection.text), '_blank', 'noopener');
    hideSelectionPopover();
  });

  // Keyboard shortcuts while reader is open
  document.addEventListener('keydown', (e) => {
    if ($('readerOverlay').classList.contains('hidden')) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (state.touchLocked) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); stepPage(1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); stepPage(-1); }
    else if (e.key === 'Escape') { closeStudioDrawer(); hideSelectionPopover(); }
    else if (e.key === '+' || e.key === '=') adjustZoom(0.15);
    else if (e.key === '-') adjustZoom(-0.15);
    else if (e.key.toLowerCase() === 'l') $('panLockBtn').click();
  });
}

/* =========================================================
   FILE IMPORT & LIBRARY MANAGEMENT
   ========================================================= */
async function importSingleFile(file) {
  const lower = file.name.toLowerCase();
  const baseTitle = file.name.replace(/\.(pdf|md|markdown|txt)$/i, '').replace(/[_-]+/g, ' ').trim();
  const id = uid('doc');
  const now = Date.now();
  const palette = Math.floor(Math.random() * 5);

  if (lower.endsWith('.pdf')) {
    const ab = await file.arrayBuffer();
    let meta = { coverUrl: '', numPages: 1, title: '', author: '' };
    try {
      meta = await pdfCtrl.extractCoverDataUrl(ab);
    } catch {
      // Encrypted or lazy-parsed PDF — still import safely
    }
    const book = {
      id,
      title: meta.title || baseTitle,
      author: meta.author || 'PDF Document',
      format: 'pdf',
      palette,
      collection: '',
      favorite: false,
      totalPages: meta.numPages || 1,
      currentPage: 1,
      coverUrl: meta.coverUrl || '',
      fileSize: file.size,
      addedAt: now,
      lastReadAt: 0
    };
    await db.put('books', book);
    await db.put('files', { id, mime: 'application/pdf', binary: ab });
    return book;
  }

  const text = await file.text();
  const pages = paginatePlainText(text, 2400);
  const format = lower.endsWith('.md') || lower.endsWith('.markdown') ? 'md' : 'txt';
  const book = {
    id,
    title: baseTitle,
    author: format === 'md' ? 'Markdown Note' : 'Text Document',
    format,
    palette,
    collection: '',
    favorite: false,
    totalPages: pages.length,
    currentPage: 1,
    coverUrl: '',
    fileSize: file.size,
    addedAt: now,
    lastReadAt: 0
  };
  await db.put('books', book);
  await db.put('files', { id, mime: format === 'md' ? 'text/markdown' : 'text/plain', pages });
  return book;
}

async function refreshAllViews() {
  const [books, annotations, vocab] = await Promise.all([
    db.getAll('books'),
    db.getAll('annotations'),
    db.getAll('vocab')
  ]);
  $('badgeBooks').textContent = String(books.length);
  $('badgeQuotes').textContent = String(annotations.length);
  $('badgeVocab').textContent = String(vocab.length);

  await renderLibrary();
  if (state.activeNav === 'quotes') await renderQuotesDirectory();
  if (state.activeNav === 'vocab') await renderVocabDirectory();
  if (state.activeNav === 'stats') await renderStatsDashboard();
}

async function renderLibrary() {
  const [books, collections] = await Promise.all([db.getAll('books'), db.getAll('collections')]);

  // Continue Reading Hero Banner
  const recentBook = [...books].filter((b) => b.lastReadAt > 0).sort((a, b) => b.lastReadAt - a.lastReadAt)[0];
  const banner = $('continueBanner');
  if (recentBook) {
    banner.classList.remove('hidden');
    $('continueTitle').textContent = recentBook.title;
    const pct = Math.round((recentBook.currentPage / Math.max(1, recentBook.totalPages)) * 100);
    $('continueSub').textContent = `${recentBook.author || 'Unknown'} · Page ${recentBook.currentPage} of ${recentBook.totalPages} (${pct}%)`;
    $('continueCover').innerHTML = recentBook.coverUrl
      ? `<img src="${recentBook.coverUrl}" alt="Cover">`
      : `<span style="font-family:var(--font-serif);font-size:1.4rem;font-weight:700;color:#fbf8f1;">প</span>`;
    $('continueReadBtn').onclick = () => openBookInReader(recentBook.id);
  } else {
    banner.classList.add('hidden');
  }

  // Smart + Custom Collection Chips
  const smartChips = [
    { key: 'all', label: `All (${books.length})` },
    { key: 'reading', label: 'Reading Now' },
    { key: 'favorites', label: 'Favorites ★' },
    { key: 'completed', label: 'Completed' }
  ];
  const chipBox = $('collectionChips');
  chipBox.innerHTML = '';
  const allChips = [...smartChips, ...collections.map((c) => ({ key: `col:${c.name}`, label: c.name }))];
  for (const ch of allChips) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip ${state.activeCollection === ch.key ? 'active' : ''}`;
    btn.textContent = ch.label;
    btn.addEventListener('click', () => {
      state.activeCollection = ch.key;
      renderLibrary();
    });
    chipBox.appendChild(btn);
  }

  // Filter & Sort Books
  let filtered = books.filter((b) => {
    if (state.globalSearch) {
      const hay = `${b.title} ${b.author} ${b.collection || ''}`.toLowerCase();
      if (!hay.includes(state.globalSearch)) return false;
    }
    if (state.activeCollection === 'favorites') return Boolean(b.favorite);
    if (state.activeCollection === 'reading') return b.currentPage > 1 && b.currentPage < b.totalPages;
    if (state.activeCollection === 'completed') return b.totalPages > 0 && b.currentPage >= b.totalPages;
    if (state.activeCollection.startsWith('col:')) {
      return b.collection === state.activeCollection.slice(4);
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (state.sortBy === 'title') return (a.title || '').localeCompare(b.title || '');
    if (state.sortBy === 'author') return (a.author || '').localeCompare(b.author || '');
    if (state.sortBy === 'added') return (b.addedAt || 0) - (a.addedAt || 0);
    if (state.sortBy === 'progress') {
      return (b.currentPage / Math.max(1, b.totalPages)) - (a.currentPage / Math.max(1, a.totalPages));
    }
    return (b.lastReadAt || b.addedAt || 0) - (a.lastReadAt || a.addedAt || 0);
  });

  const grid = $('booksGrid');
  if (!filtered.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">No matching books found. Import any PDF, Markdown, or TXT file to begin reading.</div>`;
    return;
  }

  grid.innerHTML = filtered.map((b) => {
    const pct = Math.min(100, Math.round((b.currentPage / Math.max(1, b.totalPages)) * 100));
    return `
      <article class="book-card" data-book-id="${b.id}">
        <div class="book-cover-box palette-${b.palette || 0}" data-open-book="${b.id}">
          <div class="book-cover-spine"></div>
          ${b.coverUrl ? `<img src="${b.coverUrl}" alt="Cover" loading="lazy">` : ''}
          <span class="book-format-tag">${escapeHtml(b.format || 'doc')}</span>
          <button class="book-fav-btn ${b.favorite ? 'active' : ''}" data-fav-book="${b.id}" type="button" title="Toggle Favorite">
            ${iconHtml(b.favorite ? 'starFilled' : 'star')}
          </button>
          ${!b.coverUrl ? `
            <div class="book-cover-typography">
              <div class="c-title">${escapeHtml(b.title)}</div>
              <div class="c-author">${escapeHtml(b.author || '')}</div>
            </div>
          ` : ''}
        </div>
        <div class="book-card-body">
          <div class="book-title" data-open-book="${b.id}">${escapeHtml(b.title)}</div>
          <div class="book-author">${escapeHtml(b.author || 'Unknown Author')}${b.collection ? ` · ${escapeHtml(b.collection)}` : ''}</div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          <div class="book-card-foot">
            <span>Pg ${b.currentPage}/${b.totalPages} (${pct}%)</span>
            <button class="btn btn-ghost btn-sm" style="padding:2px 7px;font-size:0.72rem;" data-edit-book="${b.id}" type="button">Edit</button>
          </div>
        </div>
      </article>
    `;
  }).join('');

  grid.querySelectorAll('[data-open-book]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-fav-book]')) return;
      openBookInReader(el.dataset.openBook);
    });
  });

  grid.querySelectorAll('[data-fav-book]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const book = await db.get('books', btn.dataset.favBook);
      if (!book) return;
      book.favorite = !book.favorite;
      await db.put('books', book);
      renderLibrary();
    });
  });

  grid.querySelectorAll('[data-edit-book]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openEditBookModal(btn.dataset.editBook);
    });
  });
}

async function openEditBookModal(bookId) {
  const [book, collections] = await Promise.all([db.get('books', bookId), db.getAll('collections')]);
  if (!book) return;
  const colOptions = [`<option value="">None</option>`, ...collections.map((c) =>
    `<option value="${escapeHtml(c.name)}" ${book.collection === c.name ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
  )].join('');

  openModal('Edit Book Details', `
    <div class="field-group">
      <label class="field-label">Title</label>
      <input id="editBookTitle" class="text-input" value="${escapeHtml(book.title)}">
    </div>
    <div class="field-group">
      <label class="field-label">Author</label>
      <input id="editBookAuthor" class="text-input" value="${escapeHtml(book.author || '')}">
    </div>
    <div class="field-group">
      <label class="field-label">Collection</label>
      <select id="editBookCol" class="select-input">${colOptions}</select>
    </div>
  `, [
    {
      label: 'Delete Book', cls: 'btn-danger', onClick: async (c) => {
        await db.delete('books', book.id);
        await db.delete('files', book.id);
        await db.delete('searchIndex', book.id);
        c();
        await refreshAllViews();
        showToast('Book removed from library.');
      }
    },
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Save Changes', cls: 'btn-primary', onClick: async (c) => {
        book.title = $('editBookTitle').value.trim() || book.title;
        book.author = $('editBookAuthor').value.trim();
        book.collection = $('editBookCol').value;
        await db.put('books', book);
        c();
        await refreshAllViews();
        showToast('Book metadata updated.');
      }
    }
  ]);
}

/* =========================================================
   IMMERSIVE READER CORE
   ========================================================= */
async function openBookInReader(bookId, jumpToPage = null) {
  const [book, fileRec] = await Promise.all([db.get('books', bookId), db.get('files', bookId)]);
  if (!book || !fileRec) {
    showToast('Document data not found.');
    return;
  }

  state.activeBook = book;
  state.activeFile = fileRec;
  state.currentPage = Math.max(1, Math.min(jumpToPage || book.currentPage || 1, book.totalPages || 1));
  state.activeSearchQuery = '';
  state.activeSearchRegex = null;
  searchEngine.invalidate(book.id);

  $('readerOverlay').classList.remove('hidden');
  $('readerDocTitle').textContent = book.title;
  $('exportAnnotatedPdfBtn').classList.toggle('hidden', book.format !== 'pdf');
  $('ocrPageFloatBtn').classList.add('hidden');
  setReaderChrome(true);

  if (book.format === 'pdf') {
    $('readerStage').innerHTML = `<div style="padding:60px;color:var(--text-secondary);">Opening PDF…</div>`;
    try {
      const info = await pdfCtrl.openPdf(fileRec.binary, (wrongPass) => promptPdfPassword(wrongPass));
      if (info.numPages !== book.totalPages) {
        book.totalPages = info.numPages;
        await db.put('books', book);
      }
    } catch (err) {
      showToast(`Could not open PDF: ${err.message}`);
      closeReader();
      return;
    }
  } else {
    await pdfCtrl.destroy();
    book.totalPages = (fileRec.pages || ['']).length;
  }

  state.activeAnnotations = await db.getByIndex('annotations', 'documentId', book.id);
  state.activeBookmarks = await db.getByIndex('bookmarks', 'documentId', book.id);

  book.lastReadAt = Date.now();
  await db.put('books', book);

  await renderActiveDocument();
  startReadingSessionTimer();
  if (state.prefs.wakeLockEnabled) requestWakeLock();
}

function promptPdfPassword(wrongPassword = false) {
  return new Promise((resolve) => {
    openModal('Password-Protected PDF', `
      <p style="font-size:0.86rem;color:var(--text-secondary);margin-top:0;">
        ${wrongPassword ? 'Incorrect password. Please try again.' : 'This PDF requires a password to open.'}
      </p>
      <div class="field-group">
        <label class="field-label">PDF Password</label>
        <input id="pdfPwInput" type="password" class="text-input" autofocus placeholder="Enter password…">
      </div>
    `, [
      { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => { c(); resolve(null); } },
      { label: 'Unlock PDF', cls: 'btn-primary', onClick: (c) => { const v = $('pdfPwInput').value; c(); resolve(v); } }
    ]);
  });
}

async function closeReader() {
  ttsEngine.stop(false);
  $('ttsDock').classList.add('hidden');
  closeStudioDrawer();
  hideSelectionPopover();
  stopReadingSessionTimer();
  releaseWakeLock();
  state.touchLocked = false;
  $('touchLockShield').classList.add('hidden');
  await pdfCtrl.destroy();
  $('readerOverlay').classList.add('hidden');
  state.activeBook = null;
  state.activeFile = null;
  await refreshAllViews();
}

function startReadingSessionTimer() {
  stopReadingSessionTimer();
  state.readingTimerInterval = setInterval(() => {
    if (!document.hidden && state.activeBook) {
      recordReadingActivity({ seconds: 15 }).catch(() => {});
    }
  }, 15000);
}

function stopReadingSessionTimer() {
  if (state.readingTimerInterval) {
    clearInterval(state.readingTimerInterval);
    state.readingTimerInterval = null;
  }
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      state.wakeLockSentinel = await navigator.wakeLock.request('screen');
    }
  } catch {
    // Device/browser may restrict wake lock
  }
}

async function releaseWakeLock() {
  if (state.wakeLockSentinel) {
    try { await state.wakeLockSentinel.release(); } catch {}
    state.wakeLockSentinel = null;
  }
}

function updateReaderHeaderCounters() {
  if (!state.activeBook) return;
  const total = state.activeBook.totalPages || 1;
  const pct = Math.round((state.currentPage / total) * 100);
  $('readerDocSub').textContent = `Page ${state.currentPage} of ${total} · ${pct}%`;
  $('pageCounterPill').textContent = `${state.currentPage} / ${total}`;
  $('pageScrubber').max = String(total);
  $('pageScrubber').value = String(state.currentPage);

  const isBm = state.activeBookmarks.some((b) => Number(b.page) === Number(state.currentPage));
  $('readerBookmarkBtn').innerHTML = iconHtml(isBm ? 'bookmarkFilled' : 'bookmark');
  $('readerBookmarkBtn').classList.toggle('active', isBm);
}

async function persistCurrentPage() {
  if (!state.activeBook) return;
  state.activeBook.currentPage = state.currentPage;
  state.activeBook.lastReadAt = Date.now();
  await db.put('books', state.activeBook);
}

async function goToPage(pageNum) {
  if (!state.activeBook) return;
  const clamped = Math.max(1, Math.min(pageNum, state.activeBook.totalPages || 1));
  if (clamped !== state.currentPage) {
    recordReadingActivity({ pagesTurned: 1 }).catch(() => {});
  }
  state.currentPage = clamped;
  await persistCurrentPage();
  updateReaderHeaderCounters();

  if (state.activeBook.format === 'pdf' && state.prefs.layoutMode === 'vertical') {
    const target = $('readerStage').querySelector(`.page-frame[data-page="${clamped}"]`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else {
    await renderActiveDocument();
    $('readerViewport').scrollTop = 0;
  }
}

function stepPage(delta) {
  if (!state.activeBook) return;
  const step = state.prefs.layoutMode === 'spread' ? delta * 2 : delta;
  goToPage(state.currentPage + step);
}

function adjustZoom(delta) {
  state.prefs.zoom = Math.max(0.6, Math.min(2.8, Number((state.prefs.zoom + delta).toFixed(2))));
  savePrefs();
  renderActiveDocument();
}

async function renderActiveDocument() {
  if (!state.activeBook) return;
  const stage = $('readerStage');
  const viewport = $('readerViewport');
  updateReaderHeaderCounters();
  hideSelectionPopover();

  if (state.activeBook.format === 'pdf') {
    const isSpread = state.prefs.layoutMode === 'spread' && viewport.clientWidth > 680;
    const containerWidth = isSpread
      ? Math.floor((viewport.clientWidth - 48) / 2)
      : Math.min(viewport.clientWidth - 20, 880);

    const commonOpts = {
      zoom: state.prefs.zoom,
      containerWidth,
      marginCrop: state.prefs.marginCrop,
      invertPdf: state.prefs.invertPdf,
      getCurrentPage: () => state.currentPage,
      onVisiblePageChange: (p) => {
        if (p !== state.currentPage) {
          state.currentPage = p;
          persistCurrentPage();
          updateReaderHeaderCounters();
        }
      },
      onRendered: (frameEl, pageNum, textLen) => {
        renderAnnotationsOnPage(frameEl, state.activeAnnotations, openAnnotationDetailModal);
        if (state.activeSearchQuery) {
          searchEngine.highlightMatchesOnPdfPage(frameEl, state.activeSearchQuery, state.activeSearchOpts, -1);
        }
        if (pageNum === state.currentPage) {
          // Offer one-tap OCR if scanned PDF page has no text layer
          $('ocrPageFloatBtn').classList.toggle('hidden', textLen > 12);
        }
      }
    };

    if (state.prefs.layoutMode === 'vertical') {
      await pdfCtrl.setupVirtualizedScroll(stage, viewport, commonOpts);
      const target = stage.querySelector(`.page-frame[data-page="${state.currentPage}"]`);
      if (target) target.scrollIntoView({ behavior: 'instant', block: 'start' });
    } else {
      pdfCtrl.disconnectObserver();
      stage.classList.toggle('spread-mode', isSpread);
      stage.innerHTML = '';

      const pagesToShow = isSpread && state.currentPage < state.activeBook.totalPages
        ? [state.currentPage, state.currentPage + 1]
        : [state.currentPage];

      for (const p of pagesToShow) {
        const frame = document.createElement('div');
        frame.className = 'page-frame';
        frame.dataset.page = String(p);
        stage.appendChild(frame);
        await pdfCtrl.renderPageIntoFrame(frame, p, commonOpts);
      }
    }
    return;
  }

  // Reflowable Markdown / TXT Document
  $('ocrPageFloatBtn').classList.add('hidden');
  stage.classList.remove('spread-mode');
  const pages = state.activeFile.pages || [''];
  const pageText = pages[state.currentPage - 1] || '';

  const pageEl = document.createElement('article');
  pageEl.className = 'reflow-page';
  pageEl.dataset.page = String(state.currentPage);
  pageEl.style.transform = state.prefs.zoom !== 1 ? `scale(${state.prefs.zoom})` : '';
  pageEl.style.transformOrigin = 'top center';
  pageEl.innerHTML = `
    <svg class="annotation-svg-layer" viewBox="0 0 1000 1000" preserveAspectRatio="none"></svg>
    <div class="reflow-content">${renderReflowHtml(pageText, state.activeSearchRegex ? { regex: state.activeSearchRegex } : null)}</div>
  `;

  stage.innerHTML = '';
  stage.appendChild(pageEl);
  requestAnimationFrame(() => {
    renderAnnotationsOnPage(pageEl, state.activeAnnotations, openAnnotationDetailModal);
  });
}

/* =========================================================
   READER GESTURES: TAP ZONES, SWIPE, PINCH ZOOM, DOUBLE TAP, TOUCH LOCK
   ========================================================= */
function setReaderChrome(visible) {
  state.chromeVisible = visible;
  $('readerTopbar').classList.toggle('chrome-hidden', !visible);
  $('readerBottombar').classList.toggle('chrome-hidden', !visible);
}

function flashTapIndicator(side, symbol) {
  const el = document.createElement('div');
  el.className = `tap-zone-flash ${side}`;
  el.textContent = symbol;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 460);
}

function bindReaderGestures() {
  const vp = $('readerViewport');
  let touchStartX = 0;
  let touchStartY = 0;
  let lastTapTime = 0;
  let pinchStartDist = 0;
  let pinchStartZoom = 1;

  // Tap Zones (Left 28% = Prev, Center = Toggle UI, Right 28% = Next) + Double-Tap Smart Zoom
  vp.addEventListener('click', (e) => {
    if (state.touchLocked) return;
    if (e.target.closest('.ann-hit') || e.target.closest('button') || e.target.closest('a')) return;
    const sel = window.getSelection();
    if (sel && sel.toString().trim().length > 0) return;

    const now = Date.now();
    if (now - lastTapTime < 280) {
      // Double tap zoom toggle
      lastTapTime = 0;
      state.prefs.zoom = state.prefs.zoom > 1.15 ? 1.0 : 1.55;
      savePrefs();
      renderActiveDocument();
      showToast(`Zoom ${Math.round(state.prefs.zoom * 100)}%`);
      return;
    }
    lastTapTime = now;

    const rect = vp.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;

    if (state.prefs.tapZonesEnabled && state.prefs.layoutMode !== 'vertical') {
      if (relX < 0.28) {
        stepPage(-1);
        flashTapIndicator('left', '‹ Prev');
        return;
      }
      if (relX > 0.72) {
        stepPage(1);
        flashTapIndicator('right', 'Next ›');
        return;
      }
    }
    setReaderChrome(!state.chromeVisible);
  });

  // Swipe & Pinch-to-Zoom on Mobile
  vp.addEventListener('touchstart', (e) => {
    if (state.touchLocked) return;
    if (e.touches.length === 2) {
      pinchStartDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      pinchStartZoom = state.prefs.zoom;
    } else if (e.touches.length === 1) {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }
  }, { passive: true });

  vp.addEventListener('touchmove', (e) => {
    if (state.touchLocked) return;
    if (e.touches.length === 2 && pinchStartDist > 0) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const nextZoom = Math.max(0.6, Math.min(2.6, pinchStartZoom * (dist / pinchStartDist)));
      $('zoomLabel').textContent = `${Math.round(nextZoom * 100)}%`;
      state._pendingPinchZoom = Number(nextZoom.toFixed(2));
    }
  }, { passive: true });

  vp.addEventListener('touchend', (e) => {
    if (state.touchLocked) return;
    if (state._pendingPinchZoom) {
      state.prefs.zoom = state._pendingPinchZoom;
      state._pendingPinchZoom = null;
      pinchStartDist = 0;
      savePrefs();
      renderActiveDocument();
      return;
    }
    if (state.panLocked || state.prefs.layoutMode === 'vertical') return;
    if (e.changedTouches.length === 1) {
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      const sel = window.getSelection();
      if (sel && sel.toString().trim()) return;
      if (Math.abs(dx) > 68 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        stepPage(dx < 0 ? 1 : -1);
      }
    }
  }, { passive: true });

  // Selection Capture for Geometric Highlights & Dictionary Popover
  const handleSelectionEnd = () => {
    if ($('readerOverlay').classList.contains('hidden') || state.touchLocked) return;
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
      const anchorNode = sel.anchorNode;
      const containerEl = (anchorNode?.nodeType === 1 ? anchorNode : anchorNode?.parentElement)?.closest('.page-frame, .reflow-page');
      if (!containerEl) return;

      const geo = captureSelectionGeometry(sel, containerEl);
      if (!geo) return;
      state.activeSelection = geo;

      const rangeRect = sel.getRangeAt(0).getBoundingClientRect();
      showSelectionPopover(rangeRect);
    }, 60);
  };

  vp.addEventListener('mouseup', handleSelectionEnd);
  vp.addEventListener('touchend', handleSelectionEnd);
}

function setupHoldToUnlock() {
  const btn = $('unlockHoldBtn');
  const prog = $('unlockProgress');
  let holdTimer = null;
  let start = 0;

  const beginHold = (e) => {
    e.preventDefault();
    start = performance.now();
    const step = (now) => {
      const pct = Math.min(100, ((now - start) / 1500) * 100);
      prog.style.width = `${pct}%`;
      if (pct >= 100) {
        cancelHold();
        state.touchLocked = false;
        $('touchLockShield').classList.add('hidden');
        setReaderChrome(true);
        showToast('Screen touch unlocked.');
      } else {
        holdTimer = requestAnimationFrame(step);
      }
    };
    holdTimer = requestAnimationFrame(step);
  };

  const cancelHold = () => {
    if (holdTimer) cancelAnimationFrame(holdTimer);
    holdTimer = null;
    prog.style.width = '0%';
  };

  btn.addEventListener('pointerdown', beginHold);
  btn.addEventListener('pointerup', cancelHold);
  btn.addEventListener('pointerleave', cancelHold);
  btn.addEventListener('pointercancel', cancelHold);
}

function showSelectionPopover(rect) {
  const pop = $('selectionPopover');
  pop.classList.remove('hidden');
  const popW = pop.offsetWidth || 320;
  const popH = pop.offsetHeight || 110;
  const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.left + rect.width / 2 - popW / 2));
  const top = rect.top - popH - 12 > 56 ? rect.top - popH - 12 : Math.min(window.innerHeight - popH - 12, rect.bottom + 12);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function hideSelectionPopover() {
  $('selectionPopover').classList.add('hidden');
  state.activeSelection = null;
}

/* =========================================================
   GEOMETRIC ANNOTATIONS, QUOTES & QUOTE CARD STUDIO
   ========================================================= */
async function createAnnotationFromSelection({ type = 'highlight', color = 'gold', note = '' }) {
  if (!state.activeSelection || !state.activeBook) return;
  const now = Date.now();
  const ann = {
    id: uid('ann'),
    documentId: state.activeBook.id,
    page: state.activeSelection.page,
    type,
    text: state.activeSelection.text,
    color,
    rectangles: state.activeSelection.rectangles,
    note,
    createdAt: now,
    updatedAt: now
  };
  await db.put('annotations', ann);
  state.activeAnnotations.push(ann);

  const pageEl = $('readerStage').querySelector(`[data-page="${ann.page}"]`);
  if (pageEl) renderAnnotationsOnPage(pageEl, state.activeAnnotations, openAnnotationDetailModal);

  window.getSelection()?.removeAllRanges();
  hideSelectionPopover();
  showToast('Quote saved with geometric coordinates.');
}

function openAnnotationDetailModal(ann) {
  const bookTitle = state.activeBook?.title || 'Book';
  const colorOpts = Object.keys(COLOR_PALETTE).map((k) =>
    `<option value="${k}" ${ann.color === k ? 'selected' : ''}>${COLOR_PALETTE[k].label}</option>`
  ).join('');

  openModal(`Quote · Page ${ann.page}`, `
    <div class="quote-text" style="border-left:4px solid ${(COLOR_PALETTE[ann.color] || COLOR_PALETTE.gold).stroke};padding-left:12px;margin-bottom:14px;">
      “${escapeHtml(ann.text)}”
    </div>
    <div class="field-group">
      <label class="field-label">Color</label>
      <select id="editAnnColor" class="select-input">${colorOpts}</select>
    </div>
    <div class="field-group">
      <label class="field-label">Personal Note</label>
      <textarea id="editAnnNote" rows="3" class="textarea-input">${escapeHtml(ann.note || '')}</textarea>
    </div>
  `, [
    {
      label: 'Delete', cls: 'btn-danger', onClick: async (c) => {
        await db.delete('annotations', ann.id);
        state.activeAnnotations = state.activeAnnotations.filter((x) => x.id !== ann.id);
        const pageEl = $('readerStage').querySelector(`[data-page="${ann.page}"]`);
        if (pageEl) renderAnnotationsOnPage(pageEl, state.activeAnnotations, openAnnotationDetailModal);
        c();
        renderQuotesDirectory();
        showToast('Annotation deleted.');
      }
    },
    { label: 'Copy', cls: 'btn-ghost', onClick: () => copyQuoteText(ann.text, bookTitle, ann.page) },
    {
      label: 'Quote Card', cls: 'btn-gold', onClick: (c) => {
        c();
        openQuoteCardModal({ text: ann.text, note: ann.note, bookTitle, author: state.activeBook?.author || '', page: ann.page, color: ann.color });
      }
    },
    {
      label: 'Save', cls: 'btn-primary', onClick: async (c) => {
        ann.color = $('editAnnColor').value;
        ann.note = $('editAnnNote').value.trim();
        ann.updatedAt = Date.now();
        await db.put('annotations', ann);
        const pageEl = $('readerStage').querySelector(`[data-page="${ann.page}"]`);
        if (pageEl) renderAnnotationsOnPage(pageEl, state.activeAnnotations, openAnnotationDetailModal);
        c();
        renderQuotesDirectory();
        showToast('Annotation updated.');
      }
    }
  ]);
}

function openQuoteCardModal(payload) {
  openModal('Shareable Quote Card Studio', `
    <canvas id="quoteCardCanvas" class="quote-canvas-preview"></canvas>
  `, [
    { label: 'Close', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Download PNG', cls: 'btn-primary', onClick: () => {
        const canvas = $('quoteCardCanvas');
        const link = document.createElement('a');
        link.download = `porashona-quote-p${payload.page}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
        showToast('Quote card downloaded!');
      }
    }
  ]);
  requestAnimationFrame(() => {
    const canvas = $('quoteCardCanvas');
    if (canvas) renderQuoteCardCanvas(canvas, payload);
  });
}

async function copyQuoteText(text, bookTitle = '', page = 1) {
  const formatted = `“${text}”\n— ${bookTitle || 'পড়াশোনা'} (Page ${page})`;
  try {
    await navigator.clipboard.writeText(formatted);
    showToast('Quote copied to clipboard.');
  } catch {
    showToast('Clipboard blocked by browser.');
  }
}

async function shareQuoteText(text, bookTitle = '', page = 1) {
  const formatted = `“${text}”\n— ${bookTitle || 'পড়াশোনা'} (Page ${page})`;
  if (navigator.share) {
    try {
      await navigator.share({ title: bookTitle || 'পড়াশোনা Quote', text: formatted });
      return;
    } catch {}
  }
  await copyQuoteText(text, bookTitle, page);
}

/* =========================================================
   BOOKMARKS
   ========================================================= */
async function toggleCurrentBookmark() {
  if (!state.activeBook) return;
  const existing = state.activeBookmarks.find((b) => Number(b.page) === Number(state.currentPage));
  if (existing) {
    await db.delete('bookmarks', existing.id);
    state.activeBookmarks = state.activeBookmarks.filter((b) => b.id !== existing.id);
    showToast(`Bookmark removed (Page ${state.currentPage}).`);
  } else {
    const bm = {
      id: uid('bm'),
      documentId: state.activeBook.id,
      page: state.currentPage,
      label: `Page ${state.currentPage}`,
      createdAt: Date.now()
    };
    await db.put('bookmarks', bm);
    state.activeBookmarks.push(bm);
    showToast(`Bookmarked Page ${state.currentPage}.`);
  }
  updateReaderHeaderCounters();
}

/* =========================================================
   MULTILINGUAL TTS & OCR
   ========================================================= */
async function getActivePagePlainText(pageNum) {
  if (!state.activeBook) return '';
  if (state.activeBook.format === 'pdf') {
    return await pdfCtrl.getPageText(pageNum);
  }
  return (state.activeFile?.pages || [])[pageNum - 1] || '';
}

async function toggleTtsDock() {
  const dock = $('ttsDock');
  const isHidden = dock.classList.contains('hidden');
  if (isHidden) {
    dock.classList.remove('hidden');
    const text = await getActivePagePlainText(state.currentPage);
    const resumeIdx = state.activeBook?.ttsResumePage === state.currentPage ? (state.activeBook.ttsResumeIdx || 0) : 0;
    const segs = ttsEngine.loadPageText(text, resumeIdx);
    if (!segs.length) {
      $('ttsLiveText').textContent = 'No readable text on this page. If scanned PDF, tap OCR Page.';
      return;
    }
    $('ttsLiveText').textContent = segs[resumeIdx]?.text || segs[0].text;
    ttsEngine.play();
  } else {
    ttsEngine.stop(false);
    dock.classList.add('hidden');
    clearTtsHighlight();
  }
}

function handleTtsSegmentChange(seg) {
  if (!seg) return;
  $('ttsLiveText').textContent = seg.text;
  $('ttsLangBadge').textContent = seg.lang === 'bn' ? 'BILINGUAL TTS · বাংলা (BN)' : 'BILINGUAL TTS · ENGLISH (EN)';

  if (state.activeBook) {
    state.activeBook.ttsResumePage = state.currentPage;
    state.activeBook.ttsResumeIdx = seg.index;
    db.put('books', state.activeBook).catch(() => {});
  }

  clearTtsHighlight();
  // Highlight active sentence in Reflowable view
  const reflowSpan = $('readerStage').querySelector(`.tts-sentence[data-sidx="${seg.index}"]`);
  if (reflowSpan) {
    reflowSpan.classList.add('active-sentence');
    reflowSpan.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  // Highlight matching words in PDF text layer
  const pageEl = $('readerStage').querySelector(`.page-frame[data-page="${state.currentPage}"]`);
  const spans = pageEl?.querySelectorAll('.text-layer span');
  if (spans && spans.length) {
    const words = seg.text.toLowerCase().split(/\s+/).filter((w) => w.length > 3).slice(0, 6);
    if (words.length) {
      spans.forEach((sp) => {
        const t = (sp.textContent || '').toLowerCase();
        if (words.some((w) => t.includes(w))) sp.classList.add('tts-spoken-span');
      });
    }
  }
}

function clearTtsHighlight() {
  $('readerStage').querySelectorAll('.active-sentence').forEach((el) => el.classList.remove('active-sentence'));
  $('readerStage').querySelectorAll('.tts-spoken-span').forEach((el) => el.classList.remove('tts-spoken-span'));
}

function updateTtsDockUi(ttsState) {
  const btn = $('ttsPlayPauseBtn');
  btn.innerHTML = ttsState.isPlaying ? `${iconHtml('pause')} Pause` : `${iconHtml('play')} Play`;
}

async function handleTtsPageComplete() {
  if (!state.activeBook || state.currentPage >= state.activeBook.totalPages) {
    showToast('Finished reading document.');
    return;
  }
  await goToPage(state.currentPage + 1);
  const text = await getActivePagePlainText(state.currentPage);
  ttsEngine.loadPageText(text, 0);
  ttsEngine.play();
}

async function runOcrOnCurrentPage() {
  if (!state.activeBook || state.activeBook.format !== 'pdf') return;
  const frame = $('readerStage').querySelector(`.page-frame[data-page="${state.currentPage}"]`);
  const canvas = frame?.querySelector('canvas.pdf-canvas');
  if (!canvas) return;
  try {
    const btn = $('ocrPageFloatBtn');
    btn.disabled = true;
    const text = await searchEngine.runOcrOnCanvas(canvas, (status) => {
      btn.textContent = status;
    });
    btn.disabled = false;
    btn.innerHTML = `${iconHtml('scan')} OCR Done`;
    if (text) {
      pdfCtrl.setOcrPageText(state.currentPage, text);
      await searchEngine.updatePageInIndex(state.activeBook.id, state.currentPage, text);
      showToast(`OCR extracted ${text.length} chars — now searchable & readable via TTS!`);
    } else {
      showToast('OCR completed, no text detected on this page.');
    }
  } catch (err) {
    $('ocrPageFloatBtn').disabled = false;
    $('ocrPageFloatBtn').innerHTML = `${iconHtml('scan')} OCR Page`;
    showToast(`OCR failed: ${err.message}`);
  }
}

/* =========================================================
   READER STUDIO SLIDE-OVER DRAWER (7 TABS)
   ========================================================= */
function openStudioDrawer(tab = 'settings') {
  state.drawerTab = tab;
  $('studioDrawerBackdrop').classList.remove('hidden');
  $('studioDrawer').classList.remove('hidden');
  $('drawerTabs').querySelectorAll('.dtab').forEach((b) => b.classList.toggle('active', b.dataset.dtab === tab));
  renderDrawerTab(tab);
}

function closeStudioDrawer() {
  $('studioDrawerBackdrop').classList.add('hidden');
  $('studioDrawer').classList.add('hidden');
}

async function renderDrawerTab(tab) {
  const body = $('drawerBody');
  if (tab === 'settings') {
    body.innerHTML = `
      <div class="field-group">
        <label class="field-label">Color Theme</label>
        <div class="chip-row" id="drawerThemeChips">
          ${['day', 'sepia', 'twilight', 'night'].map((t) =>
            `<button class="chip ${state.prefs.readerTheme === t ? 'active' : ''}" data-rtheme="${t}" type="button">${t.toUpperCase()}</button>`
          ).join('')}
        </div>
      </div>

      <div class="field-group">
        <label class="field-label">Reading Layout</label>
        <select id="drawerLayoutSel" class="select-input">
          <option value="horizontal" ${state.prefs.layoutMode === 'horizontal' ? 'selected' : ''}>Horizontal Single Page (Tap Flip)</option>
          <option value="spread" ${state.prefs.layoutMode === 'spread' ? 'selected' : ''}>Two-Page Landscape Spread</option>
          <option value="vertical" ${state.prefs.layoutMode === 'vertical' ? 'selected' : ''}>Continuous Virtualized Vertical Scroll</option>
        </select>
      </div>

      <div class="field-group">
        <label class="field-label"><span>Software Brightness Dimmer</span><span id="dimmerValLabel">${Math.round((1 - state.prefs.dimmer) * 100)}%</span></label>
        <input id="dimmerSlider" type="range" min="0" max="0.72" step="0.04" value="${state.prefs.dimmer}">
      </div>

      ${state.activeBook?.format !== 'pdf' ? `
        <div class="field-group">
          <label class="field-label"><span>Font Size</span><span>${state.prefs.fontSize}px</span></label>
          <input id="fontSizeSlider" type="range" min="14" max="30" step="1" value="${state.prefs.fontSize}">
        </div>
      ` : ''}

      <div class="setting-row">
        <div>
          <div class="setting-title">Tap Zones Page Flip</div>
          <div class="setting-desc">Tap right for Next, left for Prev, center for UI.</div>
        </div>
        <label class="toggle"><input id="togTapZones" type="checkbox" ${state.prefs.tapZonesEnabled ? 'checked' : ''}><span class="toggle-slider"></span></label>
      </div>

      <div class="setting-row">
        <div>
          <div class="setting-title">Smart Invert PDF in Night/Twilight</div>
          <div class="setting-desc">Reduces glare for late-night PDF reading.</div>
        </div>
        <label class="toggle"><input id="togInvertPdf" type="checkbox" ${state.prefs.invertPdf ? 'checked' : ''}><span class="toggle-slider"></span></label>
      </div>

      <div class="setting-row">
        <div>
          <div class="setting-title">Margin Auto-Crop (PDF)</div>
          <div class="setting-desc">Enlarges text area by trimming whitespace edges.</div>
        </div>
        <label class="toggle"><input id="togMarginCrop" type="checkbox" ${state.prefs.marginCrop ? 'checked' : ''}><span class="toggle-slider"></span></label>
      </div>

      <div class="setting-row">
        <div>
          <div class="setting-title">Keep Screen Awake (Wake Lock)</div>
          <div class="setting-desc">Requests screen stay-awake while reading (device-dependent).</div>
        </div>
        <label class="toggle"><input id="togWakeLock" type="checkbox" ${state.prefs.wakeLockEnabled ? 'checked' : ''}><span class="toggle-slider"></span></label>
      </div>
    `;

    body.querySelectorAll('[data-rtheme]').forEach((b) => {
      b.addEventListener('click', () => {
        state.prefs.readerTheme = b.dataset.rtheme;
        savePrefs();
        renderDrawerTab('settings');
      });
    });
    $('drawerLayoutSel').addEventListener('change', (e) => {
      state.prefs.layoutMode = e.target.value;
      savePrefs();
      renderActiveDocument();
    });
    $('dimmerSlider').addEventListener('input', (e) => {
      state.prefs.dimmer = Number(e.target.value);
      $('dimmerValLabel').textContent = `${Math.round((1 - state.prefs.dimmer) * 100)}%`;
      savePrefs();
    });
    $('fontSizeSlider')?.addEventListener('input', (e) => {
      state.prefs.fontSize = Number(e.target.value);
      savePrefs();
    });
    $('togTapZones').addEventListener('change', (e) => { state.prefs.tapZonesEnabled = e.target.checked; savePrefs(); });
    $('togInvertPdf').addEventListener('change', (e) => { state.prefs.invertPdf = e.target.checked; savePrefs(); renderActiveDocument(); });
    $('togMarginCrop').addEventListener('change', (e) => { state.prefs.marginCrop = e.target.checked; savePrefs(); renderActiveDocument(); });
    $('togWakeLock').addEventListener('change', (e) => {
      state.prefs.wakeLockEnabled = e.target.checked;
      savePrefs();
      if (e.target.checked) requestWakeLock(); else releaseWakeLock();
    });
    return;
  }

  if (tab === 'search') {
    body.innerHTML = `
      <div class="field-group">
        <input id="docSearchInput" class="text-input" placeholder="Search indexed text in this book…" value="${escapeHtml(state.activeSearchQuery)}">
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;flex-wrap:wrap;">
        <div style="display:flex;gap:10px;font-size:0.78rem;">
          <label><input id="srchCaseChk" type="checkbox" ${state.activeSearchOpts.caseSensitive ? 'checked' : ''}> Case (Aa)</label>
          <label><input id="srchWordChk" type="checkbox" ${state.activeSearchOpts.wholeWord ? 'checked' : ''}> Whole Word</label>
        </div>
        <div style="display:flex;gap:4px;">
          <button id="srchPrevMatchBtn" class="btn btn-ghost btn-sm" type="button">‹ Prev</button>
          <button id="srchNextMatchBtn" class="btn btn-ghost btn-sm" type="button">Next ›</button>
        </div>
      </div>
      <div id="docSearchStatus" style="font-size:0.78rem;color:var(--accent-gold);margin-bottom:10px;"></div>
      <div id="docSearchResults"></div>
    `;

    const runSearch = async () => {
      const q = $('docSearchInput').value;
      state.activeSearchQuery = q;
      state.activeSearchOpts = {
        caseSensitive: $('srchCaseChk').checked,
        wholeWord: $('srchWordChk').checked
      };
      const statusEl = $('docSearchStatus');
      const resEl = $('docSearchResults');
      if (!q.trim()) {
        statusEl.textContent = '';
        resEl.innerHTML = '';
        state.activeSearchRegex = null;
        renderActiveDocument();
        return;
      }

      statusEl.textContent = 'Searching reusable index…';
      const out = await searchEngine.search(
        state.activeBook,
        q,
        state.activeSearchOpts,
        (p) => getActivePagePlainText(p),
        (done, tot) => { statusEl.textContent = `Indexing pages (${done}/${tot})…`; }
      );
      if (out.cancelled) return;
      state.activeSearchRegex = out.regex;

      if (!out.totalOccurrences) {
        statusEl.textContent = 'No occurrences found. (Scanned PDF? Use OCR Page button.)';
        resEl.innerHTML = '';
        return;
      }

      statusEl.textContent = `${out.totalOccurrences} occurrence(s) across ${out.pageCount} page(s)`;
      let renderedLimit = 100;
      const renderMatchBatch = () => {
        const slice = out.matches.slice(0, renderedLimit);
        const cardsHtml = slice.map((m) => {
          const hl = escapeHtml(m.snippet).replace(out.regex, (s) => `<mark>${s}</mark>`);
          return `
            <div class="search-hit-card ${m.globalIndex === searchEngine.activeMatchIndex ? 'active' : ''}" data-match-idx="${m.globalIndex}">
              <div style="font-size:0.72rem;color:var(--accent-gold);margin-bottom:3px;">Page ${m.page} · Match #${m.globalIndex + 1}</div>
              <div style="font-size:0.82rem;line-height:1.45;">${hl}</div>
            </div>
          `;
        }).join('');
        const moreBtnHtml = renderedLimit < out.matches.length
          ? `<button id="srchLoadMoreBtn" class="btn btn-ghost btn-sm" style="width:100%;margin-top:6px;" type="button">Show more (${out.matches.length - renderedLimit} remaining)</button>`
          : '';
        resEl.innerHTML = cardsHtml + moreBtnHtml;
        resEl.querySelectorAll('[data-match-idx]').forEach((card) => {
          card.addEventListener('click', () => jumpToSearchMatch(Number(card.dataset.matchIdx)));
        });
        $('srchLoadMoreBtn')?.addEventListener('click', () => {
          renderedLimit += 100;
          renderMatchBatch();
        });
      };
      renderMatchBatch();
    };

    const jumpToSearchMatch = async (idx) => {
      const matches = searchEngine.lastResults;
      if (!matches.length) return;
      const wrapped = (idx + matches.length) % matches.length;
      searchEngine.activeMatchIndex = wrapped;
      const m = matches[wrapped];
      await goToPage(m.page);
      const frame = $('readerStage').querySelector(`.page-frame[data-page="${m.page}"]`);
      if (frame) {
        searchEngine.highlightMatchesOnPdfPage(frame, state.activeSearchQuery, state.activeSearchOpts, m.pageOccurrence);
      }
      $('docSearchResults')?.querySelectorAll('.search-hit-card').forEach((c) => {
        c.classList.toggle('active', Number(c.dataset.matchIdx) === wrapped);
      });
      $('docSearchStatus').textContent = `Match ${wrapped + 1} of ${matches.length} (Page ${m.page})`;
    };

    let debounce = null;
    $('docSearchInput').addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(runSearch, 220);
    });
    $('srchCaseChk').addEventListener('change', runSearch);
    $('srchWordChk').addEventListener('change', runSearch);
    $('srchPrevMatchBtn').addEventListener('click', () => jumpToSearchMatch(searchEngine.activeMatchIndex - 1));
    $('srchNextMatchBtn').addEventListener('click', () => jumpToSearchMatch(searchEngine.activeMatchIndex + 1));
    if (state.activeSearchQuery) runSearch();
    return;
  }

  if (tab === 'thumbs') {
    const total = state.activeBook?.totalPages || 1;
    body.innerHTML = `<div id="thumbGrid" class="thumb-grid"></div>`;
    const grid = $('thumbGrid');
    for (let p = 1; p <= Math.min(total, 120); p++) {
      const item = document.createElement('div');
      item.className = `thumb-item ${p === state.currentPage ? 'active' : ''}`;
      item.innerHTML = state.activeBook.format === 'pdf'
        ? `<canvas data-tpage="${p}"></canvas><div class="thumb-label">Page ${p}</div>`
        : `<div style="padding:18px 8px;font-family:var(--font-serif);font-size:0.82rem;color:var(--text-secondary);">Page ${p}</div>`;
      item.addEventListener('click', () => { goToPage(p); closeStudioDrawer(); });
      grid.appendChild(item);
    }
    if (state.activeBook.format === 'pdf') {
      const io = new IntersectionObserver((entries) => {
        for (const en of entries) {
          if (en.isIntersecting) {
            const c = en.target;
            io.unobserve(c);
            pdfCtrl.renderThumbnail(c, Number(c.dataset.tpage)).catch(() => {});
          }
        }
      }, { root: body, rootMargin: '120px' });
      grid.querySelectorAll('canvas[data-tpage]').forEach((c) => io.observe(c));
    }
    return;
  }

  if (tab === 'toc') {
    body.innerHTML = `<div style="font-size:0.84rem;color:var(--text-muted);">Loading table of contents…</div>`;
    let items = [];
    if (state.activeBook.format === 'pdf') {
      items = await pdfCtrl.getOutline();
    } else {
      (state.activeFile.pages || []).forEach((txt, i) => {
        const m = txt.match(/^#\s+(.+)$/m);
        if (m) items.push({ title: m[1], page: i + 1, depth: 0 });
      });
    }
    if (!items.length) {
      body.innerHTML = `<div class="empty-state">No embedded Table of Contents in this document.</div>`;
      return;
    }
    body.innerHTML = items.map((it) => `
      <button class="search-hit-card" style="width:100%;text-align:left;padding-left:${12 + it.depth * 14}px;" data-toc-page="${it.page || 1}" type="button">
        <div style="display:flex;justify-content:space-between;gap:8px;">
          <span>${escapeHtml(it.title)}</span>
          <span style="color:var(--accent-gold);font-size:0.76rem;">p.${it.page || '?'}</span>
        </div>
      </button>
    `).join('');
    body.querySelectorAll('[data-toc-page]').forEach((b) => {
      b.addEventListener('click', () => { goToPage(Number(b.dataset.tocPage)); closeStudioDrawer(); });
    });
    return;
  }

  if (tab === 'bookmarks') {
    if (!state.activeBookmarks.length) {
      body.innerHTML = `<div class="empty-state">No bookmarks yet. Tap the bookmark icon in the top bar to save any page.</div>`;
      return;
    }
    const sorted = [...state.activeBookmarks].sort((a, b) => a.page - b.page);
    body.innerHTML = sorted.map((bm) => `
      <div class="search-hit-card" style="display:flex;justify-content:space-between;align-items:center;" data-bm-page="${bm.page}">
        <div>
          <div style="font-weight:600;">Page ${bm.page}</div>
          <div style="font-size:0.74rem;color:var(--text-muted);">${new Date(bm.createdAt).toLocaleDateString()}</div>
        </div>
        <button class="icon-btn" data-del-bm="${bm.id}" type="button">${iconHtml('trash')}</button>
      </div>
    `).join('');
    body.querySelectorAll('[data-bm-page]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-del-bm]')) return;
        goToPage(Number(card.dataset.bmPage));
        closeStudioDrawer();
      });
    });
    body.querySelectorAll('[data-del-bm]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await db.delete('bookmarks', btn.dataset.delBm);
        state.activeBookmarks = state.activeBookmarks.filter((x) => x.id !== btn.dataset.delBm);
        updateReaderHeaderCounters();
        renderDrawerTab('bookmarks');
      });
    });
    return;
  }

  if (tab === 'quotes') {
    if (!state.activeAnnotations.length) {
      body.innerHTML = `<div class="empty-state">Select any passage on the page to highlight, add notes, or create a Quote Card.</div>`;
      return;
    }
    const sorted = [...state.activeAnnotations].sort((a, b) => a.page - b.page);
    body.innerHTML = sorted.map((a) => `
      <div class="editorial-card quote-card-item" data-color="${a.color}" style="margin-bottom:10px;padding:12px;">
        <div class="quote-text" style="font-size:0.88rem;">“${escapeHtml(a.text)}”</div>
        ${a.note ? `<div class="quote-note">${escapeHtml(a.note)}</div>` : ''}
        <div class="quote-meta-row">
          <span>Page ${a.page} · ${a.type}</span>
          <button class="btn btn-ghost btn-sm" data-jump-ann="${a.page}" type="button">Go to Page</button>
        </div>
      </div>
    `).join('');
    body.querySelectorAll('[data-jump-ann]').forEach((b) => {
      b.addEventListener('click', () => { goToPage(Number(b.dataset.jumpAnn)); closeStudioDrawer(); });
    });
    return;
  }

  if (tab === 'tts') {
    const v = ttsEngine.getVoicesByLang();
    const mkOpts = (list, selected) => [
      `<option value="">Auto-detect best voice</option>`,
      ...list.map((vo) => `<option value="${escapeHtml(vo.voiceURI)}" ${selected === vo.voiceURI ? 'selected' : ''}>${escapeHtml(vo.name)} (${vo.lang})</option>`)
    ].join('');

    body.innerHTML = `
      <div class="field-group">
        <label class="field-label">Preferred English Voice</label>
        <select id="ttsEnVoiceSel" class="select-input">${mkOpts(v.en.length ? v.en : v.all, state.prefs.ttsEnVoice)}</select>
      </div>
      <div class="field-group">
        <label class="field-label">Preferred Bengali (বাংলা) Voice</label>
        <select id="ttsBnVoiceSel" class="select-input">${mkOpts(v.bn.length ? v.bn : v.all, state.prefs.ttsBnVoice)}</select>
      </div>
      <div class="field-group">
        <label class="field-label"><span>Reading Speed</span><span>${state.prefs.ttsRate}x</span></label>
        <input id="ttsRateDrawer" type="range" min="0.5" max="2.5" step="0.1" value="${state.prefs.ttsRate}">
      </div>
      <div class="setting-row">
        <div>
          <div class="setting-title">Continuous Auto-Page Turn</div>
          <div class="setting-desc">Automatically advance to the next page when finished.</div>
        </div>
        <label class="toggle"><input id="togTtsCont" type="checkbox" ${state.prefs.ttsContinuous ? 'checked' : ''}><span class="toggle-slider"></span></label>
      </div>
      <div style="margin-top:14px;">
        <button id="drawerStartTtsBtn" class="btn btn-primary" style="width:100%;" type="button">Launch Bilingual TTS Dock</button>
      </div>
    `;
    $('ttsEnVoiceSel').addEventListener('change', (e) => { state.prefs.ttsEnVoice = e.target.value; savePrefs(); });
    $('ttsBnVoiceSel').addEventListener('change', (e) => { state.prefs.ttsBnVoice = e.target.value; savePrefs(); });
    $('ttsRateDrawer').addEventListener('input', (e) => { state.prefs.ttsRate = Number(e.target.value); savePrefs(); ttsEngine.setRate(state.prefs.ttsRate); });
    $('togTtsCont').addEventListener('change', (e) => { state.prefs.ttsContinuous = e.target.checked; savePrefs(); });
    $('drawerStartTtsBtn').addEventListener('click', () => { closeStudioDrawer(); toggleTtsDock(); });
  }
}

/* =========================================================
   QUOTES DIRECTORY, VOCABULARY & FLASHCARDS, STATS
   ========================================================= */
async function renderQuotesDirectory() {
  const [annotations, books] = await Promise.all([db.getAll('annotations'), db.getAll('books')]);
  const bookMap = new Map(books.map((b) => [b.id, b]));

  const filtered = annotations.filter((a) => {
    if (state.quoteColorFilter !== 'all' && a.color !== state.quoteColorFilter) return false;
    if (state.globalSearch) {
      const b = bookMap.get(a.documentId);
      const hay = `${a.text} ${a.note || ''} ${b?.title || ''}`.toLowerCase();
      if (!hay.includes(state.globalSearch)) return false;
    }
    return true;
  }).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  const container = $('quotesList');
  if (!filtered.length) {
    container.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">No quotes saved yet. Select text while reading any book to capture geometric highlights and notes.</div>`;
    return;
  }

  container.innerHTML = filtered.map((a) => {
    const book = bookMap.get(a.documentId);
    return `
      <div class="editorial-card quote-card-item" data-color="${a.color}">
        <div class="quote-text">“${escapeHtml(a.text)}”</div>
        ${a.note ? `<div class="quote-note">${escapeHtml(a.note)}</div>` : ''}
        <div class="quote-meta-row">
          <span><strong>${escapeHtml(book?.title || 'Document')}</strong> · Page ${a.page}</span>
          <span>${new Date(a.createdAt).toLocaleDateString()}</span>
        </div>
        <div class="card-actions">
          <button class="btn btn-ghost btn-sm" data-q-open="${a.documentId}" data-q-page="${a.page}" type="button">Open</button>
          <button class="btn btn-ghost btn-sm" data-q-copy="${a.id}" type="button">Copy</button>
          <button class="btn btn-ghost btn-sm" data-q-share="${a.id}" type="button">Share</button>
          <button class="btn btn-gold btn-sm" data-q-card="${a.id}" type="button">Quote Card</button>
          <button class="btn btn-danger btn-sm" data-q-del="${a.id}" type="button">Delete</button>
        </div>
      </div>
    `;
  }).join('');

  const byId = new Map(filtered.map((a) => [a.id, a]));
  container.querySelectorAll('[data-q-open]').forEach((b) => b.addEventListener('click', () => openBookInReader(b.dataset.qOpen, Number(b.dataset.qPage))));
  container.querySelectorAll('[data-q-copy]').forEach((b) => b.addEventListener('click', () => {
    const a = byId.get(b.dataset.qCopy);
    if (a) copyQuoteText(a.text, bookMap.get(a.documentId)?.title, a.page);
  }));
  container.querySelectorAll('[data-q-share]').forEach((b) => b.addEventListener('click', () => {
    const a = byId.get(b.dataset.qShare);
    if (a) shareQuoteText(a.text, bookMap.get(a.documentId)?.title, a.page);
  }));
  container.querySelectorAll('[data-q-card]').forEach((b) => b.addEventListener('click', () => {
    const a = byId.get(b.dataset.qCard);
    const bk = a ? bookMap.get(a.documentId) : null;
    if (a) openQuoteCardModal({ text: a.text, note: a.note, bookTitle: bk?.title || '', author: bk?.author || '', page: a.page, color: a.color });
  }));
  container.querySelectorAll('[data-q-del]').forEach((b) => b.addEventListener('click', async () => {
    await db.delete('annotations', b.dataset.qDel);
    await refreshAllViews();
    showToast('Quote removed.');
  }));
}

async function openDictionaryModal(initialWord = '') {
  openModal('শব্দকোষ · Dictionary & Translator', `
    <div style="display:flex;gap:8px;margin-bottom:14px;">
      <input id="dictLookupInput" class="text-input" placeholder="Enter English or বাংলা word…" value="${escapeHtml(initialWord)}">
      <button id="dictRunBtn" class="btn btn-primary" type="button">Search</button>
    </div>
    <div id="dictResultArea" style="min-height:110px;"></div>
  `, [
    { label: 'Close', cls: 'btn-ghost', onClick: (c) => c() }
  ]);

  const executeLookup = async (word) => {
    const area = $('dictResultArea');
    if (!word.trim()) {
      area.innerHTML = `<div style="font-size:0.85rem;color:var(--text-muted);">Type any English or Bengali word for instant meaning, IPA, synonyms, Bengali meaning, or Google lookup.</div>`;
      return;
    }
    area.innerHTML = `<div style="font-size:0.85rem;color:var(--accent-gold);">Looking up “${escapeHtml(word)}”…</div>`;
    const res = await lookupWord(word);
    area.innerHTML = `
      <div class="editorial-card" style="margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div>
            <div style="font-family:var(--font-serif);font-size:1.35rem;font-weight:700;color:var(--accent-gold);">${escapeHtml(res.word)}</div>
            <div style="font-size:0.8rem;color:var(--text-muted);">${escapeHtml(res.phonetic || '')} · ${res.lang === 'bn' ? 'বাংলা' : 'English'} · ${escapeHtml(res.source)}</div>
          </div>
          ${res.audioUrl ? `<button id="playPronAudioBtn" class="btn btn-ghost btn-sm" type="button">${iconHtml('volume')} Pronounce</button>` : ''}
        </div>
        ${res.bnMeaning ? `<div style="font-size:0.96rem;color:var(--text-primary);"><strong>বাংলা অর্থ:</strong> ${escapeHtml(res.bnMeaning)}</div>` : ''}
        ${res.definitions.length ? `<ul style="margin:4px 0;padding-left:18px;font-size:0.86rem;line-height:1.55;">${res.definitions.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>` : `<div style="font-size:0.84rem;color:var(--text-secondary);">No offline/API entry found — use Google Meaning or Translate below and add your own meaning.</div>`}
        ${res.synonyms.length ? `<div style="font-size:0.78rem;color:var(--text-secondary);"><strong>Synonyms:</strong> ${escapeHtml(res.synonyms.join(', '))}</div>` : ''}
        ${res.antonyms.length ? `<div style="font-size:0.78rem;color:var(--text-secondary);"><strong>Antonyms:</strong> ${escapeHtml(res.antonyms.join(', '))}</div>` : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">
          <a class="btn btn-ghost btn-sm" href="${getGoogleMeaningUrl(res.word)}" target="_blank" rel="noopener">Google Meaning ↗</a>
          <a class="btn btn-ghost btn-sm" href="${getGoogleTranslateUrl(res.word)}" target="_blank" rel="noopener">Google Translate ↗</a>
        </div>
      </div>

      <div class="field-group">
        <label class="field-label">Save to Personal Vocabulary (Edit meaning if desired)</label>
        <input id="saveVocabBn" class="text-input" placeholder="Bengali meaning / বাংলা অর্থ" value="${escapeHtml(res.bnMeaning || '')}" style="margin-bottom:6px;">
        <input id="saveVocabDef" class="text-input" placeholder="English definition / note" value="${escapeHtml(res.definitions[0] || '')}">
      </div>
      <button id="saveVocabConfirmBtn" class="btn btn-gold" style="width:100%;" type="button">Save to My Vocabulary &amp; Flashcards</button>
    `;

    $('playPronAudioBtn')?.addEventListener('click', () => new Audio(res.audioUrl).play().catch(() => {}));
    $('saveVocabConfirmBtn').addEventListener('click', async () => {
      await saveVocabEntry({
        word: res.word,
        lang: res.lang,
        phonetic: res.phonetic,
        bnMeaning: $('saveVocabBn').value.trim(),
        meaning: $('saveVocabDef').value.trim(),
        bookTitle: state.activeBook?.title || '',
        example: res.examples[0] || ''
      });
      await refreshAllViews();
      showToast(`Saved “${res.word}” to vocabulary!`);
    });
  };

  $('dictRunBtn').addEventListener('click', () => executeLookup($('dictLookupInput').value));
  $('dictLookupInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') executeLookup($('dictLookupInput').value); });
  if (initialWord) executeLookup(initialWord);
}

async function renderVocabDirectory() {
  const vocab = await db.getAll('vocab');
  const now = Date.now();
  const filtered = vocab.filter((v) => {
    if (state.vocabLangFilter === 'en' && v.lang !== 'en') return false;
    if (state.vocabLangFilter === 'bn' && v.lang !== 'bn') return false;
    if (state.vocabLangFilter === 'due' && (v.nextReviewAt || 0) > now) return false;
    if (state.globalSearch) {
      const hay = `${v.word} ${v.meaning || ''} ${v.bnMeaning || ''}`.toLowerCase();
      if (!hay.includes(state.globalSearch)) return false;
    }
    return true;
  }).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  const list = $('vocabList');
  if (!filtered.length) {
    list.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">Your personal dictionary is empty. Select any word while reading or tap <strong>Lookup Word</strong> above.</div>`;
    return;
  }

  list.innerHTML = filtered.map((v) => `
    <div class="editorial-card">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
        <div>
          <div style="font-family:var(--font-serif);font-size:1.18rem;font-weight:700;color:var(--accent-gold);">${escapeHtml(v.word)}</div>
          <div style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(v.phonetic || '')} · ${v.lang === 'bn' ? 'বাংলা' : 'EN'} · Box ${v.box || 1}/5</div>
        </div>
        <button class="icon-btn" data-del-vocab="${v.id}" type="button">${iconHtml('trash')}</button>
      </div>
      ${v.bnMeaning ? `<div style="font-size:0.92rem;"><strong>বাংলা:</strong> ${escapeHtml(v.bnMeaning)}</div>` : ''}
      ${v.meaning ? `<div style="font-size:0.86rem;color:var(--text-secondary);">${escapeHtml(v.meaning)}</div>` : ''}
      <div class="card-actions">
        <a class="btn btn-ghost btn-sm" href="${getGoogleMeaningUrl(v.word)}" target="_blank" rel="noopener">Google ↗</a>
        <a class="btn btn-ghost btn-sm" href="${getGoogleTranslateUrl(v.word)}" target="_blank" rel="noopener">Translate ↗</a>
      </div>
    </div>
  `).join('');

  list.querySelectorAll('[data-del-vocab]').forEach((b) => {
    b.addEventListener('click', async () => {
      await db.delete('vocab', b.dataset.delVocab);
      await refreshAllViews();
      showToast('Word removed.');
    });
  });
}

async function startFlashcardsSession() {
  const vocab = await db.getAll('vocab');
  if (!vocab.length) {
    showToast('Save a few words first to practice flashcards!');
    return;
  }
  const now = Date.now();
  const due = vocab.filter((v) => (v.nextReviewAt || 0) <= now);
  const deck = due.length ? due : vocab;
  let idx = 0;
  let revealed = false;

  const renderCard = () => {
    if (idx >= deck.length) {
      openModal('Flashcards Complete!', `<div style="text-align:center;padding:24px 0;font-size:1rem;">You reviewed ${deck.length} vocabulary card(s). Great reading session!</div>`, [
        { label: 'Done', cls: 'btn-primary', onClick: (c) => { c(); renderVocabDirectory(); } }
      ]);
      return;
    }
    const card = deck[idx];
    openModal(`Flashcards (${idx + 1} / ${deck.length})`, `
      <div id="fcStage" class="flashcard-stage">
        <div class="eyebrow">${card.lang === 'bn' ? 'বাংলা → English' : 'English → বাংলা'} · Tap to Flip</div>
        <div class="fc-word">${escapeHtml(card.word)}</div>
        ${card.phonetic ? `<div style="font-size:0.85rem;color:var(--text-muted);">${escapeHtml(card.phonetic)}</div>` : ''}
        ${revealed ? `
          <div style="width:100%;height:1px;background:var(--border-subtle);margin:6px 0;"></div>
          ${card.bnMeaning ? `<div class="fc-meaning"><strong>${escapeHtml(card.bnMeaning)}</strong></div>` : ''}
          ${card.meaning ? `<div style="font-size:0.9rem;color:var(--text-secondary);">${escapeHtml(card.meaning)}</div>` : ''}
        ` : `<div style="font-size:0.82rem;color:var(--text-muted);margin-top:8px;">Tap card to reveal meaning</div>`}
      </div>
    `, revealed ? [
      { label: 'Again', cls: 'btn-danger', onClick: async () => { await rateFlashcard(card, 'again'); idx++; revealed = false; renderCard(); } },
      { label: 'Good', cls: 'btn-gold', onClick: async () => { await rateFlashcard(card, 'good'); idx++; revealed = false; renderCard(); } },
      { label: 'Easy', cls: 'btn-primary', onClick: async () => { await rateFlashcard(card, 'easy'); idx++; revealed = false; renderCard(); } }
    ] : [
      { label: 'Show Meaning', cls: 'btn-primary', onClick: () => { revealed = true; renderCard(); } }
    ]);

    $('fcStage')?.addEventListener('click', () => {
      if (!revealed) { revealed = true; renderCard(); }
    });
  };

  renderCard();
}

async function renderStatsDashboard() {
  const data = await getReadingDashboardData();
  $('statsContainer').innerHTML = renderStatsViewHtml(data);
}

// Launch App
init();
