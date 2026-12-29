/**
 * পড়াশোনা (Porashona) v4.0.9 — Main PWA Controller
 * Fixes & Upgrades:
 * 1. Exact filename title preservation + monotonic open token + About Document sheet with SHA-1
 * 2. Full Screen Rotation (Orientation Lock Bar + Native 0/90/180/270° Page Rotation + Auto-Refit on resize/orientationchange)
 * 3. Low-Storage Architecture (Quick Open 0-Storage RAM mode, Per-Book Offload Binary, RAM-first Search, Storage Cleanup Manager)
 * 4. Full Studio Suite: Camera/Photo HD Scanner, PDF Creator/Converter/Merger, Page Organizer & Extraction,
 *    AcroForm Filler, Interactive PDF Editor (Text, Image, eSign Signature, Ink, Stamps, Redaction, Audio Notes, Undo/Redo),
 *    Non-blocking Floating Sticky Notes with Replies, Customizable Quick Tools, Go-to-Page, PDF Reflow, Tabs & AI Assistant.
 */
import { hydrateIcons, iconHtml } from './icons.js';
import { db, uid, isSafeImageDataUrl } from './db.js';
import { precacheOfflineEngines, getVendorStatus } from './vendor-loader.js';
import { DEMO_BOOKS } from './demo-content.js';
import { PdfDocumentController, paginatePlainText, renderReflowHtml, escapeHtml, computeSha1Hex } from './pdf-engine.js';
import { captureSelectionGeometry, renderAnnotationsOnPage, renderQuoteCardCanvas, rotateRect, COLOR_PALETTE } from './annotation-engine.js';
import { PdfEditManager, exportFullEditedPdf, saveReusableSignature } from './pdf-editor.js';
import {
  normalizeImageToDataUrl,
  enhanceScanCanvas,
  buildPdfFromImageDataUrls,
  createBlankPdf,
  convertTextToPdf,
  mergePdfBuffers,
  rebuildPdfWithPagePlan,
  extractPagesToNewPdf,
  inspectPdfFormFields,
  saveFilledPdfForm,
  downloadConvertedDocument
} from './pdf-studio-tools.js';
import { runAiTask, runAiDocumentSummary, getAiChatHistory, appendAiChatMessage, DEFAULT_GEMINI_MODEL, SUPPORTED_GEMINI_MODELS } from './ai-assistant.js';
import { DocumentSearchEngine } from './search-engine.js';
import { BilingualTtsEngine } from './tts-engine.js';
import { lookupWord, saveVocabEntry, rateFlashcard, getGoogleMeaningUrl, getGoogleTranslateUrl, normalizeBengaliPdfText, looksLikeCorruptedBengali } from './vocab-engine.js';
import { exportFullLibraryZip, buildFullLibraryZipBlob, estimateBackupBytes, inspectBackupZip, applyBackupRestore, exportQuotesMarkdown } from './backup-engine.js';
import { vaultSession, logAuditEvent } from './vault-engine.js';
import { initProV4Suite } from './pro-v4-suite.js';
import { recordReadingActivity, getReadingDashboardData, renderStatsViewHtml } from './stats-engine.js';

const $ = (id) => document.getElementById(id);
let proV4Suite = null;
let activeMutationCount = 0;

const ALL_CUSTOM_TOOLS = [
  { id: 'text', label: 'Text', icon: 'textTool', pdfOnly: true },
  { id: 'ink', label: 'Draw', icon: 'pen', pdfOnly: true },
  { id: 'signature', label: 'eSign', icon: 'signature', pdfOnly: true },
  { id: 'image', label: 'Image', icon: 'image', pdfOnly: true },
  { id: 'stamp', label: 'Stamp', icon: 'stamp', pdfOnly: true },
  { id: 'cover', label: 'Cover', icon: 'redact', pdfOnly: true },
  { id: 'audio', label: 'Voice', icon: 'mic', pdfOnly: true },
  { id: 'note', label: 'Note', icon: 'note', pdfOnly: false },
  { id: 'goto', label: 'Go Page', icon: 'pages', pdfOnly: false },
  { id: 'organize', label: 'Pages', icon: 'grid', pdfOnly: true },
  { id: 'reflow', label: 'Reflow', icon: 'reflow', pdfOnly: true },
  { id: 'rotate90', label: 'Rotate', icon: 'rotate', pdfOnly: true },
  { id: 'ruler', label: 'Ruler', icon: 'reflow', pdfOnly: false },
  { id: 'autoscroll', label: 'AutoScroll', icon: 'play', pdfOnly: false },
  { id: 'snapshot', label: 'Snap', icon: 'camera', pdfOnly: true },
  { id: 'undo', label: 'Undo', icon: 'undo', pdfOnly: true },
  { id: 'redo', label: 'Redo', icon: 'redo', pdfOnly: true }
];

const DEFAULT_PREFS = {
  uiTheme: 'indigo',
  readerTheme: 'day',
  layoutMode: 'horizontal',
  zoom: 1.0,
  fontSize: 19,
  lineHeight: 1.85,
  dimmer: 0,
  amberFilter: 0,
  readingRulerEnabled: false,
  invertPdf: true,
  marginCrop: false,
  tapZonesEnabled: true,
  wakeLockEnabled: false,
  persistSearchIndex: false,
  ttsRate: 1.0,
  ttsEnVoice: '',
  ttsBnVoice: '',
  ttsContinuous: true,
  listView: false,
  orientationPref: 'auto',
  customTools: ['text', 'ink', 'signature', 'note', 'goto', 'organize', 'undo']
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
  openRequestToken: 0,
  activeBook: null,
  activeFile: null,
  isQuickMode: false,
  ephemeralDocs: new Map(), // id -> { book, file } for 0-storage Quick Open!
  openTabs: [],             // [{ id, title }]
  currentPage: 1,
  pageRotation: 0,          // 0 | 90 | 180 | 270
  reflowPdfMode: false,
  chromeVisible: true,
  panLocked: false,
  touchLocked: false,
  drawerTab: 'settings',
  activeSearchQuery: '',
  activeSearchOpts: { caseSensitive: false, wholeWord: false },
  activeSearchRegex: null,
  activeSelection: null,
  activeAnnotations: [],
  activeEdits: [],
  activeBookmarks: [],
  floatingNoteTarget: null, // { mode: 'new' | 'edit', selection?, ann? }
  pendingRelinkBookId: null,
  pendingImagePlacement: null,
  wakeLockSentinel: null,
  readingTimerInterval: null,
  deferredInstallPrompt: null,
  scannerStream: null,
  activeVoiceRecorder: null,
  activeVoiceStream: null,
  modalSessionId: 0,
  visitedScrollPages: new Set(),
  zoomDebounceTimer: null,
  jumpHistory: [],
  autoScrollActive: false,
  autoScrollRaf: null,
  autoScrollSpeed: 0.9,
  aiSummaryAbortCtrl: null,
  renderGeneration: 0
};

const pdfCtrl = new PdfDocumentController();
const editMgr = new PdfEditManager();
const searchEngine = new DocumentSearchEngine();
const ttsEngine = new BilingualTtsEngine({
  onSegmentChange: (seg) => handleTtsSegmentChange(seg),
  onStateChange: (ttsState) => updateTtsDockUi(ttsState),
  onPageComplete: () => handleTtsPageComplete(),
  onSleepTick: (label) => { $('ttsSleepBadge').textContent = label; },
  onSleepComplete: () => showToast('Sleep timer finished — TTS paused.')
});

/* =========================================================
   UTILITIES, FORMATTERS & MODALS
   ========================================================= */
function formatBytes(bytes = 0) {
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function showToast(msg, ms = 2700) {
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

function stopVoiceRecorder() {
  try {
    if (state.activeVoiceRecorder && state.activeVoiceRecorder.state !== 'inactive') {
      state.activeVoiceRecorder.stop();
    }
  } catch {}
  state.activeVoiceRecorder = null;
  if (state.activeVoiceStream) {
    state.activeVoiceStream.getTracks().forEach((t) => t.stop());
    state.activeVoiceStream = null;
  }
}

function openModal(title, bodyHtml, footButtons = []) {
  stopScannerCamera();
  stopVoiceRecorder();
  state.modalSessionId++;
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
  state.modalSessionId++;
  stopScannerCamera();
  stopVoiceRecorder();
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
  if ($('amberVeil')) $('amberVeil').style.opacity = String(state.prefs.amberFilter || 0);
  if ($('readingRuler')) {
    const inReader = !$('readerOverlay').classList.contains('hidden');
    $('readingRuler').classList.toggle('hidden', !(inReader && state.prefs.readingRulerEnabled));
  }
  if ($('orientationBar')) {
    const prefMode = state.prefs.orientationPref || 'auto';
    $('orientationBar').querySelectorAll('[data-orient]').forEach((b) => {
      if (b.dataset.orient !== 'rotate90') b.classList.toggle('active', b.dataset.orient === prefMode);
    });
  }
  $('booksGrid').classList.toggle('list-mode', Boolean(state.prefs.listView));
  $('toggleViewModeBtn').innerHTML = iconHtml(state.prefs.listView ? 'grid' : 'list');
  $('zoomLabel').textContent = `${Math.round(state.prefs.zoom * 100)}%`;
  const modeNames = { horizontal: 'Horizontal', spread: '2-Page Spread', vertical: 'Vertical Scroll' };
  $('layoutModeLabel').textContent = modeNames[state.prefs.layoutMode] || 'Horizontal';
  searchEngine.persistToDisk = Boolean(state.prefs.persistSearchIndex);
  ttsEngine.rate = state.prefs.ttsRate;
  ttsEngine.enVoiceUri = state.prefs.ttsEnVoice;
  ttsEngine.bnVoiceUri = state.prefs.ttsBnVoice;
  ttsEngine.continuousPages = state.prefs.ttsContinuous;
  $('ttsRateQuick').value = String(state.prefs.ttsRate);
}

/* =========================================================
   BOOT, SERVICE WORKER & RESIZE / ROTATION AUTO-REFIT
   ========================================================= */
async function handleZipRestoreFile(file) {
  try {
      $('backupProgressText').textContent = 'Validating ZIP backup…';
      const parsed = await inspectBackupZip(file);
      $('backupProgressText').textContent = '';
      openModal('Restore Backup Preview', `
        <div class="editorial-card" style="margin-bottom:12px;">
          <div class="eyebrow">Validated Schema v${parsed.manifest.schemaVersion}</div>
          <div style="font-size:0.86rem;line-height:1.7;">
            <div><strong>Exported:</strong> ${new Date(parsed.summary.exportedAt).toLocaleString()}</div>
            <div><strong>Books:</strong> ${parsed.summary.books} (${parsed.summary.documents} files${parsed.summary.vaultDocuments ? ` · ${parsed.summary.vaultDocuments} 🔒 vaulted` : ''})</div>
            <div><strong>Quotes:</strong> ${parsed.summary.annotations} · <strong>PDF Edits:</strong> ${parsed.summary.edits}</div>
            ${!parsed.summary.vaultDocuments ? `<div style="font-size:0.78rem;color:var(--accent-sage);margin-top:4px;">Local encrypted Vault items are safely preserved during restore.</div>` : ''}
            <div><strong>Bookmarks:</strong> ${parsed.summary.bookmarks} · <strong>Vocabulary:</strong> ${parsed.summary.vocab}</div>
          </div>
        </div>
        <p style="font-size:0.84rem;color:var(--text-secondary);margin:0;">
          Choose <strong>Merge</strong> to safely add backup contents, or <strong>Replace All</strong> for an atomic transaction restore.
        </p>
      `, [
        { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
        {
          label: 'Replace All', cls: 'btn-danger', onClick: async (c) => {
            c();
            try {
              await applyBackupRestore(parsed, 'replace', (m) => { $('backupProgressText').textContent = m; });
              const restoredPrefs = await db.getSetting('prefs', null);
              if (restoredPrefs) { state.prefs = { ...DEFAULT_PREFS, ...restoredPrefs }; applyPrefsToDom(); }
              await refreshAllViews();
              showToast('Full library replaced from backup.');
            } catch (err2) {
              $('backupProgressText').textContent = '';
              showToast(`Restore failed: ${err2.message}`);
            }
          }
        },
        {
          label: 'Merge (Recommended)', cls: 'btn-primary', onClick: async (c) => {
            c();
            try {
              await applyBackupRestore(parsed, 'merge', (m) => { $('backupProgressText').textContent = m; });
              const restoredPrefs = await db.getSetting('prefs', null);
              if (restoredPrefs) { state.prefs = { ...DEFAULT_PREFS, ...restoredPrefs }; applyPrefsToDom(); }
              await refreshAllViews();
              showToast('Backup merged into library!');
            } catch (err2) {
              $('backupProgressText').textContent = '';
              showToast(`Restore failed: ${err2.message}`);
            }
          }
        }
      ]);
    } catch (err) {
      $('backupProgressText').textContent = '';
      showToast(`Restore error: ${err.message}`);
    }
}

async function init() {
  hydrateIcons(document);
  const savedPrefs = await db.getSetting('prefs', null);
  if (savedPrefs) state.prefs = { ...DEFAULT_PREFS, ...savedPrefs };
  applyPrefsToDom();

  await seedStarterLibraryIfEmpty();
  bindGlobalEvents();
  bindReaderGestures();
  bindViewportRotationListeners();
  bindSensorAutoRotate();
  await registerServiceWorkerAndPwa();
  await refreshAllViews();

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

  // Initialize Unified Pro v4.0.0 Security & Toolkit Suite
  proV4Suite = initProV4Suite({
    showToast,
    getActiveBook: () => state.activeBook,
    getActiveFile: () => state.activeFile,
    persistActivePdfBuffer: async (newBuf, toastMsg) => {
      if (!state.activeBook || !state.activeFile) return;
      activeMutationCount += 1;
      try {
        state.activeFile.binary = newBuf;
        if (!state.activeBook.ephemeral) {
          if (state.activeBook.inVault && vaultSession.isUnlocked()) {
            await vaultSession.encryptBookIntoVault(state.activeBook, state.activeFile);
          } else {
            await db.put('files', state.activeFile);
          }
        }
        await openBookInReader(state.activeBook.id, state.currentPage);
        showToast(toastMsg || 'PDF updated.');
      } finally {
        activeMutationCount = Math.max(0, activeMutationCount - 1);
      }
    },
    refreshLibrary: async () => { await refreshAllViews(); },
    exportPlainZipBlob: async () => {
      activeMutationCount += 1;
      try {
        const { blob } = await buildFullLibraryZipBlob((msg) => {
          const elMsg = $('backupProgressText');
          if (elMsg) elMsg.textContent = msg;
        });
        return blob;
      } finally {
        activeMutationCount = Math.max(0, activeMutationCount - 1);
      }
    },
    restorePlainZipFile: async (zipFile) => { await handleZipRestoreFile(zipFile); },
    onBeforeVaultMove: async (bookId) => {
      searchEngine.invalidate(bookId);
      await db.delete('searchIndex', bookId);
      if (state.activeBook?.id === bookId) {
        await closeReader();
      }
      state.openTabs = state.openTabs.filter((t) => t.id !== bookId);
    }
  });

  vaultSession.onLock(() => {
    if (state.activeBook?.inVault) {
      void closeReader();
      showToast('ভল্ট লক হওয়ায় সুরক্ষিত PDF বন্ধ করা হয়েছে।');
    }
  });
  void logAuditEvent('system', 'app_boot_v4', 'পড়াশোনা v4.0.9 initialized');

  // Consume files shared from Android Share Sheet (Web Share Target API -> POST /share-target)
  await consumeSharedTargetFiles();

  const hash = location.hash.replace('#', '');
  if (['library', 'tools', 'quotes', 'vocab', 'stats', 'backup'].includes(hash)) {
    switchNav(hash);
  }
}

async function consumeSharedTargetFiles() {
  const params = new URLSearchParams(location.search);
  if (params.get('shared') !== '1' || !('caches' in window)) return;
  try {
    history.replaceState(null, '', './index.html');
    const cache = await caches.open('porashona-shared-v4.0.9');
    const manifestUrl = new URL('./__shared_manifest.json', location.href).href;
    const manifestRes = await cache.match(manifestUrl);
    if (!manifestRes) return;
    const { files = [] } = await manifestRes.json();
    let firstBook = null;
    for (const entry of files) {
      const fileRes = await cache.match(entry.key);
      if (!fileRes) continue;
      const blob = await fileRes.blob();
      const name = entry.name || 'Shared_Document.pdf';
      const file = new File([blob], name, { type: entry.type || blob.type || 'application/pdf' });
      const book = await importSingleFile(file);
      if (book && !firstBook) firstBook = book;
      await cache.delete(entry.key);
    }
    await cache.delete(manifestUrl);
    if (firstBook) {
      await refreshAllViews();
      showToast(`Opened shared file: "${firstBook.title}"`);
      await openBookInReader(firstBook.id);
    }
  } catch (err) {
    showToast(`Could not open shared file: ${err.message}`);
  }
}

function bindViewportRotationListeners() {
  let refitTimer = null;
  let settleTimer = null;
  const viewportSize = () => {
    // Use actual visualViewport dimensions when available; Android Chrome can leave screen.orientation.type stale!
    const vv = window.visualViewport;
    const width = Math.round(vv?.width || window.innerWidth);
    const height = Math.round(vv?.height || window.innerHeight);
    return { width, height, orientation: width >= height ? 'landscape' : 'portrait' };
  };
  const initial = viewportSize();
  let lastW = initial.width;
  let lastH = initial.height;
  let lastOrient = initial.orientation;

  const triggerRefit = (forceOrientation = false) => {
    if ($('readerOverlay').classList.contains('hidden') || !state.activeBook) return;

    const current = viewportSize();
    const widthDelta = Math.abs(current.width - lastW);
    const heightDelta = Math.abs(current.height - lastH);
    const orientChanged = forceOrientation || current.orientation !== lastOrient;

    // Ignore minor Android Chrome address-bar / Touch-to-Search / soft-keyboard height jitters,
    // but NEVER suppress a real portrait <-> landscape viewport change!
    if (!orientChanged) {
      const modalOpen = !$('modalBackdrop').classList.contains('hidden') || Boolean(document.querySelector('.modal-backdrop:not(.hidden)'));
      const sel = window.getSelection();
      const hasSelection = Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
      const inputFocused = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
      if (modalOpen || hasSelection || inputFocused) return;
      if (widthDelta < 24 && heightDelta < 140) return;
    }

    lastW = current.width;
    lastH = current.height;
    lastOrient = current.orientation;
    if (orientChanged) {
      clearActiveTextSelection();
      if (current.width > current.height * 1.08 && state.pageRotation !== 0 && (state.prefs.orientationPref || 'auto') === 'auto') {
        state.pageRotation = 0;
        if ($('pageRotateDegLabel')) $('pageRotateDegLabel').textContent = 'Page 0°';
      }
    }

    clearTimeout(refitTimer);
    clearTimeout(settleTimer);
    const preserve = state.activeBook.format === 'pdf' && !state.reflowPdfMode && state.prefs.layoutMode !== 'vertical';
    refitTimer = setTimeout(() => {
      if ($('readerOverlay').classList.contains('hidden') || !state.activeBook) return;
      const rendered = viewportSize();
      renderActiveDocument({ preserveFrames: preserve }).catch(() => {});
      // Re-check after Android Chrome commits final rotated viewport dimensions
      settleTimer = setTimeout(() => {
        if ($('readerOverlay').classList.contains('hidden') || !state.activeBook) return;
        const settled = viewportSize();
        if (Math.abs(settled.width - rendered.width) > 12 ||
            Math.abs(settled.height - rendered.height) > 12 ||
            settled.orientation !== rendered.orientation) {
          lastW = settled.width;
          lastH = settled.height;
          lastOrient = settled.orientation;
          renderActiveDocument({ preserveFrames: preserve }).catch(() => {});
        }
      }, 320);
    }, orientChanged ? 160 : 260);
  };

  window.addEventListener('resize', () => triggerRefit(false), { passive: true });
  window.addEventListener('orientationchange', () => triggerRefit(true), { passive: true });
  window.visualViewport?.addEventListener('resize', () => triggerRefit(false), { passive: true });
  if (screen.orientation && typeof screen.orientation.addEventListener === 'function') {
    screen.orientation.addEventListener('change', () => triggerRefit(true));
  }
  if (typeof window.matchMedia === 'function') {
    const orientationQuery = window.matchMedia('(orientation: landscape)');
    orientationQuery.addEventListener?.('change', () => triggerRefit(true));
  }
}

/**
 * Gravity-Sensor Assisted Auto-Rotate Engine (v4.0.9)
 * Makes Reader "Auto" mode rotate automatically when you tilt your phone sideways
 * EVEN when Android Quick Settings "Auto-rotate" is turned OFF!
 * Cooperates cleanly with OS native rotation (never double-rotates when OS rotates viewport).
 */
function bindSensorAutoRotate() {
  let pendingRot = null;
  let pendingSince = 0;
  let lastAppliedAt = 0;
  const DWELL_MS = 420;
  const COOLDOWN_MS = 850;

  const evaluateTarget = (desiredDeg) => {
    if ($('readerOverlay').classList.contains('hidden') || !state.activeBook) return;
    if ((state.prefs.orientationPref || 'auto') !== 'auto') return;
    if (state.touchLocked || editMgr.activeTool) return;

    const modalOpen = !$('modalBackdrop').classList.contains('hidden') || Boolean(document.querySelector('.modal-backdrop:not(.hidden)'));
    const sel = window.getSelection();
    const hasSel = Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
    if (modalOpen || hasSel) return;

    // If OS native Auto-Rotate already switched viewport to Landscape, keep pageRotation = 0 (no double rotate!)
    const osIsLandscape = window.innerWidth > window.innerHeight * 1.08;
    if (osIsLandscape) {
      if (state.pageRotation !== 0) {
        state.pageRotation = 0;
        if ($('pageRotateDegLabel')) $('pageRotateDegLabel').textContent = 'Page 0°';
        pdfCtrl.clearBitmapCache();
        renderActiveDocument().catch(() => {});
      }
      pendingRot = null;
      return;
    }

    const isFixedPdf = state.activeBook.format === 'pdf' && !state.reflowPdfMode;
    if (desiredDeg === state.pageRotation) {
      pendingRot = null;
      return;
    }

    const now = Date.now();
    if (now - lastAppliedAt < COOLDOWN_MS) return;

    if (pendingRot !== desiredDeg) {
      pendingRot = desiredDeg;
      pendingSince = now;
      return;
    }

    if (now - pendingSince < DWELL_MS) return;

    pendingRot = null;
    lastAppliedAt = now;

    // If already in fullscreen, try native OS lock first so BOTH PDF & Reflow rotate natively
    if (document.fullscreenElement && screen.orientation?.lock) {
      const lockName = desiredDeg === 90 ? 'landscape-primary' : desiredDeg === 270 ? 'landscape-secondary' : 'portrait-primary';
      screen.orientation.lock(lockName).then(() => {
        state.pageRotation = 0;
        if ($('pageRotateDegLabel')) $('pageRotateDegLabel').textContent = 'Page 0°';
      }).catch(() => {
        if (isFixedPdf) applySensorPdfRotation(desiredDeg);
      });
      return;
    }

    if (isFixedPdf) {
      applySensorPdfRotation(desiredDeg);
    }
  };

  const applySensorPdfRotation = (deg) => {
    state.pageRotation = deg;
    if ($('pageRotateDegLabel')) $('pageRotateDegLabel').textContent = `Page ${deg}°`;
    pdfCtrl.clearBitmapCache();
    renderActiveDocument().catch(() => {});
    showToast(deg === 0 ? 'Auto-Rotated to Portrait' : `Auto-Rotated to Landscape (${deg}° · Top=Prev, Bottom=Next)`, 1800);
  };

  // Primary sensor: DeviceMotion gravity vector (works on Android Chrome without permission prompt)
  let gotMotion = false;
  window.addEventListener('devicemotion', (e) => {
    const g = e.accelerationIncludingGravity;
    if (!g || (g.x == null && g.y == null)) return;
    const gx = Number(g.x) || 0;
    const gy = Number(g.y) || 0;
    const gz = Number(g.z) || 0;
    if (Math.hypot(gx, gy, gz) < 2) return;
    gotMotion = true;
    // Ignore when phone lies nearly flat on a desk/bed
    if (Math.abs(gz) > 8.4) { pendingRot = null; return; }
    if (Math.abs(gx) > 6.2 && Math.abs(gy) < 4.5) {
      evaluateTarget(gx > 0 ? 90 : 270);
    } else if (Math.abs(gy) > 6.2 && Math.abs(gx) < 4.5) {
      evaluateTarget(0);
    }
  }, { passive: true });

  // Secondary fallback: DeviceOrientation beta/gamma
  window.addEventListener('deviceorientation', (e) => {
    if (gotMotion) return;
    if (e.gamma == null || e.beta == null) return;
    const gamma = Number(e.gamma);
    const beta = Number(e.beta);
    if (Math.abs(beta) < 15 && Math.abs(gamma) < 15) { pendingRot = null; return; }
    if (Math.abs(gamma) > 52 && Math.abs(beta) < 42) {
      evaluateTarget(gamma < 0 ? 90 : 270);
    } else if (Math.abs(beta) > 52 && Math.abs(gamma) < 35) {
      evaluateTarget(0);
    }
  }, { passive: true });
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
      fileName: `${d.title}.${d.format}`,
      author: d.author,
      format: d.format,
      palette: d.palette,
      collection: d.collection,
      tags: ['Starter'],
      status: 'reading',
      favorite: d.favorite,
      totalPages: d.totalPages,
      currentPage: d.currentPage,
      coverUrl: '',
      fileSize: JSON.stringify(d.contentPages).length,
      sha1: await computeSha1Hex(d.contentPages.join('\n')),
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
      const promptSafeSwUpdate = (worker) => {
        if (!worker) return;
        const banner = $('swUpdateBanner');
        const applyBtn = $('applySwUpdateBtn');
        const dismissBtn = $('dismissSwUpdateBtn');
        if (!banner || !applyBtn) {
          showToast('New v4 update ready — reload when idle.');
          return;
        }
        banner.classList.remove('hidden');
        applyBtn.onclick = () => {
          if (activeMutationCount > 0) {
            showToast('অ্যাক্টিভ সেভ/এক্সপোর্ট শেষ হলে তারপর রিলোড করুন।');
            return;
          }
          banner.classList.add('hidden');
          worker.postMessage({ type: 'SKIP_WAITING' });
        };
        if (dismissBtn) dismissBtn.onclick = () => banner.classList.add('hidden');
      };

      if (reg.waiting) promptSafeSwUpdate(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (nw) {
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              promptSafeSwUpdate(nw);
            }
          });
        }
      });
      let swReloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (swReloading || activeMutationCount > 0) return;
        swReloading = true;
        window.location.reload();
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
  const cacheInfo = vendor.cache;

  const shellReady = Boolean(cacheInfo?.shellComplete);
  const pdfOfflineReady = Boolean(vendor.localPdf && vendor.localPdfWorker) || Boolean(vendor.cachedPdf && vendor.cachedPdfWorker);
  const offlineReady = swActive && shellReady && pdfOfflineReady;

  if (!navigator.onLine) {
    dot.className = 'status-dot offline';
    txt.textContent = offlineReady ? 'Offline Mode · Engines Ready' : 'Offline Mode · PDF Engine Unverified';
  } else if (swActive && offlineReady) {
    dot.className = 'status-dot ready';
    txt.textContent = `Offline Ready (${cacheInfo.shellCount} files + PDF)`;
  } else if (swActive) {
    dot.className = 'status-dot';
    txt.textContent = 'App Cached · PDF Engine Checking';
  } else {
    dot.className = 'status-dot';
    txt.textContent = 'SW Activating (HTTPS/localhost)';
  }

  const usedMb = (est.usage / (1024 * 1024)).toFixed(2);
  const quotaMb = est.quota ? Math.round(est.quota / (1024 * 1024)) : '—';

  if (box) {
    box.innerHTML = `
      <div><strong>Network:</strong> ${navigator.onLine ? 'Online' : 'Offline'}</div>
      <div><strong>Service Worker:</strong> ${swActive ? `Active (v${escapeHtml(cacheInfo?.version || '4.0.9')})` : 'Pending first HTTPS reload'}</div>
      <div><strong>App Shell Cache:</strong> ${cacheInfo ? `${cacheInfo.shellCount}/${cacheInfo.expectedShellCount} files${shellReady ? ' · Complete ✓' : ' · Incomplete'}` : 'Checking…'}</div>
      <div><strong>PDF.js + Worker:</strong> ${vendor.localPdf && vendor.localPdfWorker ? 'Bundled locally ✓' : vendor.cachedPdf && vendor.cachedPdfWorker ? 'Cached offline ✓' : 'Online fallback'}</div>
      <div><strong>PDF Editor / ZIP:</strong> pdf-lib (${vendor.localPdfLib ? 'Local ✓' : vendor.cachedPdfLib ? 'Cached' : 'Online'}), JSZip (${vendor.localZip ? 'Local ✓' : vendor.cachedZip ? 'Cached' : 'Native ZIP'})</div>
      <div><strong>OCR / AI:</strong> OCR requires online Tesseract; AI uses offline summarizer + optional Gemini key.</div>
      <div><strong>Browser Storage:</strong> ${usedMb} MB of ${quotaMb} MB ${est.persisted ? '· Persistent ✓' : ''}</div>
    `;
  }
}

/* =========================================================
   STORAGE OPTIMIZER MANAGER (LESS LOCAL STORAGE)
   ========================================================= */
async function renderStorageOptimizer() {
  const box = $('storageBreakdownBox');
  const list = $('perBookStorageList');
  if (!box || !list) return;

  const br = await db.getDetailedStorageBreakdown();
  box.innerHTML = `
    <div><strong>Stored Documents:</strong> ${formatBytes(br.totalBinaryBytes)}</div>
    <div><strong>Search Index Cache:</strong> ${formatBytes(br.searchCacheBytes)} (${br.indexCount} book(s))</div>
    <div><strong>PDF Edits &amp; Notes:</strong> ${formatBytes(br.editsBytes)}</div>
    <div style="margin-top:4px;font-size:0.76rem;color:var(--text-muted);">Tip: Use <strong>Quick Open</strong> for 0-storage reading, or offload large PDFs below while keeping your progress, bookmarks &amp; quotes!</div>
  `;

  if (!br.perBook.length) {
    list.innerHTML = '';
    return;
  }

  list.innerHTML = br.perBook.map((item) => `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:8px;background:var(--bg-surface-2);font-size:0.78rem;">
      <div style="min-width:0;flex:1;">
        <div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600;">${escapeHtml(item.title)}</div>
        <div style="color:var(--text-muted);font-size:0.72rem;">${item.inVault ? `🔒 Vault (${formatBytes(item.bytes)})` : item.offloaded ? 'Offloaded (0 KB binary · Notes kept)' : formatBytes(item.bytes)}</div>
      </div>
      ${item.inVault ? `<span style="color:var(--accent-gold);font-size:0.72rem;">🔒 Encrypted</span>` : !item.offloaded ? `<button class="btn btn-ghost btn-sm" data-offload-id="${escapeHtml(String(item.id))}" type="button">Offload</button>` : `<span style="color:var(--accent-sage);font-size:0.72rem;">Saved ✓</span>`}
    </div>
  `).join('');

  list.querySelectorAll('[data-offload-id]').forEach((btn) => {
    btn.addEventListener('click', () => offloadBookBinary(btn.dataset.offloadId));
  });
}

async function offloadBookBinary(bookId) {
  const book = await db.get('books', bookId);
  if (!book) return;
  await db.delete('files', bookId);
  await db.delete('vaultItems', bookId);
  await db.delete('searchIndex', bookId);
  searchEngine.invalidate(bookId);
  book.offloaded = true;
  book.inVault = false;
  await db.put('books', book);
  syncActiveBookRecord(book);
  await refreshAllViews();
  await renderStorageOptimizer();
  await updatePwaDiagnostics();
  showToast(`Offloaded "${book.title}" — space freed, quotes & progress kept!`);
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
  if (view === 'backup') { updatePwaDiagnostics(); renderStorageOptimizer(); }
}

function bindGlobalEvents() {
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => switchNav(btn.dataset.nav));
  });

  // Permanent Import
  const openImportPicker = () => $('fileImportInput').click();
  $('railImportBtn').addEventListener('click', openImportPicker);
  $('topImportBtn').addEventListener('click', openImportPicker);
  $('fileImportInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    showToast(`Importing ${files.length} file(s)…`);
    let lastBook = null;
    for (const f of files) lastBook = await importSingleFile(f);
    e.target.value = '';
    await refreshAllViews();
    if (lastBook) showToast(`Added "${lastBook.title}" to library.`);
  });

  // Zero-Storage Quick Read (RAM-Only!)
  const openQuickPicker = () => $('quickReadFileInput').click();
  $('railQuickReadBtn').addEventListener('click', openQuickPicker);
  $('topQuickReadBtn').addEventListener('click', openQuickPicker);
  $('studioQuickReadBtn').addEventListener('click', openQuickPicker);
  $('quickReadFileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await openQuickEphemeralFile(file);
  });

  // Relink Offloaded Book
  $('relinkBookInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const targetId = state.pendingRelinkBookId;
    state.pendingRelinkBookId = null;
    if (!file || !targetId) return;
    await relinkOffloadedBookFile(targetId, file);
  });

  // Editor Insert Image Input (normalizes WebP/GIF/AVIF/PNG/JPEG via canvas — Finding #11)
  $('editorImageInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const norm = await normalizeImageToDataUrl(file, { maxDim: 1600, preferPng: true });
      const pos = state.pendingImagePlacement || { page: state.currentPage, x: 0.2, y: 0.25 };
      state.pendingImagePlacement = null;
      await addPdfEditItem({
        page: pos.page,
        kind: 'image',
        x: pos.x,
        y: pos.y,
        width: 0.34,
        height: 0.20,
        dataUrl: norm.dataUrl
      });
      setActiveEditorTool(null);
    } catch (err) {
      showToast(`Image could not be inserted: ${err.message}`);
    }
  });

  // Drag & Drop files onto workspace
  document.addEventListener('dragover', (e) => e.preventDefault());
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
      { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
      {
        label: 'Create', cls: 'btn-primary', onClick: async (c) => {
          const name = $('newColNameInput').value.trim();
          if (!name) return;
          await db.put('collections', { id: uid('col'), name, createdAt: Date.now() });
          c();
          renderLibrary();
          showToast(`Collection "${name}" created.`);
        }
      }
    ]);
  });

  // PDF Studio Tool Launchers
  $('launchScannerBtn').addEventListener('click', openScannerStudioModal);
  $('openBlankPdfBtn').addEventListener('click', openBlankPdfCreatorModal);
  $('openTextToPdfBtn').addEventListener('click', openTextToPdfModal);
  $('openImagesToPdfBtn').addEventListener('click', () => $('imagesToPdfInput').click());
  $('imagesToPdfInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    try {
      showToast(`Normalizing & converting ${files.length} image(s) to PDF…`);
      const urls = [];
      for (const f of files) {
        const norm = await normalizeImageToDataUrl(f, { maxDim: 1800, preferPng: false, quality: 0.86 });
        urls.push(norm.dataUrl);
      }
      const title = `Photos_${new Date().toISOString().slice(0, 10)}`;
      const buf = await buildPdfFromImageDataUrls(urls, title);
      const book = await saveGeneratedPdfToLibrary(buf, `${title}.pdf`);
      await refreshAllViews();
      openBookInReader(book.id);
    } catch (err) {
      showToast(`Image-to-PDF failed: ${err.message}`);
    }
  });
  $('openMergePdfBtn').addEventListener('click', openMergePdfsModal);

  // Quotes & Vocab filters
  $('quoteColorFilters').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-qcolor]');
    if (!chip) return;
    state.quoteColorFilter = chip.dataset.qcolor;
    $('quoteColorFilters').querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderQuotesDirectory();
  });
  $('vocabLangFilters').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-vlang]');
    if (!chip) return;
    state.vocabLangFilter = chip.dataset.vlang;
    $('vocabLangFilters').querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderVocabDirectory();
  });
  $('openLookupModalBtn').addEventListener('click', () => openDictionaryModal(''));
  $('startFlashcardsBtn').addEventListener('click', startFlashcardsSession);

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

  // Storage Optimizer & Backup Controls
  $('clearSearchCacheBtn').addEventListener('click', async () => {
    await db.clear('searchIndex');
    searchEngine.indexCache.clear();
    await renderStorageOptimizer();
    await updatePwaDiagnostics();
    showToast('Cleared all cached search indexes.');
  });

  $('offloadCompletedBtn').addEventListener('click', async () => {
    const books = await db.getAll('books');
    const finished = books.filter((b) => b.format === 'pdf' && !b.offloaded && !b.inVault && b.totalPages > 0 && b.currentPage >= b.totalPages);
    if (!finished.length) {
      showToast('No finished PDFs to offload.');
      return;
    }
    for (const b of finished) {
      await db.delete('files', b.id);
      await db.delete('searchIndex', b.id);
      b.offloaded = true;
      await db.put('books', b);
    }
    await refreshAllViews();
    await renderStorageOptimizer();
    await updatePwaDiagnostics();
    showToast(`Offloaded ${finished.length} finished PDF(s) — notes & progress preserved!`);
  });

  $('exportFullZipBtn').addEventListener('click', async () => {
    const runExport = async () => {
      try {
        await exportFullLibraryZip((msg) => { $('backupProgressText').textContent = msg; });
        showToast('Full ZIP library backup exported!');
      } catch (err) {
        showToast(`Backup failed: ${err.message}`);
      }
    };
    const est = await estimateBackupBytes();
    if (est.bytes > 100 * 1024 * 1024) {
      openModal('Large Backup Warning', `
        <p style="font-size:0.86rem;color:var(--text-secondary);margin-top:0;line-height:1.5;">
          Your library currently holds <strong>${formatBytes(est.bytes)}</strong> across ${est.fileCount} stored document(s). Building a full ZIP holds files in memory and may be slow on mobile devices. You can offload finished PDFs first or continue now.
        </p>
      `, [
        { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
        { label: 'Export Anyway', cls: 'btn-primary', onClick: (c) => { c(); runExport(); } }
      ]);
      return;
    }
    await runExport();
  });

  $('importFullZipBtn').addEventListener('click', () => $('zipRestoreInput').click());
  $('zipRestoreInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    await handleZipRestoreFile(file);
  });

  $('cacheOfflineEngineBtn').addEventListener('click', async () => {
    showToast('Caching PDF.js, pdf-lib, and JSZip for offline use…');
    const res = await precacheOfflineEngines();
    await updatePwaDiagnostics();
    showToast(res.ok ? 'Offline engines cached and verified.' : (res.reason || 'Some engine assets failed to cache.'));
  });

  $('requestPersistStorageBtn').addEventListener('click', async () => {
    if (navigator.storage && navigator.storage.persist) {
      const granted = await navigator.storage.persist();
      await updatePwaDiagnostics();
      showToast(granted ? 'Persistent storage granted.' : 'Browser managed storage active.');
    } else {
      showToast('Persistent storage API not available.');
    }
  });

  $('exportQuotesMdBtn').addEventListener('click', () => exportQuotesMarkdown());
  $('configureAiKeyBtn').addEventListener('click', openAiKeySettingsModal);
  $('resetDemoBooksBtn').addEventListener('click', async () => {
    await seedStarterLibraryIfEmpty(true);
    await refreshAllViews();
    showToast('Starter bilingual books restored.');
  });

  $('closeModalBtn').addEventListener('click', closeModal);
  $('modalBackdrop').addEventListener('click', (e) => {
    if (e.target === $('modalBackdrop')) closeModal();
  });

  // Reader Top & Bottom Controls
  $('closeReaderBtn').addEventListener('click', closeReader);
  $('readerDocInfoBtn').addEventListener('click', () => {
    if (state.activeBook) openAboutDocumentModal(state.activeBook.id, true);
  });
  $('readerQuickThemeBtn').addEventListener('click', () => {
    const order = ['day', 'sepia', 'twilight', 'night'];
    state.prefs.readerTheme = order[(order.indexOf(state.prefs.readerTheme) + 1) % order.length];
    savePrefs();
    showToast(`Theme: ${state.prefs.readerTheme.toUpperCase()}`);
  });
  $('readerBookmarkBtn').addEventListener('click', toggleCurrentBookmark);
  $('readerSearchBtn').addEventListener('click', () => openStudioDrawer('search'));
  $('readerAiBtn').addEventListener('click', () => openStudioDrawer('ai'));
  $('readerTtsBtn').addEventListener('click', toggleTtsDock);
  $('readerDrawerBtn').addEventListener('click', () => openStudioDrawer('settings'));
  $('closeDrawerBtn').addEventListener('click', closeStudioDrawer);
  $('studioDrawerBackdrop').addEventListener('click', closeStudioDrawer);
  $('drawerTabs').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-dtab]');
    if (tab) openStudioDrawer(tab.dataset.dtab);
  });

  $('prevPageBtn').addEventListener('click', () => stepPage(-1));
  $('nextPageBtn').addEventListener('click', () => stepPage(1));
  $('pageScrubber').addEventListener('change', (e) => goToPage(Number(e.target.value)));
  $('pageCounterPill').addEventListener('click', openGoToPageModal);
  $('zoomOutBtn').addEventListener('click', () => adjustZoom(-0.15));
  $('zoomInBtn').addEventListener('click', () => adjustZoom(0.15));
  $('zoomResetBtn').addEventListener('click', () => applyInstantZoom(1.0, true));

  // Screen Rotation & Orientation Bar
  $('toggleOrientBarBtn').addEventListener('click', () => {
    const hidden = $('orientationBar').classList.toggle('hidden');
    $('floatingRail').classList.toggle('orient-open', !hidden && state.chromeVisible);
  });

  // Page Jump-Back History Pill
  $('jumpBackPill').addEventListener('click', () => {
    const prevPage = state.jumpHistory.pop();
    updateJumpBackPill();
    if (prevPage) goToPage(prevPage, { recordHistory: false });
  });

  // Hands-Free Auto-Scroll Teleprompter
  $('autoScrollToggleBtn').addEventListener('click', () => {
    if (state.autoScrollActive) pauseAutoScroll();
    else resumeAutoScroll();
  });
  $('autoScrollSpeedSel').addEventListener('change', (e) => {
    state.autoScrollSpeed = Number(e.target.value) || 0.9;
  });
  $('autoScrollCloseBtn').addEventListener('click', stopAutoScroll);

  // Focus Reading Ruler vertical drag
  setupReadingRulerDrag();
  $('orientationBar').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-orient]');
    if (btn) handleOrientationAction(btn.dataset.orient);
  });

  // PDF Reflow Toggle
  $('reflowToggleBtn').addEventListener('click', () => {
    state.reflowPdfMode = !state.reflowPdfMode;
    $('reflowToggleBtn').classList.toggle('btn-gold', state.reflowPdfMode);
    $('reflowToggleBtn').classList.toggle('btn-ghost', !state.reflowPdfMode);
    renderActiveDocument();
    showToast(state.reflowPdfMode ? 'PDF Reflow Mode enabled (clean resizable text).' : 'Original PDF Layout restored.');
  });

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
      showToast('Flattening highlights & visual edits into PDF…');
      const res = await exportFullEditedPdf(state.activeFile.binary, {
        annotations: state.activeAnnotations,
        edits: state.activeEdits,
        metadata: {
          title: state.activeBook.title,
          author: state.activeBook.author,
          subject: state.activeBook.subject || '',
          keywords: (state.activeBook.tags || []).join(', ')
        },
        filename: `${state.activeBook.title}-edited.pdf`
      });
      if (res?.warnings?.length) {
        showToast(`PDF exported with warning: ${res.warnings[0]}`, 4200);
      } else {
        showToast('Edited PDF downloaded!');
      }
    } catch (err) {
      showToast(`Export error: ${err.message}`);
    }
  });

  // Floating Controls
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

  // Non-blocking Floating Sticky Note Controls
  $('fnoteCloseBtn').addEventListener('click', () => {
    $('floatingNotePanel').classList.add('hidden');
    state.floatingNoteTarget = null;
  });
  $('fnoteSaveBtn').addEventListener('click', saveFloatingStickyNote);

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

  // Selection Popover Actions (prevent pointerdown from collapsing active text selection before click)
  $('selectionPopover').addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) e.preventDefault();
  });

  $('selectionPopover').addEventListener('click', async (e) => {
    const colorBtn = e.target.closest('[data-hl-color]');
    if (colorBtn) {
      await createAnnotationFromSelection({ type: 'highlight', color: colorBtn.dataset.hlColor });
      return;
    }
    const styleBtn = e.target.closest('[data-hl-style]');
    if (styleBtn) {
      await createAnnotationFromSelection({ type: styleBtn.dataset.hlStyle, color: 'gold' });
    }
  });

  $('selDeselectBtn').addEventListener('click', () => {
    clearActiveTextSelection();
  });

  // Non-blocking Sticky Note from selection (keeps PDF visible!)
  $('selNoteBtn').addEventListener('click', () => {
    const sel = state.activeSelection;
    if (!sel) return;
    clearActiveTextSelection();
    openFloatingStickyNote({ mode: 'new', selection: sel });
  });

  $('selCopyBtn').addEventListener('click', async () => {
    const sel = state.activeSelection;
    if (!sel) return;
    const cleanText = normalizeBengaliPdfText(sel.text);
    clearActiveTextSelection();
    await copyQuoteText(cleanText, state.activeBook?.title, sel.page);
  });

  $('selShareBtn').addEventListener('click', async () => {
    const sel = state.activeSelection;
    if (!sel) return;
    const cleanText = normalizeBengaliPdfText(sel.text);
    const title = state.activeBook?.title || '';
    const author = state.activeBook?.author || '';
    clearActiveTextSelection();
    await shareQuoteText(cleanText, title, sel.page, '', author);
  });

  $('selCardBtn').addEventListener('click', () => {
    const sel = state.activeSelection;
    if (!sel) return;
    const cleanText = normalizeBengaliPdfText(sel.text);
    clearActiveTextSelection();
    openQuoteCardModal({
      text: cleanText,
      bookTitle: state.activeBook?.title || 'পড়াশোনা',
      author: state.activeBook?.author || '',
      page: sel.page,
      color: 'gold'
    });
  });

  $('selDictBtn').addEventListener('click', () => {
    const sel = state.activeSelection;
    if (!sel) return;
    const rawText = sel.text || '';
    const cleanText = normalizeBengaliPdfText(rawText);
    const corruptedHint = looksLikeCorruptedBengali(rawText);
    let cropCanvas = null;
    let cropDataUrl = '';
    if (state.activeBook?.format === 'pdf' && !state.reflowPdfMode && Array.isArray(sel.rectangles) && sel.rectangles.length) {
      const frame = $('readerStage').querySelector(`.page-frame[data-page="${sel.page}"]`);
      cropCanvas = pdfCtrl.captureSelectionCropCanvas(frame, sel.rectangles);
      if (cropCanvas) {
        try { cropDataUrl = cropCanvas.toDataURL('image/png'); } catch {}
      }
    }
    clearActiveTextSelection();
    openDictionaryModal(cleanText, { rawText, corruptedHint, cropCanvas, cropDataUrl });
  });

  $('selGoogleBtn').addEventListener('click', () => {
    const sel = state.activeSelection;
    if (!sel) return;
    const cleanText = normalizeBengaliPdfText(sel.text);
    clearActiveTextSelection();
    window.open(getGoogleMeaningUrl(cleanText), '_blank', 'noopener');
  });

  $('selTranslateBtn').addEventListener('click', () => {
    const sel = state.activeSelection;
    if (!sel) return;
    const cleanText = normalizeBengaliPdfText(sel.text);
    clearActiveTextSelection();
    window.open(getGoogleTranslateUrl(cleanText), '_blank', 'noopener');
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if ($('readerOverlay').classList.contains('hidden')) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (state.touchLocked) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); stepPage(1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); stepPage(-1); }
    else if (e.key === 'Escape') { closeStudioDrawer(); clearActiveTextSelection(); setActiveEditorTool(null); }
    else if (e.key === '+' || e.key === '=') adjustZoom(0.15);
    else if (e.key === '-') adjustZoom(-0.15);
    else if (e.key.toLowerCase() === 'g') openGoToPageModal();
    else if (e.key.toLowerCase() === 'r') handleOrientationAction('rotate90');
    else if (e.key.toLowerCase() === 'l') $('panLockBtn').click();
  });
}

/* =========================================================
   SCREEN ROTATION & ORIENTATION ENGINE (FIX #2)
   ========================================================= */
async function persistBookViewState() {
  if (!state.activeBook || state.activeBook.ephemeral) return;
  const fresh = (await db.get('books', state.activeBook.id)) || state.activeBook;
  const merged = { ...fresh, zoom: state.prefs.zoom, rotation: state.pageRotation };
  state.activeBook = merged;
  await db.put('books', merged).catch(() => {});
}

async function handleOrientationAction(mode) {
  const isFixedPdf = state.activeBook?.format === 'pdf' && !state.reflowPdfMode;

  if (mode === 'rotate90') {
    if (!isFixedPdf) {
      state.pageRotation = 0;
      $('pageRotateDegLabel').textContent = 'Page 0°';
      showToast('Page 90° is for fixed PDFs — use Landscape or Auto to rotate reflowable books.', 3200);
      return;
    }
    state.pageRotation = (state.pageRotation + 90) % 360;
    $('pageRotateDegLabel').textContent = `Page ${state.pageRotation}°`;
    await persistBookViewState();
    pdfCtrl.clearBitmapCache();
    await renderActiveDocument();
    showToast(`Page rotated to ${state.pageRotation}° (tap zones auto-adjusted).`);
    return;
  }

  state.prefs.orientationPref = mode;
  savePrefs();
  $('orientationBar').querySelectorAll('[data-orient]').forEach((b) => {
    if (b.dataset.orient !== 'rotate90') b.classList.toggle('active', b.dataset.orient === mode);
  });

  const lockMap = {
    portrait: 'portrait-primary',
    landscape: 'landscape-primary',
    'landscape-rev': 'landscape-secondary'
  };

  try {
    if (mode === 'auto') {
      state.pageRotation = 0;
      $('pageRotateDegLabel').textContent = 'Page 0°';
      // Android Chrome: exit fullscreen FIRST, then unlock orientation so OS tilt works reliably!
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
        await new Promise((r) => setTimeout(r, 80));
      }
      if (screen.orientation?.unlock) {
        try { screen.orientation.unlock(); } catch {}
        setTimeout(() => { try { screen.orientation.unlock(); } catch {} }, 140);
      }
      await persistBookViewState();
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        await DeviceMotionEvent.requestPermission().catch(() => {});
      }
      showToast('Auto-Rotate ON (tilt sensor + OS auto-rotate active).', 2800);
    } else if (screen.orientation?.lock) {
      // Android Chrome requires fullscreen before screen.orientation.lock()
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen().catch(() => {});
      }
      await screen.orientation.lock(lockMap[mode]);
      state.pageRotation = 0;
      $('pageRotateDegLabel').textContent = 'Page 0°';
      await persistBookViewState();
      showToast(`Screen locked to ${mode}.`);
    } else {
      throw new Error('OS orientation lock unavailable');
    }
  } catch {
    if (!isFixedPdf) {
      state.pageRotation = 0;
      $('pageRotateDegLabel').textContent = 'Page 0°';
      showToast('Browser blocked orientation lock — tilt phone with Auto-rotate ON.', 3200);
    } else if (mode === 'landscape' || mode === 'landscape-rev') {
      state.pageRotation = mode === 'landscape' ? 90 : 270;
      $('pageRotateDegLabel').textContent = `Page ${state.pageRotation}°`;
      await persistBookViewState();
      showToast('Rotated PDF page to Landscape (Top = Prev, Bottom = Next).');
    } else if (mode === 'portrait') {
      state.pageRotation = 0;
      $('pageRotateDegLabel').textContent = 'Page 0°';
      await persistBookViewState();
      showToast('Reset page view to Portrait (0°).');
    }
  }
  pdfCtrl.clearBitmapCache();
  setTimeout(() => renderActiveDocument().catch(() => {}), 260);
}

/* =========================================================
   FILE IMPORT (FIX #1: EXACT FILENAME) & ZERO-STORAGE QUICK OPEN (FIX #3)
   ========================================================= */
function cleanFileTitle(filename) {
  return String(filename || 'Untitled Document')
    .replace(/\.(pdf|md|markdown|txt)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Untitled Document';
}

async function importSingleFile(file) {
  const lower = file.name.toLowerCase();
  const baseTitle = cleanFileTitle(file.name);
  const id = uid('doc');
  const now = Date.now();
  const palette = Math.floor(Math.random() * 5);

  if (lower.endsWith('.pdf')) {
    const ab = await file.arrayBuffer();
    const sha1 = await computeSha1Hex(ab);
    let meta = { coverUrl: '', numPages: 1, title: '', author: '', subject: '' };
    try {
      meta = await pdfCtrl.extractCoverDataUrl(ab);
    } catch {}
    // FIX #1: ALWAYS preserve the user's real filename as the book title!
    // Store embedded PDF Info.Title separately so unrelated/template PDF metadata never shows another book's name.
    const book = {
      id,
      title: baseTitle,
      fileName: file.name,
      pdfMetaTitle: meta.title || '',
      author: meta.author || 'PDF Document',
      subject: meta.subject || '',
      format: 'pdf',
      palette,
      collection: '',
      tags: [],
      status: 'to-read',
      favorite: false,
      offloaded: false,
      totalPages: meta.numPages || 1,
      currentPage: 1,
      coverUrl: meta.coverUrl || '',
      fileSize: file.size,
      sha1,
      addedAt: now,
      lastReadAt: 0
    };
    await db.put('books', book);
    await db.put('files', { id, mime: 'application/pdf', binary: ab });
    return book;
  }

  const text = await file.text();
  const sha1 = await computeSha1Hex(text);
  const pages = paginatePlainText(text, 2400);
  const format = lower.endsWith('.md') || lower.endsWith('.markdown') ? 'md' : 'txt';
  const book = {
    id,
    title: baseTitle,
    fileName: file.name,
    author: format === 'md' ? 'Markdown Note' : 'Text Document',
    format,
    palette,
    collection: '',
    tags: [],
    status: 'to-read',
    favorite: false,
    offloaded: false,
    totalPages: pages.length,
    currentPage: 1,
    coverUrl: '',
    fileSize: file.size,
    sha1,
    addedAt: now,
    lastReadAt: 0
  };
  await db.put('books', book);
  await db.put('files', { id, mime: format === 'md' ? 'text/markdown' : 'text/plain', pages });
  return book;
}

async function saveGeneratedPdfToLibrary(arrayBuffer, filename) {
  const file = new File([arrayBuffer], filename, { type: 'application/pdf' });
  return await importSingleFile(file);
}

/**
 * FIX #3: Zero-Storage Quick Open — Reads file directly from RAM without saving binary to IndexedDB!
 */
async function openQuickEphemeralFile(file) {
  const lower = file.name.toLowerCase();
  const baseTitle = cleanFileTitle(file.name);
  let fileRec;
  let format = 'txt';
  let sha1 = '';
  let totalPages = 1;

  if (lower.endsWith('.pdf')) {
    const ab = await file.arrayBuffer();
    sha1 = await computeSha1Hex(ab);
    format = 'pdf';
    fileRec = { id: `quick_${sha1.slice(0, 12) || uid('q')}`, mime: 'application/pdf', binary: ab };
  } else {
    const text = await file.text();
    sha1 = await computeSha1Hex(text);
    format = lower.endsWith('.md') || lower.endsWith('.markdown') ? 'md' : 'txt';
    const pages = paginatePlainText(text, 2400);
    totalPages = pages.length;
    fileRec = { id: `quick_${sha1.slice(0, 12) || uid('q')}`, mime: format === 'md' ? 'text/markdown' : 'text/plain', pages };
  }

  const book = {
    id: fileRec.id,
    title: baseTitle,
    fileName: file.name,
    author: 'Quick Read (0 Local Storage)',
    format,
    totalPages,
    currentPage: 1,
    fileSize: file.size,
    sha1,
    ephemeral: true
  };
  state.ephemeralDocs.set(book.id, { book, file: fileRec });
  showToast(`Opened "${baseTitle}" in Zero-Storage RAM mode.`);
  await openBookInReader(book.id);
}

async function relinkOffloadedBookFile(bookId, file) {
  const book = await db.get('books', bookId);
  if (!book) return;
  const isPdf = book.format === 'pdf';
  const payloadData = isPdf ? await file.arrayBuffer() : await file.text();
  const newSha1 = await computeSha1Hex(payloadData);

  const commitRelink = async (clearOldAnnotations = false) => {
    if (isPdf) {
      await db.put('files', { id: bookId, mime: 'application/pdf', binary: payloadData });
    } else {
      await db.put('files', { id: bookId, mime: book.format === 'md' ? 'text/markdown' : 'text/plain', pages: paginatePlainText(payloadData, 2400) });
    }
    if (clearOldAnnotations) {
      const oldAnns = await db.getByIndex('annotations', 'documentId', bookId);
      for (const a of oldAnns) await db.delete('annotations', a.id);
      const oldEdits = await db.getByIndex('edits', 'documentId', bookId);
      for (const ed of oldEdits) await db.delete('edits', ed.id);
      book.currentPage = 1;
    }
    book.offloaded = false;
    book.sha1 = newSha1 || book.sha1;
    book.fileName = file.name;
    book.fileSize = file.size;
    await db.put('books', book);
    syncActiveBookRecord(book);
    await refreshAllViews();
    showToast(`Re-linked "${book.title}" — opening Page ${book.currentPage}!`);
    await openBookInReader(bookId);
  };

  // Finding #5: Verify SHA-1 matches original document before re-attaching!
  if (book.sha1 && newSha1 && book.sha1 !== newSha1) {
    openModal('Different File Selected (SHA-1 Mismatch)', `
      <p style="font-size:0.86rem;color:var(--text-secondary);margin-top:0;line-height:1.55;">
        The file <strong>${escapeHtml(file.name)}</strong> does not match the original SHA-1 fingerprint of <strong>${escapeHtml(book.title)}</strong>.
      </p>
      <p style="font-size:0.83rem;color:var(--text-secondary);line-height:1.5;">
        Attaching a different document may cause saved page numbers, highlights, and notes to misalign.
      </p>
    `, [
      { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
      { label: 'Replace & Keep Notes', cls: 'btn-gold', onClick: async (c) => { c(); await commitRelink(false); } },
      { label: 'Replace & Clear Old Highlights', cls: 'btn-danger', onClick: async (c) => { c(); await commitRelink(true); } }
    ]);
    return;
  }

  await commitRelink(false);
}

function syncActiveBookRecord(updatedBook) {
  if (!updatedBook || state.activeBook?.id !== updatedBook.id) return;
  state.activeBook = { ...state.activeBook, ...updatedBook };
  $('readerDocTitle').textContent = state.activeBook.title;
}

/* =========================================================
   LIBRARY VIEW, TAGS, STATUSES & ABOUT DOCUMENT SHEET
   ========================================================= */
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
  if (state.activeNav === 'backup') { updatePwaDiagnostics(); renderStorageOptimizer(); }
}

async function renderLibrary() {
  const [books, collections] = await Promise.all([db.getAll('books'), db.getAll('collections')]);

  const recentBook = [...books].filter((b) => b.lastReadAt > 0).sort((a, b) => b.lastReadAt - a.lastReadAt)[0];
  const banner = $('continueBanner');
  if (recentBook) {
    banner.classList.remove('hidden');
    $('continueTitle').textContent = recentBook.title;
    const pct = Math.round((recentBook.currentPage / Math.max(1, recentBook.totalPages)) * 100);
    $('continueSub').textContent = `${recentBook.author || 'Unknown'} · Page ${recentBook.currentPage} of ${recentBook.totalPages} (${pct}%)`;
    $('continueCover').innerHTML = '';
    if (isSafeImageDataUrl(recentBook.coverUrl)) {
      const cImg = document.createElement('img');
      cImg.src = recentBook.coverUrl;
      cImg.alt = 'Cover';
      $('continueCover').appendChild(cImg);
    } else {
      $('continueCover').innerHTML = `<span style="font-family:var(--font-serif);font-size:1.4rem;font-weight:700;color:#fbf8f1;">প</span>`;
    }
    $('continueReadBtn').onclick = () => openBookInReader(recentBook.id);
    $('continueInfoBtn').onclick = () => openAboutDocumentModal(recentBook.id);
  } else {
    banner.classList.add('hidden');
  }

  // Gather unique tags across all books
  const allTags = [...new Set(books.flatMap((b) => Array.isArray(b.tags) ? b.tags : []))].filter(Boolean);

  const smartChips = [
    { key: 'all', label: `All (${books.length})` },
    { key: 'reading', label: 'Reading Now' },
    { key: 'to-read', label: 'To Read' },
    { key: 'have-read', label: 'Have Read' },
    { key: 'favorites', label: 'Favorites ★' },
    { key: 'offloaded', label: 'Offloaded' }
  ];
  const chipBox = $('collectionChips');
  chipBox.innerHTML = '';
  const allChips = [
    ...smartChips,
    ...collections.map((c) => ({ key: `col:${c.name}`, label: c.name })),
    ...allTags.map((t) => ({ key: `tag:${t}`, label: `#${t}` }))
  ];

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

  let filtered = books.filter((b) => {
    if (state.globalSearch) {
      const hay = `${b.title} ${b.fileName || ''} ${b.author} ${b.collection || ''} ${(b.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(state.globalSearch)) return false;
    }
    if (state.activeCollection === 'favorites') return Boolean(b.favorite);
    if (state.activeCollection === 'reading') return b.status === 'reading' || (b.currentPage > 1 && b.currentPage < b.totalPages);
    if (state.activeCollection === 'to-read') return b.status === 'to-read' || (b.currentPage <= 1 && b.status !== 'have-read');
    if (state.activeCollection === 'have-read') return b.status === 'have-read' || (b.totalPages > 0 && b.currentPage >= b.totalPages);
    if (state.activeCollection === 'offloaded') return Boolean(b.offloaded);
    if (state.activeCollection.startsWith('col:')) return b.collection === state.activeCollection.slice(4);
    if (state.activeCollection.startsWith('tag:')) return Array.isArray(b.tags) && b.tags.includes(state.activeCollection.slice(4));
    return true;
  });

  filtered.sort((a, b) => {
    if (state.sortBy === 'title') return (a.title || '').localeCompare(b.title || '');
    if (state.sortBy === 'author') return (a.author || '').localeCompare(b.author || '');
    if (state.sortBy === 'added') return (b.addedAt || 0) - (a.addedAt || 0);
    if (state.sortBy === 'size') return (b.fileSize || 0) - (a.fileSize || 0);
    if (state.sortBy === 'progress') return (b.currentPage / Math.max(1, b.totalPages)) - (a.currentPage / Math.max(1, a.totalPages));
    return (b.lastReadAt || b.addedAt || 0) - (a.lastReadAt || a.addedAt || 0);
  });

  const grid = $('booksGrid');
  if (!filtered.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">No matching books found. Tap <strong>Import</strong> or <strong>Quick</strong> to open a PDF, Markdown, or TXT file.</div>`;
    return;
  }

  grid.innerHTML = filtered.map((b) => {
    const pct = Math.min(100, Math.round((b.currentPage / Math.max(1, b.totalPages)) * 100));
    const safeId = escapeHtml(String(b.id));
    const safePalette = Number(b.palette) % 5 || 0;
    const hasSafeCover = isSafeImageDataUrl(b.coverUrl);
    return `
      <article class="book-card" data-book-id="${safeId}">
        <div class="book-cover-box palette-${safePalette}" data-open-book="${safeId}">
          <div class="book-cover-spine"></div>
          ${hasSafeCover ? `<img src="${escapeHtml(b.coverUrl)}" alt="Cover" loading="lazy">` : ''}
          <span class="book-format-tag">${escapeHtml(b.format || 'doc')}</span>
          ${b.inVault ? `<span class="book-offload-tag" style="background:rgba(217,155,38,0.92);color:#141923;">🔒 Vault</span>` : b.offloaded ? `<span class="book-offload-tag">Offloaded</span>` : ''}
          <button class="book-fav-btn ${b.favorite ? 'active' : ''}" data-fav-book="${safeId}" type="button" title="Toggle Favorite">
            ${iconHtml(b.favorite ? 'starFilled' : 'star')}
          </button>
          ${!hasSafeCover ? `
            <div class="book-cover-typography">
              <div class="c-title">${escapeHtml(b.title)}</div>
              <div class="c-author">${escapeHtml(b.author || '')}</div>
            </div>
          ` : ''}
        </div>
        <div class="book-card-body">
          <div class="book-title" data-open-book="${safeId}">${escapeHtml(b.title)}</div>
          <div class="book-author">${escapeHtml(b.author || 'Document')}${b.collection ? ` · ${escapeHtml(b.collection)}` : ''}</div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          <div class="book-card-foot">
            <span>Pg ${b.currentPage}/${b.totalPages} (${pct}%)</span>
            <button class="btn btn-ghost btn-sm" style="padding:2px 8px;font-size:0.72rem;" data-about-book="${safeId}" type="button">About</button>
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

  grid.querySelectorAll('[data-about-book]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openAboutDocumentModal(btn.dataset.aboutBook);
    });
  });
}

/**
 * ABOUT DOCUMENT SHEET (matches 1000798837.jpg: Cover, READ, TTS, Actions, Progress, Size, SHA-1, File Info, Offload)
 */
async function openAboutDocumentModal(bookId, fromReader = false) {
  const ephemeral = state.ephemeralDocs.get(bookId);
  const book = ephemeral ? ephemeral.book : await db.get('books', bookId);
  if (!book) return;

  const pct = Math.min(100, Math.round((book.currentPage / Math.max(1, book.totalPages)) * 100));
  const lastReadStr = book.lastReadAt
    ? new Date(book.lastReadAt).toLocaleString(undefined, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : 'Not read yet';
  const tagsList = Array.isArray(book.tags) && book.tags.length ? book.tags.map((t) => `#${escapeHtml(t)}`).join(' ') : 'None';

  openModal('About Document', `
    <div class="about-doc-hero">
      <div class="about-doc-cover">
        ${isSafeImageDataUrl(book.coverUrl) ? `<img src="${escapeHtml(book.coverUrl)}" alt="Cover">` : `<span style="font-family:var(--font-serif);font-size:2rem;color:var(--accent-gold);">প</span>`}
      </div>
      <div style="min-width:0;flex:1;">
        <div style="font-family:var(--font-serif);font-size:1.15rem;font-weight:700;line-height:1.35;">${escapeHtml(book.title)}</div>
        <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:4px;">${escapeHtml(book.author || 'Unknown Author')}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
          <button id="aboutReadBtn" class="btn btn-gold btn-sm" type="button"><span data-icon="bookOpen"></span> READ</button>
          <button id="aboutTtsBtn" class="btn btn-ghost btn-sm" type="button"><span data-icon="headphones"></span> Read Aloud</button>
        </div>
      </div>
    </div>

    ${!book.ephemeral ? `
      <div class="about-action-bar">
        <button id="abFavBtn" class="icon-btn ${book.favorite ? 'active' : ''}" title="Favorite" type="button"><span data-icon="${book.favorite ? 'starFilled' : 'star'}"></span></button>
        <button id="abToReadBtn" class="icon-btn ${book.status === 'to-read' ? 'active' : ''}" title="Mark To Read" type="button"><span data-icon="clock"></span></button>
        <button id="abHaveReadBtn" class="icon-btn ${book.status === 'have-read' ? 'active' : ''}" title="Mark Have Read" type="button"><span data-icon="checkDouble"></span></button>
        <button id="abEditBtn" class="icon-btn" title="Rename, Tags & Collection" type="button"><span data-icon="note"></span></button>
        <button id="abDupBtn" class="icon-btn" title="Duplicate Book" type="button"><span data-icon="copy"></span></button>
        <button id="abShareBtn" class="icon-btn" title="Share File" type="button"><span data-icon="share"></span></button>
        <button id="abOffloadBtn" class="icon-btn" title="Offload File Binary (Free Space, Keep Notes)" type="button"><span data-icon="offload"></span></button>
        <button id="abDelBtn" class="icon-btn" title="Delete Book" type="button" style="color:#f38896;"><span data-icon="trash"></span></button>
      </div>
    ` : ''}

    <div class="about-meta-row">
      <div><strong>${pct}%, ${escapeHtml(lastReadStr)}</strong></div>
      <div class="k">Current progress (Page ${book.currentPage} of ${book.totalPages}) &amp; last read time</div>
    </div>
    <div class="about-meta-row">
      <div><strong>${escapeHtml((book.format || 'PDF').toUpperCase())}, ${formatBytes(book.fileSize || 0)}${book.offloaded ? ' · Offloaded (0 KB stored)' : book.ephemeral ? ' · RAM Only (0 Storage)' : ''}</strong></div>
      <div class="k">File format and storage status</div>
    </div>
    <div class="about-meta-row">
      <div><strong>Tags:</strong> ${tagsList} ${book.collection ? `· <strong>Collection:</strong> ${escapeHtml(book.collection)}` : ''}</div>
      <div class="k">Organization</div>
    </div>
    <div class="about-meta-row">
      <div><code>SHA-1: ${escapeHtml(book.sha1 || 'Unavailable')}</code></div>
      <div class="k">Document file identifier</div>
    </div>
    <div class="about-meta-row" style="border-bottom:none;">
      <div><strong>Filename:</strong> ${escapeHtml(book.fileName || book.title)}</div>
      ${book.pdfMetaTitle && book.pdfMetaTitle !== book.title ? `<div class="k">Embedded PDF internal title (ignored to keep filename): “${escapeHtml(book.pdfMetaTitle)}”</div>` : `<div class="k">Original imported file</div>`}
    </div>
  `, [
    { label: 'Close', cls: 'btn-ghost', onClick: (c) => c() }
  ]);

  $('aboutReadBtn').addEventListener('click', () => {
    closeModal();
    if (!fromReader) openBookInReader(book.id);
  });
  $('aboutTtsBtn').addEventListener('click', async () => {
    closeModal();
    if (!fromReader) await openBookInReader(book.id);
    if ($('ttsDock').classList.contains('hidden')) toggleTtsDock();
  });

  if (!book.ephemeral) {
    $('abFavBtn').addEventListener('click', async () => {
      book.favorite = !book.favorite;
      await db.put('books', book);
      syncActiveBookRecord(book);
      await refreshAllViews();
      openAboutDocumentModal(book.id, fromReader);
    });
    $('abToReadBtn').addEventListener('click', async () => {
      book.status = 'to-read';
      await db.put('books', book);
      syncActiveBookRecord(book);
      await refreshAllViews();
      showToast('Marked as To Read.');
      openAboutDocumentModal(book.id, fromReader);
    });
    $('abHaveReadBtn').addEventListener('click', async () => {
      book.status = 'have-read';
      book.currentPage = book.totalPages || book.currentPage;
      await db.put('books', book);
      syncActiveBookRecord(book);
      await refreshAllViews();
      showToast('Marked as Have Read.');
      openAboutDocumentModal(book.id, fromReader);
    });
    $('abEditBtn').addEventListener('click', () => openEditBookModal(book.id));
    $('abDupBtn').addEventListener('click', async () => {
      const fRec = await db.get('files', book.id);
      const newId = uid('doc');
      await db.put('books', { ...book, id: newId, title: `${book.title} (Copy)`, addedAt: Date.now() });
      if (fRec) await db.put('files', { ...fRec, id: newId });
      closeModal();
      await refreshAllViews();
      showToast('Book duplicated.');
    });
    $('abShareBtn').addEventListener('click', async () => {
      const fRec = await db.get('files', book.id);
      if (!fRec) { showToast('Offloaded book — re-link file first to share.'); return; }
      const blob = fRec.binary
        ? new Blob([fRec.binary], { type: 'application/pdf' })
        : new Blob([(fRec.pages || []).join('\n\n')], { type: 'text/plain' });
      const file = new File([blob], book.fileName || `${book.title}.${book.format}`, { type: blob.type });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: book.title, files: [file] }).catch(() => {});
      } else {
        const u = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = u; a.download = file.name; a.click();
        setTimeout(() => URL.revokeObjectURL(u), 3000);
        showToast('File exported for sharing.');
      }
    });
    $('abOffloadBtn').addEventListener('click', async () => {
      if (book.offloaded) {
        state.pendingRelinkBookId = book.id;
        closeModal();
        $('relinkBookInput').click();
        return;
      }
      await offloadBookBinary(book.id);
      closeModal();
    });
    $('abDelBtn').addEventListener('click', async () => {
      await db.deleteBookCascade(book.id);
      state.openTabs = state.openTabs.filter((t) => t.id !== book.id);
      closeModal();
      if (fromReader) await closeReader();
      await refreshAllViews();
      showToast('Book and all associated notes/edits deleted.');
    });
  }
}

async function openEditBookModal(bookId) {
  const [book, collections] = await Promise.all([db.get('books', bookId), db.getAll('collections')]);
  if (!book) return;
  const colOptions = [`<option value="">None</option>`, ...collections.map((c) =>
    `<option value="${escapeHtml(c.name)}" ${book.collection === c.name ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
  )].join('');

  openModal('Edit Book Properties', `
    <div class="field-group">
      <label class="field-label">Title (Filename: ${escapeHtml(book.fileName || '')})</label>
      <input id="editBookTitle" class="text-input" value="${escapeHtml(book.title)}">
    </div>
    <div class="field-group">
      <label class="field-label">Author</label>
      <input id="editBookAuthor" class="text-input" value="${escapeHtml(book.author || '')}">
    </div>
    <div class="field-group">
      <label class="field-label">Subject / Notes</label>
      <input id="editBookSubject" class="text-input" value="${escapeHtml(book.subject || '')}" placeholder="Optional PDF subject">
    </div>
    <div class="field-group">
      <label class="field-label">Tags (comma-separated)</label>
      <input id="editBookTags" class="text-input" value="${escapeHtml((book.tags || []).join(', '))}" placeholder="e.g., novel, favorite, study">
    </div>
    <div class="field-group">
      <label class="field-label">Collection</label>
      <select id="editBookCol" class="select-input">${colOptions}</select>
    </div>
  `, [
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Save Properties', cls: 'btn-primary', onClick: async (c) => {
        book.title = $('editBookTitle').value.trim() || book.title;
        book.author = $('editBookAuthor').value.trim();
        book.subject = $('editBookSubject').value.trim();
        book.tags = $('editBookTags').value.split(',').map((s) => s.trim()).filter(Boolean);
        book.collection = $('editBookCol').value;
        await db.put('books', book);
        if (state.activeBook?.id === book.id) {
          state.activeBook = book;
          $('readerDocTitle').textContent = book.title;
        }
        c();
        await refreshAllViews();
        showToast('Book properties updated.');
      }
    }
  ]);
}

/* =========================================================
   IMMERSIVE READER CORE + OPEN TABS + CUSTOM TOOLS STRIP
   ========================================================= */
async function openBookInReader(bookId, jumpToPage = null) {
  if (state.aiSummaryAbortCtrl) { try { state.aiSummaryAbortCtrl.abort(); } catch {} state.aiSummaryAbortCtrl = null; }
  const token = ++state.openRequestToken;
  const ephemeral = state.ephemeralDocs.get(bookId);
  const book = ephemeral ? ephemeral.book : await db.get('books', bookId);
  let fileRec = ephemeral ? ephemeral.file : await db.get('files', bookId);

  if (!book) {
    showToast('Book record not found.');
    return;
  }
  if (book.inVault && !ephemeral) {
    if (!vaultSession.isUnlocked()) {
      proV4Suite?.openVaultAuthDialog(() => void openBookInReader(bookId, jumpToPage));
      return;
    }
    try {
      const decBuf = await vaultSession.decryptBookBinary(book.id);
      if (decBuf) {
        fileRec = { id: book.id, binary: decBuf, mime: 'application/pdf', fromVault: true };
      }
    } catch (err) {
      showToast(`Vault decrypt failed: ${err.message}`);
      return;
    }
  }
  if (!fileRec) {
    // Book was offloaded to save local storage — prompt to re-select local file!
    openModal('Offloaded Book — Re-select File', `
      <p style="font-size:0.86rem;color:var(--text-secondary);margin-top:0;">
        <strong>${escapeHtml(book.title)}</strong> was offloaded to save browser storage. Your progress (Page ${book.currentPage}), bookmarks, and quotes are safely preserved.
      </p>
      <p style="font-size:0.84rem;color:var(--text-secondary);">Select the local file again to resume reading right where you left off.</p>
    `, [
      { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
      {
        label: 'Select File & Resume', cls: 'btn-primary', onClick: (c) => {
          c();
          state.pendingRelinkBookId = book.id;
          $('relinkBookInput').click();
        }
      }
    ]);
    return;
  }

  state.activeBook = book;
  state.activeFile = fileRec;
  state.isQuickMode = Boolean(book.ephemeral);
  state.currentPage = Math.max(1, Math.min(jumpToPage || book.currentPage || 1, book.totalPages || 1));
  state.prefs.zoom = Number(book.zoom) > 0.5 ? Number(book.zoom) : 1.0;
  state.pageRotation = book.format === 'pdf' ? (Number(book.rotation) || 0) : 0;
  if ((state.prefs.orientationPref || 'auto') === 'auto' && screen.orientation?.unlock) {
    try { screen.orientation.unlock(); } catch {}
  }
  state.jumpHistory = [];
  state.visitedScrollPages = new Set([state.currentPage]);
  updateJumpBackPill();
  $('zoomLabel').textContent = `${Math.round(state.prefs.zoom * 100)}%`;
  state.reflowPdfMode = false;
  state.activeSearchQuery = '';
  state.activeSearchRegex = null;
  editMgr.activeTool = null;
  editMgr.resetHistory();
  searchEngine.invalidate(book.id);

  // Track multi-document open tabs
  if (!state.openTabs.some((t) => t.id === book.id)) {
    state.openTabs.push({ id: book.id, title: book.title });
    if (state.openTabs.length > 6) state.openTabs.shift();
  }
  renderOpenDocTabs();

  $('readerOverlay').classList.remove('hidden');
  $('readerDocTitle').textContent = book.title;
  $('pageRotateDegLabel').textContent = `Page ${state.pageRotation}°`;
  $('exportAnnotatedPdfBtn').classList.toggle('hidden', book.format !== 'pdf');
  $('reflowToggleBtn').classList.toggle('hidden', book.format !== 'pdf');
  $('reflowToggleBtn').classList.remove('btn-gold');
  $('reflowToggleBtn').classList.add('btn-ghost');
  $('ocrPageFloatBtn').classList.add('hidden');
  $('floatingNotePanel').classList.add('hidden');
  setReaderChrome(true);
  renderCustomToolsStrip();

  if (book.format === 'pdf') {
    $('readerStage').innerHTML = `<div style="padding:60px;color:var(--text-secondary);">Opening ${escapeHtml(book.title)}…</div>`;
    try {
      const info = await pdfCtrl.openPdf(fileRec.binary, (wrongPass) => promptPdfPassword(wrongPass));
      if (token !== state.openRequestToken) return;
      if (info.numPages !== book.totalPages) {
        book.totalPages = info.numPages;
        if (!book.ephemeral) await db.put('books', book);
      }
    } catch (err) {
      if (err?.cancelled || token !== state.openRequestToken) return;
      showToast(`Could not open PDF: ${err.message}`);
      closeReader();
      return;
    }
  } else {
    await pdfCtrl.destroy();
    book.totalPages = (fileRec.pages || ['']).length;
  }

  if (token !== state.openRequestToken) return;
  state.activeAnnotations = await db.getByIndex('annotations', 'documentId', book.id);
  state.activeEdits = await db.getByIndex('edits', 'documentId', book.id);
  state.activeBookmarks = await db.getByIndex('bookmarks', 'documentId', book.id);

  book.lastReadAt = Date.now();
  if (!book.ephemeral) await db.put('books', book);

  await renderActiveDocument();
  startReadingSessionTimer();
  if (state.prefs.wakeLockEnabled) requestWakeLock();
}

function renderOpenDocTabs() {
  const bar = $('docTabsBar');
  const strip = $('customToolsStrip');
  if (state.openTabs.length <= 1) {
    bar.classList.add('hidden');
    strip.classList.remove('with-tabs');
    return;
  }
  bar.classList.remove('hidden');
  strip.classList.add('with-tabs');
  bar.innerHTML = state.openTabs.map((t) => `
    <div class="doc-tab-pill ${t.id === state.activeBook?.id ? 'active' : ''}" data-tab-open="${escapeHtml(String(t.id))}">
      <span class="tab-label">${escapeHtml(t.title)}</span>
      <button type="button" data-tab-close="${escapeHtml(String(t.id))}" style="color:var(--text-muted);font-weight:700;">×</button>
    </div>
  `).join('');

  bar.querySelectorAll('[data-tab-open]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-tab-close]')) return;
      const id = el.dataset.tabOpen;
      if (id !== state.activeBook?.id) openBookInReader(id);
    });
  });
  bar.querySelectorAll('[data-tab-close]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.tabClose;
      state.openTabs = state.openTabs.filter((t) => t.id !== id);
      if (state.ephemeralDocs.has(id)) state.ephemeralDocs.delete(id);
      if (id === state.activeBook?.id) {
        if (state.openTabs.length) openBookInReader(state.openTabs[state.openTabs.length - 1].id);
        else closeReader();
      } else {
        renderOpenDocTabs();
      }
    });
  });
}

function renderCustomToolsStrip() {
  const strip = $('customToolsStrip');
  const isPdf = state.activeBook?.format === 'pdf';
  const enabledIds = Array.isArray(state.prefs.customTools) ? state.prefs.customTools : DEFAULT_PREFS.customTools;
  const tools = ALL_CUSTOM_TOOLS.filter((t) => enabledIds.includes(t.id) && (!t.pdfOnly || isPdf));

  strip.innerHTML = tools.map((t) => `
    <button class="ctool-btn ${editMgr.activeTool === t.id || (t.id === 'reflow' && state.reflowPdfMode) ? 'active' : ''}" data-ctool="${t.id}" type="button">
      ${iconHtml(t.icon)} <span>${t.label}</span>
    </button>
  `).join('') + `
    <button class="ctool-btn" data-ctool="customize" type="button" title="Add or Remove Custom Tools">
      ${iconHtml('wrench')}
    </button>
  `;

  strip.querySelectorAll('[data-ctool]').forEach((btn) => {
    btn.addEventListener('click', () => triggerCustomTool(btn.dataset.ctool));
  });
}

async function triggerCustomTool(toolId) {
  if (toolId === 'customize') {
    openCustomizeToolsModal();
    return;
  }
  if (toolId === 'goto') { openGoToPageModal(); return; }
  if (toolId === 'rotate90') { handleOrientationAction('rotate90'); return; }
  if (toolId === 'reflow') { $('reflowToggleBtn').click(); renderCustomToolsStrip(); return; }
  if (toolId === 'organize') { openPageOrganizerModal(); return; }
  if (toolId === 'ruler') { toggleReadingRuler(); renderCustomToolsStrip(); return; }
  if (toolId === 'autoscroll') { toggleAutoScroll(); renderCustomToolsStrip(); return; }
  if (toolId === 'snapshot') { shareCurrentPageSnapshot(); return; }
  if (toolId === 'note') {
    openFloatingStickyNote({ mode: 'new', selection: { page: state.currentPage, text: `Page ${state.currentPage} Note`, rectangles: [{ x: 0.08, y: 0.08, width: 0.14, height: 0.03 }] } });
    return;
  }
  if (toolId === 'undo') { await undoLastEdit(); return; }
  if (toolId === 'redo') { await redoLastEdit(); return; }

  // Toggle interactive PDF editor tool
  if (editMgr.activeTool === toolId) {
    setActiveEditorTool(null);
    return;
  }

  if (toolId === 'signature') {
    openSignaturePadModal();
    return;
  }
  if (toolId === 'stamp') {
    openStampPickerModal();
    return;
  }
  if (toolId === 'audio') {
    openVoiceNoteRecorderModal();
    return;
  }
  setActiveEditorTool(toolId);
  const tips = {
    text: 'Tap anywhere on the PDF page to add a text box.',
    ink: 'Draw directly on the page with your finger or mouse. Tap Draw again to stop.',
    image: 'Tap anywhere on the PDF page to insert an image.',
    cover: 'Tap page to place a visual black cover box (NOTE: original PDF text remains in file; not for confidential redaction).'
  };
  if (tips[toolId]) showToast(tips[toolId], 3200);
}

function setActiveEditorTool(toolId) {
  editMgr.activeTool = toolId;
  renderCustomToolsStrip();
  document.querySelectorAll('.page-frame').forEach((frame) => {
    renderEditsIntoFrame(frame);
  });
}

function openCustomizeToolsModal() {
  const activeSet = new Set(state.prefs.customTools || DEFAULT_PREFS.customTools);
  openModal('Create Custom Toolbar · Add Tools', `
    <p style="font-size:0.84rem;color:var(--text-secondary);margin-top:0;">Choose which tools appear in your quick reader toolbar:</p>
    <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;">
      ${ALL_CUSTOM_TOOLS.map((t) => `
        <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;background:var(--bg-surface-2);cursor:pointer;font-size:0.84rem;">
          <input type="checkbox" class="ctool-chk" value="${t.id}" ${activeSet.has(t.id) ? 'checked' : ''}>
          ${iconHtml(t.icon)} <span>${t.label}</span>
        </label>
      `).join('')}
    </div>
  `, [
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Save Toolbar', cls: 'btn-primary', onClick: async (c) => {
        const chosen = Array.from(document.querySelectorAll('.ctool-chk:checked')).map((el) => el.value);
        state.prefs.customTools = chosen.length ? chosen : ['note', 'goto'];
        await savePrefs();
        renderCustomToolsStrip();
        c();
        showToast('Custom toolbar saved!');
      }
    }
  ]);
}

function openGoToPageModal() {
  if (!state.activeBook) return;
  const total = state.activeBook.totalPages || 1;
  openModal('Go to Page', `
    <p style="font-size:0.86rem;color:var(--text-secondary);margin-top:0;">Enter Page Number (1 – ${total})</p>
    <div class="field-group">
      <input id="goToPageInput" type="number" inputmode="numeric" min="1" max="${total}" value="${state.currentPage}" class="text-input" style="font-size:1.2rem;text-align:center;" autofocus>
    </div>
  `, [
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Go', cls: 'btn-primary', onClick: (c) => {
        const target = Number($('goToPageInput').value);
        if (target >= 1 && target <= total) {
          c();
          goToPage(target, { recordHistory: true });
        }
      }
    }
  ]);
  setTimeout(() => {
    const inp = $('goToPageInput');
    if (inp) {
      inp.focus();
      inp.select();
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          const target = Number(inp.value);
          if (target >= 1 && target <= total) { closeModal(); goToPage(target, { recordHistory: true }); }
        }
      });
    }
  }, 50);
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
  if (state.aiSummaryAbortCtrl) { try { state.aiSummaryAbortCtrl.abort(); } catch {} state.aiSummaryAbortCtrl = null; }
  ttsEngine.stop(false);
  $('ttsDock').classList.add('hidden');
  $('floatingNotePanel').classList.add('hidden');
  $('orientationBar').classList.add('hidden');
  $('readingRuler')?.classList.add('hidden');
  $('jumpBackPill')?.classList.add('hidden');
  stopAutoScroll();
  closeStudioDrawer();
  hideSelectionPopover();
  stopReadingSessionTimer();
  releaseWakeLock();
  if (screen.orientation?.unlock) try { screen.orientation.unlock(); } catch {}
  state.touchLocked = false;
  $('touchLockShield').classList.add('hidden');
  stopVoiceRecorder();
  stopScannerCamera();
  await pdfCtrl.destroy();
  $('readerOverlay').classList.add('hidden');
  // Release Quick Open (0-storage) ArrayBuffer from RAM on close (Finding #19)
  if (state.activeBook?.ephemeral) {
    const ephId = state.activeBook.id;
    state.ephemeralDocs.delete(ephId);
    state.openTabs = state.openTabs.filter((t) => t.id !== ephId);
  }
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
  try { if ('wakeLock' in navigator) state.wakeLockSentinel = await navigator.wakeLock.request('screen'); } catch {}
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
  $('readerDocSub').textContent = `Page ${state.currentPage} of ${total} · ${pct}%${state.isQuickMode ? ' · 0-Storage' : ''}`;
  $('pageCounterPill').textContent = `${state.currentPage} / ${total}`;
  $('pageScrubber').max = String(total);
  $('pageScrubber').value = String(state.currentPage);

  // Update distraction-free bottom progress bar & bookmark/quote dots
  $('minimalProgressFill').style.width = `${pct}%`;
  const track = $('minimalProgressTrack');
  track.querySelectorAll('.minimal-progress-dot').forEach((d) => d.remove());
  const markerPages = new Set([
    ...state.activeBookmarks.map((b) => Number(b.page)),
    ...state.activeAnnotations.map((a) => Number(a.page))
  ]);
  for (const mp of markerPages) {
    const dot = document.createElement('span');
    dot.className = 'minimal-progress-dot';
    dot.style.left = `${(mp / Math.max(1, total)) * 100}%`;
    track.appendChild(dot);
  }

  const isBm = state.activeBookmarks.some((b) => Number(b.page) === Number(state.currentPage));
  $('readerBookmarkBtn').innerHTML = iconHtml(isBm ? 'bookmarkFilled' : 'bookmark');
  $('readerBookmarkBtn').classList.toggle('active', isBm);
}

async function persistCurrentPage() {
  if (!state.activeBook) return;
  if (state.activeBook.ephemeral) {
    state.activeBook.currentPage = state.currentPage;
    return;
  }
  const fresh = (await db.get('books', state.activeBook.id)) || state.activeBook;
  const nextStatus = (fresh.totalPages > 0 && state.currentPage >= fresh.totalPages)
    ? 'have-read'
    : (state.currentPage > 1 && fresh.status !== 'have-read' ? 'reading' : fresh.status);
  const merged = {
    ...fresh,
    currentPage: state.currentPage,
    lastReadAt: Date.now(),
    status: nextStatus
  };
  state.activeBook = merged;
  await db.put('books', merged);
}

function updateJumpBackPill() {
  const pill = $('jumpBackPill');
  if (!pill) return;
  const last = state.jumpHistory[state.jumpHistory.length - 1];
  if (last && state.activeBook && last !== state.currentPage) {
    pill.textContent = `↩ Return to p.${last}`;
    pill.classList.remove('hidden');
  } else {
    pill.classList.add('hidden');
  }
}

async function goToPage(pageNum, { recordHistory = false } = {}) {
  if (!state.activeBook) return;
  const clamped = Math.max(1, Math.min(pageNum, state.activeBook.totalPages || 1));
  if (recordHistory && Math.abs(clamped - state.currentPage) > 2) {
    state.jumpHistory.push(state.currentPage);
    if (state.jumpHistory.length > 10) state.jumpHistory.shift();
  }
  if (clamped !== state.currentPage) {
    recordReadingActivity({ pagesTurned: 1 }).catch(() => {});
  }
  clearActiveTextSelection();
  state.currentPage = clamped;
  await persistCurrentPage();
  updateReaderHeaderCounters();
  updateJumpBackPill();

  if (state.activeBook.format === 'pdf' && state.prefs.layoutMode === 'vertical' && !state.reflowPdfMode) {
    const target = $('readerStage').querySelector(`.page-frame[data-page="${clamped}"]`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else {
    await renderActiveDocument();
    $('readerViewport').scrollTop = 0;
  }
}

function stepPage(delta) {
  if (!state.activeBook) return;
  const step = state.prefs.layoutMode === 'spread' && !state.reflowPdfMode ? delta * 2 : delta;
  goToPage(state.currentPage + step, { recordHistory: false });
}

/**
 * FIX #4 & #5: Instant 0ms GPU CSS preview zoom + debounced 220ms crisp Hi-DPI swap,
 * automatically persisted per-PDF so EVERY page of the same PDF uses this exact zoom!
 */
function previewGpuZoom(targetZoom) {
  $('zoomLabel').textContent = `${Math.round(targetZoom * 100)}%`;
  const frames = $('readerStage').querySelectorAll('.page-frame, .reflow-page');
  frames.forEach((frame) => {
    const baseZoom = Number(frame.dataset.renderedZoom || state.prefs.zoom || 1);
    const ratio = targetZoom / Math.max(0.2, baseZoom);
    if (Math.abs(ratio - 1) > 0.005) {
      frame.classList.add('is-zooming');
      frame.style.transform = `scale(${ratio.toFixed(4)})`;
    } else {
      frame.classList.remove('is-zooming');
      frame.style.transform = '';
    }
  });
}

function applyInstantZoom(targetZoom, immediate = false) {
  const clamped = Math.max(0.6, Math.min(2.8, Number(targetZoom.toFixed(2))));
  state.prefs.zoom = clamped;
  previewGpuZoom(clamped);
  persistBookViewState();
  db.setSetting('prefs', state.prefs).catch(() => {});

  if (state.zoomDebounceTimer) clearTimeout(state.zoomDebounceTimer);
  const runCrispRender = () => {
    state.zoomDebounceTimer = null;
    if (!state.activeBook) return;
    if (state.activeBook.format === 'pdf' && !state.reflowPdfMode && state.prefs.layoutMode !== 'vertical') {
      // Zero-flicker in-place Hi-DPI refresh on existing page frames!
      renderActiveDocument({ preserveFrames: true }).catch(() => {});
    } else {
      renderActiveDocument().catch(() => {});
    }
  };
  if (immediate) runCrispRender();
  else state.zoomDebounceTimer = setTimeout(runCrispRender, 220);
}

function adjustZoom(delta) {
  applyInstantZoom(state.prefs.zoom + delta, false);
}

async function renderActiveDocument({ preserveFrames = false } = {}) {
  if (!state.activeBook) return;
  const renderGen = ++state.renderGeneration;
  const stage = $('readerStage');
  const viewport = $('readerViewport');
  const prevRelX = viewport.scrollWidth > viewport.clientWidth
    ? (viewport.scrollLeft + viewport.clientWidth / 2) / viewport.scrollWidth
    : 0.5;
  const prevRelY = viewport.scrollHeight > viewport.clientHeight
    ? (viewport.scrollTop + viewport.clientHeight / 2) / viewport.scrollHeight
    : 0.5;
  updateReaderHeaderCounters();
  hideSelectionPopover();

  if (state.activeBook.format === 'pdf' && !state.reflowPdfMode) {
    const isSpread = state.prefs.layoutMode === 'spread' && viewport.clientWidth > 680;
    const containerWidth = isSpread
      ? Math.floor((viewport.clientWidth - 48) / 2)
      : Math.min(viewport.clientWidth - 20, 1180);

    const commonOpts = {
      zoom: state.prefs.zoom,
      rotation: state.pageRotation,
      containerWidth,
      containerHeight: viewport.clientHeight,
      fitBothAxes: state.prefs.layoutMode !== 'vertical' && !(viewport.clientWidth > viewport.clientHeight * 1.08 && !isSpread && (state.pageRotation % 180 === 0)),
      marginCrop: state.prefs.marginCrop,
      invertPdf: state.prefs.invertPdf,
      getCurrentPage: () => state.currentPage,
      onVisiblePageChange: (p) => {
        if (p !== state.currentPage) {
          state.currentPage = p;
          if (!state.visitedScrollPages.has(p)) {
            state.visitedScrollPages.add(p);
            recordReadingActivity({ pagesTurned: 1 }).catch(() => {});
          }
          persistCurrentPage();
          updateReaderHeaderCounters();
        }
      },
      onRendered: (frameEl, pageNum, textLen) => {
        renderAnnotationsOnPage(frameEl, state.activeAnnotations, openAnnotationDetailModal);
        renderEditsIntoFrame(frameEl);
        if (state.activeSearchQuery) {
          searchEngine.highlightMatchesOnPdfPage(frameEl, state.activeSearchQuery, state.activeSearchOpts, -1);
        }
        if (pageNum === state.currentPage) {
          $('ocrPageFloatBtn').classList.toggle('hidden', textLen > 12);
        }
      }
    };

    if (state.prefs.layoutMode === 'vertical') {
      stage.classList.add('vertical-mode');
      await pdfCtrl.setupVirtualizedScroll(stage, viewport, commonOpts);
      const target = stage.querySelector(`.page-frame[data-page="${state.currentPage}"]`);
      if (target) target.scrollIntoView({ behavior: 'instant', block: 'start' });
    } else {
      pdfCtrl.disconnectObserver();
      stage.classList.remove('vertical-mode');
      stage.classList.toggle('spread-mode', isSpread);

      const pagesToShow = isSpread && state.currentPage < state.activeBook.totalPages
        ? [state.currentPage, state.currentPage + 1]
        : [state.currentPage];

      const existingFrames = Array.from(stage.querySelectorAll('.page-frame'));
      const canReuse = preserveFrames &&
        existingFrames.length === pagesToShow.length &&
        existingFrames.every((el, idx) => Number(el.dataset.page) === pagesToShow[idx]);

      if (canReuse) {
        for (let i = 0; i < pagesToShow.length; i++) {
          if (renderGen !== state.renderGeneration) return;
          await pdfCtrl.renderPageIntoFrame(existingFrames[i], pagesToShow[i], commonOpts);
        }
        if (renderGen !== state.renderGeneration) return;
        // Restore relative scroll center cleanly so zoom swaps never jump or shake!
        if (viewport.scrollWidth > viewport.clientWidth) {
          viewport.scrollLeft = Math.max(0, Math.round(prevRelX * viewport.scrollWidth - viewport.clientWidth / 2));
        }
        if (viewport.scrollHeight > viewport.clientHeight) {
          viewport.scrollTop = Math.max(0, Math.round(prevRelY * viewport.scrollHeight - viewport.clientHeight / 2));
        }
      } else {
        stage.innerHTML = '';
        for (const p of pagesToShow) {
          if (renderGen !== state.renderGeneration) return;
          const frame = document.createElement('div');
          frame.className = 'page-frame';
          frame.dataset.page = String(p);
          stage.appendChild(frame);
          await pdfCtrl.renderPageIntoFrame(frame, p, commonOpts);
        }
      }
      if (renderGen !== state.renderGeneration) return;
      // Quietly pre-render next & previous pages in background for instant page turns!
      pdfCtrl.schedulePrewarm(state.currentPage, commonOpts);
    }
    return;
  }

  // Reflowable Markdown/TXT OR PDF Reflow Mode!
  $('ocrPageFloatBtn').classList.add('hidden');
  stage.classList.remove('spread-mode', 'vertical-mode');
  let pageText = '';
  if (state.activeBook.format === 'pdf' && state.reflowPdfMode) {
    pageText = await pdfCtrl.getPageText(state.currentPage);
    if (!pageText) pageText = '*(No embedded text on this page — switch off Reflow and tap OCR Page for scanned PDFs.)*';
  } else {
    pageText = (state.activeFile.pages || [''])[state.currentPage - 1] || '';
  }

  const pageEl = document.createElement('article');
  pageEl.className = 'reflow-page';
  pageEl.dataset.page = String(state.currentPage);
  pageEl.dataset.rotation = '0';
  pageEl.dataset.renderedZoom = String(state.prefs.zoom);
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
   INTERACTIVE PDF EDITOR HANDLERS (TEXT, IMAGE, ESIGN, INK, STAMP, REDACT, VOICE)
   ========================================================= */
function renderEditsIntoFrame(frameEl) {
  editMgr.renderEditsOnPage(frameEl, state.activeEdits, {
    onCreateEdit: async (payload) => {
      await addPdfEditItem(payload);
    },
    onUpdateEdit: async (ed) => {
      await db.put('edits', ed);
    },
    onDeleteEdit: async (ed) => {
      await db.delete('edits', ed.id);
      state.activeEdits = state.activeEdits.filter((x) => x.id !== ed.id);
      editMgr.pushUndo({ op: 'delete', item: ed });
      renderEditsIntoFrame(frameEl);
      showToast('Edit item removed.');
    },
    onTapPlace: async ({ page, x, y, tool }) => {
      if (tool === 'text') {
        openModal('Add Text to PDF', `
          <div class="field-group">
            <label class="field-label">Text Content (English or বাংলা)</label>
            <textarea id="edTextContent" rows="2" class="textarea-input" placeholder="Type text to place on page…"></textarea>
          </div>
          <div style="display:flex;gap:10px;">
            <div class="field-group" style="flex:1;">
              <label class="field-label">Font Size</label>
              <input id="edTextSize" type="number" min="10" max="42" value="16" class="text-input">
            </div>
            <div class="field-group" style="flex:1;">
              <label class="field-label">Text Color</label>
              <input id="edTextColor" type="color" value="#141923" class="text-input" style="height:40px;padding:4px;">
            </div>
          </div>
        `, [
          { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
          {
            label: 'Place Text', cls: 'btn-primary', onClick: async (c) => {
              const txt = $('edTextContent').value.trim();
              if (!txt) return;
              await addPdfEditItem({ page, kind: 'text', x, y, text: txt, fontSize: Number($('edTextSize').value) || 16, color: $('edTextColor').value });
              setActiveEditorTool(null);
              c();
            }
          }
        ]);
      } else if (tool === 'image') {
        state.pendingImagePlacement = { page, x, y };
        $('editorImageInput').click();
      } else if (tool === 'signature' && editMgr.pendingSignatureDataUrl) {
        await addPdfEditItem({ page, kind: 'signature', x, y, width: 0.30, height: 0.11, dataUrl: editMgr.pendingSignatureDataUrl });
        setActiveEditorTool(null);
      } else if (tool === 'stamp') {
        await addPdfEditItem({ page, kind: 'stamp', x, y, text: editMgr.pendingStampText, color: '#c83e37' });
        setActiveEditorTool(null);
      } else if (tool === 'cover') {
        await addPdfEditItem({ page, kind: 'cover', x, y, width: 0.32, height: 0.045 });
        showToast('Visual cover box placed (overlay only — not secure redaction for confidential data).', 3600);
      }
    }
  });
}

async function addPdfEditItem(payload) {
  if (!state.activeBook) return;
  const item = {
    id: uid('ed'),
    documentId: state.activeBook.id,
    createdAt: Date.now(),
    ...payload
  };
  await db.put('edits', item);
  state.activeEdits.push(item);
  editMgr.pushUndo({ op: 'add', item });
  const frame = $('readerStage').querySelector(`.page-frame[data-page="${item.page}"]`);
  if (frame) renderEditsIntoFrame(frame);
}

async function undoLastEdit() {
  const act = editMgr.undoStack.pop();
  if (!act) { showToast('Nothing to undo.'); return; }
  editMgr.redoStack.push(act);
  if (act.op === 'add') {
    await db.delete('edits', act.item.id);
    state.activeEdits = state.activeEdits.filter((x) => x.id !== act.item.id);
  } else if (act.op === 'delete') {
    await db.put('edits', act.item);
    state.activeEdits.push(act.item);
  }
  const frame = $('readerStage').querySelector(`.page-frame[data-page="${act.item.page}"]`);
  if (frame) renderEditsIntoFrame(frame);
  showToast('Undone.');
}

async function redoLastEdit() {
  const act = editMgr.redoStack.pop();
  if (!act) { showToast('Nothing to redo.'); return; }
  editMgr.undoStack.push(act);
  if (act.op === 'add') {
    await db.put('edits', act.item);
    state.activeEdits.push(act.item);
  } else if (act.op === 'delete') {
    await db.delete('edits', act.item.id);
    state.activeEdits = state.activeEdits.filter((x) => x.id !== act.item.id);
  }
  const frame = $('readerStage').querySelector(`.page-frame[data-page="${act.item.page}"]`);
  if (frame) renderEditsIntoFrame(frame);
  showToast('Redone.');
}

async function openSignaturePadModal() {
  const savedSigs = await db.getAll('signatures');
  openModal('Handwritten eSign Signature', `
    <p style="font-size:0.82rem;color:var(--text-secondary);margin-top:0;">Draw your signature below or choose a saved signature, then tap anywhere on the PDF page to place it.</p>
    <canvas id="sigPadCanvas" class="sig-canvas" width="460" height="170"></canvas>
    <div style="display:flex;gap:8px;margin-top:8px;">
      <button id="sigClearBtn" class="btn btn-ghost btn-sm" type="button">Clear Pad</button>
      <input id="sigInkColor" type="color" value="#12264a" style="width:42px;height:32px;border:none;background:none;">
    </div>
    ${savedSigs.length ? `
      <div style="margin-top:12px;">
        <div class="eyebrow" style="margin-bottom:6px;">Saved Signatures</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${savedSigs.filter((s) => isSafeImageDataUrl(s.dataUrl)).map((s) => `<button type="button" class="btn btn-ghost btn-sm" data-use-sig="${escapeHtml(String(s.id))}" style="padding:4px;"><img src="${escapeHtml(s.dataUrl)}" alt="Signature" style="height:34px;background:#fff;border-radius:4px;"></button>`).join('')}
        </div>
      </div>
    ` : ''}
  `, [
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Save & Place Signature', cls: 'btn-primary', onClick: async (c) => {
        const dataUrl = $('sigPadCanvas').toDataURL('image/png');
        await saveReusableSignature(dataUrl);
        editMgr.pendingSignatureDataUrl = dataUrl;
        setActiveEditorTool('signature');
        c();
        showToast('Tap anywhere on the PDF page to place your signature.');
      }
    }
  ]);

  const canvas = $('sigPadCanvas');
  const ctx = canvas.getContext('2d');
  let down = false;
  canvas.addEventListener('pointerdown', (e) => {
    down = true;
    const r = canvas.getBoundingClientRect();
    ctx.strokeStyle = $('sigInkColor').value;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo((e.clientX - r.left) * (canvas.width / r.width), (e.clientY - r.top) * (canvas.height / r.height));
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!down) return;
    const r = canvas.getBoundingClientRect();
    ctx.lineTo((e.clientX - r.left) * (canvas.width / r.width), (e.clientY - r.top) * (canvas.height / r.height));
    ctx.stroke();
  });
  canvas.addEventListener('pointerup', () => { down = false; });
  $('sigClearBtn').addEventListener('click', () => ctx.clearRect(0, 0, canvas.width, canvas.height));

  const sigMap = new Map(savedSigs.map((s) => [s.id, s]));
  document.querySelectorAll('[data-use-sig]').forEach((b) => {
    b.addEventListener('click', () => {
      const s = sigMap.get(b.dataset.useSig);
      if (s) {
        editMgr.pendingSignatureDataUrl = s.dataUrl;
        setActiveEditorTool('signature');
        closeModal();
        showToast('Tap anywhere on the PDF page to place your signature.');
      }
    });
  });
}

function openStampPickerModal() {
  const presets = ['APPROVED', 'REVIEWED', 'CONFIDENTIAL', 'IMPORTANT', `VERIFIED · ${new Date().toLocaleDateString()}`];
  openModal('Insert PDF Stamp', `
    <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
      ${presets.map((p) => `<button class="btn btn-ghost btn-sm" data-preset-stamp="${escapeHtml(p)}" type="button">${escapeHtml(p)}</button>`).join('')}
    </div>
    <div class="field-group">
      <label class="field-label">Or Custom Stamp Text</label>
      <input id="customStampInput" class="text-input" value="APPROVED">
    </div>
  `, [
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Select & Tap Page', cls: 'btn-primary', onClick: (c) => {
        editMgr.pendingStampText = $('customStampInput').value.trim() || 'APPROVED';
        setActiveEditorTool('stamp');
        c();
        showToast('Tap anywhere on the PDF page to stamp.');
      }
    }
  ]);
  document.querySelectorAll('[data-preset-stamp]').forEach((b) => {
    b.addEventListener('click', () => { $('customStampInput').value = b.dataset.presetStamp; });
  });
}

function openVoiceNoteRecorderModal() {
  let chunks = [];
  let recordedDataUrl = null;
  const targetPage = state.currentPage;

  openModal('Attach Voice Note to Page', `
    <p style="font-size:0.84rem;color:var(--text-secondary);margin-top:0;">Record a short spoken note and pin it onto Page ${targetPage}.</p>
    <div class="field-group">
      <label class="field-label">Note Label</label>
      <input id="voiceNoteLabel" class="text-input" value="Voice Note (Pg ${targetPage})">
    </div>
    <div style="display:flex;gap:8px;align-items:center;">
      <button id="recStartBtn" class="btn btn-primary btn-sm" type="button">● Record</button>
      <button id="recStopBtn" class="btn btn-ghost btn-sm" disabled type="button">■ Stop</button>
      <span id="recStatus" style="font-size:0.8rem;color:var(--accent-gold);">Ready</span>
    </div>
    <audio id="recPreview" controls class="hidden" style="width:100%;margin-top:10px;"></audio>
  `, [
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => { stopVoiceRecorder(); c(); } },
    {
      label: 'Pin Voice Note', cls: 'btn-gold', onClick: async (c) => {
        stopVoiceRecorder();
        if (!recordedDataUrl) { showToast('Record a voice note first.'); return; }
        await addPdfEditItem({
          page: targetPage,
          kind: 'audio',
          x: 0.72,
          y: 0.12,
          label: $('voiceNoteLabel').value.trim() || 'Voice Note',
          dataUrl: recordedDataUrl
        });
        c();
        showToast('Voice note pinned! Tap the badge to play.');
      }
    }
  ]);

  const sessionId = state.modalSessionId;

  $('recStartBtn').addEventListener('click', async () => {
    try {
      stopVoiceRecorder();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (state.modalSessionId !== sessionId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      state.activeVoiceStream = stream;
      const recorder = new MediaRecorder(stream);
      state.activeVoiceRecorder = recorder;
      chunks = [];
      recorder.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (state.activeVoiceStream === stream) state.activeVoiceStream = null;
        if (state.activeVoiceRecorder === recorder) state.activeVoiceRecorder = null;
        if (state.modalSessionId !== sessionId || !chunks.length) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const reader = new FileReader();
        reader.onload = () => {
          if (state.modalSessionId !== sessionId) return;
          recordedDataUrl = reader.result;
          const prev = $('recPreview');
          if (prev) { prev.src = recordedDataUrl; prev.classList.remove('hidden'); }
          const st = $('recStatus');
          if (st) st.textContent = 'Recorded ✓';
        };
        reader.readAsDataURL(blob);
      };
      recorder.start();
      $('recStartBtn').disabled = true;
      $('recStopBtn').disabled = false;
      $('recStatus').textContent = 'Recording…';
    } catch (err) {
      if ($('recStatus')) $('recStatus').textContent = `Mic blocked: ${err.message}`;
    }
  });
  $('recStopBtn').addEventListener('click', () => {
    if (state.activeVoiceRecorder && state.activeVoiceRecorder.state !== 'inactive') {
      state.activeVoiceRecorder.stop();
    }
    if ($('recStartBtn')) $('recStartBtn').disabled = false;
    if ($('recStopBtn')) $('recStopBtn').disabled = true;
  });
}

/* =========================================================
   NON-BLOCKING FLOATING STICKY NOTES WITH THREADED REPLIES
   ========================================================= */
function openFloatingStickyNote({ mode, selection = null, ann = null }) {
  state.floatingNoteTarget = { mode, selection, ann };
  const panel = $('floatingNotePanel');
  panel.classList.remove('hidden');

  if (mode === 'edit' && ann) {
    $('fnoteTitle').textContent = `Sticky Note · Page ${ann.page}`;
    $('fnoteQuotePreview').textContent = `“${ann.text}”`;
    $('fnoteColorSel').value = ann.color || 'gold';
    const replies = ann.replies || [];
    $('fnoteRepliesList').innerHTML = [
      ann.note ? `<div class="fnote-reply"><strong>Note:</strong> ${escapeHtml(ann.note)}</div>` : '',
      ...replies.map((r) => `<div class="fnote-reply"><strong>Reply</strong> <span style="color:var(--text-muted);font-size:0.7rem;">(${new Date(r.at).toLocaleDateString()})</span>: ${escapeHtml(r.text)}</div>`)
    ].join('');
    $('fnoteInput').value = '';
    $('fnoteInput').placeholder = ann.note ? 'Add a reply (PDF stays visible)…' : 'Write your note (PDF stays visible)…';
  } else if (selection) {
    $('fnoteTitle').textContent = `New Sticky Note · Page ${selection.page}`;
    $('fnoteQuotePreview').textContent = `“${selection.text}”`;
    $('fnoteRepliesList').innerHTML = '';
    $('fnoteInput').value = '';
    $('fnoteInput').placeholder = 'Write your note (PDF stays visible)…';
  }
  $('fnoteInput').focus();
}

async function saveFloatingStickyNote() {
  const target = state.floatingNoteTarget;
  if (!target || !state.activeBook) return;
  const text = $('fnoteInput').value.trim();
  const color = $('fnoteColorSel').value;

  if (target.mode === 'new' && target.selection) {
    state.activeSelection = target.selection;
    await createAnnotationFromSelection({ type: 'highlight', color, note: text });
    $('floatingNotePanel').classList.add('hidden');
    state.floatingNoteTarget = null;
  } else if (target.mode === 'edit' && target.ann) {
    const ann = target.ann;
    ann.color = color;
    if (text) {
      if (!ann.note) ann.note = text;
      else {
        ann.replies = Array.isArray(ann.replies) ? ann.replies : [];
        ann.replies.push({ text, at: Date.now() });
      }
    }
    ann.updatedAt = Date.now();
    await db.put('annotations', ann);
    const pageEl = $('readerStage').querySelector(`[data-page="${ann.page}"]`);
    if (pageEl) renderAnnotationsOnPage(pageEl, state.activeAnnotations, openAnnotationDetailModal);
    openFloatingStickyNote({ mode: 'edit', ann });
    showToast('Sticky note updated.');
  }
}

/* =========================================================
   READER GESTURES: TAP ZONES, SWIPE, PINCH ZOOM, DOUBLE TAP, TOUCH LOCK
   ========================================================= */
function setReaderChrome(visible) {
  state.chromeVisible = visible;
  $('readerTopbar').classList.toggle('chrome-hidden', !visible);
  $('readerBottombar').classList.toggle('chrome-hidden', !visible);
  $('customToolsStrip').classList.toggle('chrome-hidden', !visible);
  $('docTabsBar').classList.toggle('chrome-hidden', !visible);
  $('minimalProgressBar').classList.toggle('visible', !visible);
  $('floatingRail').classList.toggle('chrome-open', visible);
  const orientOpen = !$('orientationBar').classList.contains('hidden');
  $('floatingRail').classList.toggle('orient-open', visible && orientOpen);
  $('autoScrollDock')?.classList.toggle('chrome-open', visible);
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

  vp.addEventListener('click', (e) => {
    if (state.touchLocked || editMgr.activeTool) return;
    if (e.target.closest('.ann-hit') || e.target.closest('.editor-item') || e.target.closest('button') || e.target.closest('a')) return;

    // If selection popover is open and user taps outside it, deselect text cleanly without flipping pages
    const popVisible = !$('selectionPopover').classList.contains('hidden');
    const sel = window.getSelection();
    const hasSelText = Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
    if (popVisible) {
      // Ignore the immediate synthetic click that follows a mouse drag selection
      if (Date.now() - (state._lastSelectionShownAt || 0) < 350) return;
      clearActiveTextSelection();
      return;
    }
    if (hasSelText) return;

    // Hit-test existing geometric highlights (needed because PDF .text-layer sits above SVG layer!)
    const pageEl = e.target.closest('.page-frame, .reflow-page');
    if (pageEl) {
      const hitAnn = findAnnotationAtPoint(pageEl, e.clientX, e.clientY);
      if (hitAnn) {
        openAnnotationDetailModal(hitAnn);
        return;
      }
    }

    const now = Date.now();
    if (now - lastTapTime < 280) {
      lastTapTime = 0;
      const nextZ = state.prefs.zoom > 1.15 ? 1.0 : 1.55;
      applyInstantZoom(nextZ, false);
      showToast(`Zoom ${Math.round(nextZ * 100)}%`);
      return;
    }
    lastTapTime = now;

    // Always evaluate tap zones against the screen viewport rect (works reliably before AND after zoom!)
    // AND automatically rotate tap zones when the page is rotated 90° / 180° / 270°!
    const rect = vp.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
    if (state.prefs.tapZonesEnabled && (state.prefs.layoutMode !== 'vertical' || state.reflowPdfMode)) {
      const rot = state.reflowPdfMode ? 0 : ((state.pageRotation % 360) + 360) % 360;
      let action = 'center';
      if (rot === 90) {
        if (relY < 0.28) action = 'prev';
        else if (relY > 0.72) action = 'next';
      } else if (rot === 270) {
        if (relY > 0.72) action = 'prev';
        else if (relY < 0.28) action = 'next';
      } else if (rot === 180) {
        if (relX > 0.72) action = 'prev';
        else if (relX < 0.28) action = 'next';
      } else {
        if (relX < 0.28) action = 'prev';
        else if (relX > 0.72) action = 'next';
      }

      if (action === 'prev') { stepPage(-1); flashTapIndicator('left', '‹ Prev'); return; }
      if (action === 'next') { stepPage(1); flashTapIndicator('right', 'Next ›'); return; }
    }
    setReaderChrome(!state.chromeVisible);
  });

  vp.addEventListener('touchstart', (e) => {
    if (state.touchLocked || editMgr.activeTool === 'ink') return;
    if (e.touches.length === 2) {
      pinchStartDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      pinchStartZoom = state.prefs.zoom;
    } else if (e.touches.length === 1) {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }
  }, { passive: true });

  vp.addEventListener('touchmove', (e) => {
    if (state.touchLocked || editMgr.activeTool === 'ink') return;
    if (e.touches.length === 2 && pinchStartDist > 0) {
      e.preventDefault(); // Prevent Android Chrome from fighting pinch-zoom with native scroll bounce
      const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      const nextZoom = Math.max(0.6, Math.min(2.8, pinchStartZoom * (dist / pinchStartDist)));
      state._pendingPinchZoom = Number(nextZoom.toFixed(2));
      // Instant 60fps GPU preview live under your fingers!
      previewGpuZoom(state._pendingPinchZoom);
    }
  }, { passive: false });

  vp.addEventListener('touchend', (e) => {
    if (state.touchLocked || editMgr.activeTool === 'ink') return;
    if (state._pendingPinchZoom) {
      const z = state._pendingPinchZoom;
      state._pendingPinchZoom = null;
      pinchStartDist = 0;
      applyInstantZoom(z, false);
      return;
    }
    // Disable swipe page-turn while deeply zoomed in so panning never accidentally flips pages
    if (state.panLocked || state.prefs.zoom > 1.15 || (state.prefs.layoutMode === 'vertical' && !state.reflowPdfMode)) return;
    if (e.changedTouches.length === 1) {
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      const sel = window.getSelection();
      if (sel && sel.toString().trim()) return;
      const rot = state.reflowPdfMode ? 0 : ((state.pageRotation % 360) + 360) % 360;
      if (rot === 90 || rot === 270) {
        if (Math.abs(dy) > 68 && Math.abs(dy) > Math.abs(dx) * 1.5) {
          stepPage(rot === 90 ? (dy < 0 ? 1 : -1) : (dy > 0 ? 1 : -1));
        }
      } else if (Math.abs(dx) > 68 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        stepPage(rot === 180 ? (dx > 0 ? 1 : -1) : (dx < 0 ? 1 : -1));
      }
    }
  }, { passive: true });

  const syncSelectionPopover = () => {
    if ($('readerOverlay').classList.contains('hidden') || state.touchLocked || editMgr.activeTool) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      if (!$('selectionPopover').classList.contains('hidden')) {
        hideSelectionPopover();
      }
      return;
    }
    const anchorNode = sel.anchorNode;
    const containerEl = (anchorNode?.nodeType === 1 ? anchorNode : anchorNode?.parentElement)?.closest('.page-frame, .reflow-page');
    if (!containerEl) return;

    const geo = captureSelectionGeometry(sel, containerEl);
    if (!geo) return;
    state.activeSelection = geo;
    state._lastSelectionShownAt = Date.now();
    showSelectionPopover(sel.getRangeAt(0).getBoundingClientRect());
  };

  let selChangeTimer = null;
  document.addEventListener('selectionchange', () => {
    if ($('readerOverlay').classList.contains('hidden') || state.touchLocked || editMgr.activeTool) return;
    clearTimeout(selChangeTimer);
    selChangeTimer = setTimeout(syncSelectionPopover, 180);
  });

  const handleSelectionEnd = () => {
    if ($('readerOverlay').classList.contains('hidden') || state.touchLocked || editMgr.activeTool) return;
    setTimeout(syncSelectionPopover, 70);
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

function clearActiveTextSelection() {
  try {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) sel.removeAllRanges();
  } catch {}
  hideSelectionPopover();
}

function findAnnotationAtPoint(pageEl, clientX, clientY) {
  if (!pageEl || !state.activeAnnotations.length) return null;
  const rect = pageEl.getBoundingClientRect();
  if (rect.width < 10 || rect.height < 10) return null;
  const rx = (clientX - rect.left) / rect.width;
  const ry = (clientY - rect.top) / rect.height;
  const pageNum = Number(pageEl.dataset.page || 1);
  const pageRot = Number(pageEl.dataset.rotation || 0);
  const pad = 0.014;

  const isReflow = pageEl.classList.contains('reflow-page');
  for (let i = state.activeAnnotations.length - 1; i >= 0; i--) {
    const ann = state.activeAnnotations[i];
    if (Number(ann.page) !== pageNum) continue;
    const hitRects = (isReflow && Array.isArray(ann._liveRects)) ? ann._liveRects : (ann.rectangles || []);
    for (const raw of hitRects) {
      const r = isReflow ? raw : rotateRect(raw, pageRot);
      if (rx >= r.x - pad && rx <= r.x + r.width + pad && ry >= r.y - pad && ry <= r.y + r.height + pad) {
        return ann;
      }
    }
  }
  return null;
}

/* =========================================================
   UNIQUE PRO READING FEATURES: FOCUS RULER, AUTO-SCROLL,
   PAGE SNAPSHOT SHARE & TAP-ZONE VISUAL GUIDE
   ========================================================= */
function toggleReadingRuler() {
  state.prefs.readingRulerEnabled = !state.prefs.readingRulerEnabled;
  savePrefs();
  showToast(state.prefs.readingRulerEnabled ? 'Focus Reading Ruler ON — drag the right tab up/down.' : 'Focus Reading Ruler OFF.');
}

function setupReadingRulerDrag() {
  const ruler = $('readingRuler');
  const handle = $('readingRulerHandle');
  if (!ruler || !handle) return;
  let dragging = false;
  handle.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    dragging = true;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const pct = Math.max(8, Math.min(86, (e.clientY / window.innerHeight) * 100));
    ruler.style.top = `${pct}%`;
  });
  handle.addEventListener('pointerup', () => { dragging = false; });
}

function toggleAutoScroll() {
  if (!$('autoScrollDock').classList.contains('hidden')) {
    stopAutoScroll();
    return;
  }
  $('autoScrollDock').classList.remove('hidden');
  $('autoScrollDock').classList.toggle('chrome-open', state.chromeVisible);
  resumeAutoScroll();
  showToast('Hands-free Auto-Scroll started.');
}

function resumeAutoScroll() {
  state.autoScrollActive = true;
  $('autoScrollToggleBtn').textContent = 'Pause';
  const vp = $('readerViewport');
  let lastTs = performance.now();
  const tick = (now) => {
    if (!state.autoScrollActive) return;
    const dt = Math.min(50, now - lastTs);
    lastTs = now;
    vp.scrollTop += (state.autoScrollSpeed * dt) * 0.06;
    if (vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 2 && state.activeBook && state.currentPage < state.activeBook.totalPages && state.prefs.layoutMode !== 'vertical') {
      stepPage(1);
    }
    state.autoScrollRaf = requestAnimationFrame(tick);
  };
  state.autoScrollRaf = requestAnimationFrame(tick);
}

function pauseAutoScroll() {
  state.autoScrollActive = false;
  if (state.autoScrollRaf) cancelAnimationFrame(state.autoScrollRaf);
  state.autoScrollRaf = null;
  if ($('autoScrollToggleBtn')) $('autoScrollToggleBtn').textContent = 'Resume';
}

function stopAutoScroll() {
  pauseAutoScroll();
  $('autoScrollDock')?.classList.add('hidden');
}

function showTapZoneGuidePreview() {
  const guide = $('tapZoneGuide');
  if (!guide) return;
  const rot = state.reflowPdfMode ? 0 : ((state.pageRotation % 360) + 360) % 360;
  guide.classList.remove('hidden', 'rotated-90', 'rotated-180', 'rotated-270');
  if (rot === 90) guide.classList.add('rotated-90');
  else if (rot === 180) guide.classList.add('rotated-180');
  else if (rot === 270) guide.classList.add('rotated-270');
  setTimeout(() => guide.classList.add('hidden'), 2200);
}

async function shareCurrentPageSnapshot() {
  if (!state.activeBook || state.activeBook.format !== 'pdf') return;
  const frame = $('readerStage').querySelector(`.page-frame[data-page="${state.currentPage}"]`);
  const blob = await pdfCtrl.capturePageSnapshotBlob(frame, state.activeAnnotations);
  if (!blob) { showToast('Render page first to take a snapshot.'); return; }
  const fname = `${state.activeBook.title.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 32)}_p${state.currentPage}.png`;
  const file = new File([blob], fname, { type: 'image/png' });
  if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ title: `${state.activeBook.title} (Page ${state.currentPage})`, files: [file] });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = fname; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showToast(`Saved Page ${state.currentPage} snapshot PNG!`);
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
    ...(Number.isSafeInteger(state.activeSelection.startOffset) ? {
      startOffset: state.activeSelection.startOffset,
      endOffset: state.activeSelection.endOffset
    } : {}),
    note,
    replies: [],
    createdAt: now,
    updatedAt: now
  };
  await db.put('annotations', ann);
  state.activeAnnotations.push(ann);

  const pageEl = $('readerStage').querySelector(`[data-page="${ann.page}"]`);
  if (pageEl) renderAnnotationsOnPage(pageEl, state.activeAnnotations, openAnnotationDetailModal);
  updateReaderHeaderCounters();

  window.getSelection()?.removeAllRanges();
  hideSelectionPopover();
  showToast('Quote saved with geometric coordinates.');
}

function openAnnotationDetailModal(ann) {
  const bookTitle = state.activeBook?.title || 'Book';
  const bookAuthor = state.activeBook?.author || '';
  const colorOpts = Object.keys(COLOR_PALETTE).map((k) =>
    `<option value="${k}" ${ann.color === k ? 'selected' : ''}>${COLOR_PALETTE[k].label}</option>`
  ).join('');

  openModal(`Quote · Page ${ann.page}`, `
    <div class="quote-text" style="border-left:4px solid ${(COLOR_PALETTE[ann.color] || COLOR_PALETTE.gold).stroke};padding-left:12px;margin-bottom:14px;">
      “${escapeHtml(ann.text)}”
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px;">
      <button id="annQuickCopyBtn" class="btn btn-ghost btn-sm" type="button"><span data-icon="copy"></span> Copy</button>
      <button id="annQuickShareBtn" class="btn btn-gold btn-sm" type="button"><span data-icon="share"></span> Share</button>
      <button id="annQuickCardBtn" class="btn btn-ghost btn-sm" type="button"><span data-icon="image"></span> Quote Card</button>
      <button id="annQuickFloatBtn" class="btn btn-ghost btn-sm" type="button"><span data-icon="note"></span> Floating Reply</button>
    </div>
    <div class="field-group">
      <label class="field-label">Highlight Color</label>
      <select id="editAnnColor" class="select-input">${colorOpts}</select>
    </div>
    <div class="field-group">
      <label class="field-label">Personal Note</label>
      <textarea id="editAnnNote" rows="2" class="textarea-input">${escapeHtml(ann.note || '')}</textarea>
    </div>
  `, [
    {
      label: 'Unhighlight / Delete', cls: 'btn-danger', onClick: async (c) => {
        await db.delete('annotations', ann.id);
        state.activeAnnotations = state.activeAnnotations.filter((x) => x.id !== ann.id);
        const pageEl = $('readerStage').querySelector(`[data-page="${ann.page}"]`);
        if (pageEl) renderAnnotationsOnPage(pageEl, state.activeAnnotations, openAnnotationDetailModal);
        updateReaderHeaderCounters();
        c();
        renderQuotesDirectory();
        showToast('Highlight removed.');
      }
    },
    { label: 'Close', cls: 'btn-ghost', onClick: (c) => c() },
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
        showToast('Quote updated.');
      }
    }
  ]);

  $('annQuickCopyBtn')?.addEventListener('click', () => copyQuoteText(ann.text, bookTitle, ann.page, ann.note));
  $('annQuickShareBtn')?.addEventListener('click', () => {
    closeModal();
    shareQuoteText(ann.text, bookTitle, ann.page, ann.note, bookAuthor);
  });
  $('annQuickCardBtn')?.addEventListener('click', () => {
    closeModal();
    openQuoteCardModal({ text: ann.text, note: ann.note, bookTitle, author: bookAuthor, page: ann.page, color: ann.color });
  });
  $('annQuickFloatBtn')?.addEventListener('click', () => {
    closeModal();
    openFloatingStickyNote({ mode: 'edit', ann });
  });
}

function openQuoteCardModal(payload) {
  openModal('Shareable Quote Card Studio', `
    <canvas id="quoteCardCanvas" class="quote-canvas-preview"></canvas>
  `, [
    { label: 'Close', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Share Image', cls: 'btn-gold', onClick: async () => {
        const canvas = $('quoteCardCanvas');
        if (!canvas) return;
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!blob) return;
        const file = new File([blob], `porashona-quote-p${payload.page}.png`, { type: 'image/png' });
        if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({
              title: payload.bookTitle || 'পড়াশোনা Quote Card',
              text: formatQuoteString(payload.text, payload.bookTitle, payload.page, payload.note),
              files: [file]
            });
            return;
          } catch (err) {
            if (err?.name === 'AbortError') return;
          }
        }
        // Fallback: download PNG if browser cannot share image files directly
        const link = document.createElement('a');
        link.download = file.name;
        link.href = URL.createObjectURL(blob);
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 4000);
        showToast('Direct image share unavailable — downloaded PNG card.');
      }
    },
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

function formatQuoteString(text, bookTitle = '', page = 1, note = '') {
  let out = `“${String(text || '').trim()}”
— ${bookTitle || 'পড়াশোনা'} (Page ${page})`;
  if (note && String(note).trim()) out += `

Note: ${String(note).trim()}`;
  return out;
}

async function copyTextReliably(plainText) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(plainText);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = plainText;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, plainText.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

async function copyQuoteText(text, bookTitle = '', page = 1, note = '') {
  const formatted = formatQuoteString(text, bookTitle, page, note);
  const ok = await copyTextReliably(formatted);
  showToast(ok ? 'Quote copied to clipboard.' : 'Could not access clipboard.');
}

async function shareQuoteText(text, bookTitle = '', page = 1, note = '', author = '') {
  const formatted = formatQuoteString(text, bookTitle, page, note);
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: bookTitle || 'পড়াশোনা Quote', text: formatted });
      return;
    } catch (err) {
      // User closed the native share sheet — do not fall back or show an error
      if (err?.name === 'AbortError') return;
    }
  }
  // Reliable fallback share sheet (WhatsApp, Email, Copy, or Quote Card PNG)
  const waUrl = `https://wa.me/?text=${encodeURIComponent(formatted)}`;
  const mailUrl = `mailto:?subject=${encodeURIComponent(bookTitle || 'পড়াশোনা Quote')}&body=${encodeURIComponent(formatted)}`;
  openModal('Share Quote', `
    <div class="field-group">
      <label class="field-label">Formatted Quote</label>
      <textarea id="shareFallbackTextarea" rows="4" class="textarea-input" readonly>${escapeHtml(formatted)}</textarea>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <a class="btn btn-primary btn-sm" href="${waUrl}" target="_blank" rel="noopener">WhatsApp ↗</a>
      <a class="btn btn-ghost btn-sm" href="${mailUrl}">Email ↗</a>
      <button id="shareFallbackCopyBtn" class="btn btn-ghost btn-sm" type="button"><span data-icon="copy"></span> Copy Text</button>
      <button id="shareFallbackCardBtn" class="btn btn-gold btn-sm" type="button"><span data-icon="image"></span> Share PNG Card</button>
    </div>
  `, [{ label: 'Close', cls: 'btn-ghost', onClick: (c) => c() }]);

  $('shareFallbackCopyBtn')?.addEventListener('click', async () => {
    const ok = await copyTextReliably(formatted);
    showToast(ok ? 'Quote copied!' : 'Select and copy the text above.');
  });
  $('shareFallbackCardBtn')?.addEventListener('click', () => {
    closeModal();
    openQuoteCardModal({ text, note, bookTitle: bookTitle || 'পড়াশোনা', author, page, color: 'gold' });
  });
}

/* =========================================================
   PDF STUDIO MODALS: SCANNER, CREATOR, MERGER, PAGE ORGANIZER/EXTRACTOR
   ========================================================= */
function stopScannerCamera() {
  if (state.scannerStream) {
    state.scannerStream.getTracks().forEach((t) => t.stop());
    state.scannerStream = null;
  }
}

function openScannerStudioModal() {
  const captured = [];
  let filterMode = 'bw';

  openModal('HD Document Scanner → PDF', `
    <div class="scanner-stage">
      <video id="scannerVideo" autoplay playsinline muted></video>
      <div class="scanner-guide"></div>
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;align-items:center;justify-content:space-between;">
      <div style="display:flex;gap:6px;">
        <button id="scanSnapBtn" class="btn btn-primary btn-sm" type="button"><span data-icon="camera"></span> Capture</button>
        <button id="scanUploadBtn" class="btn btn-ghost btn-sm" type="button">Add Photos</button>
        <input id="scanPhotoInput" type="file" accept="image/*" multiple class="hidden">
      </div>
      <select id="scanFilterSel" class="select-input" style="width:auto;padding:5px 8px;font-size:0.78rem;">
        <option value="bw" selected>HD B&amp;W Scan</option>
        <option value="crisp">Crisp Color</option>
        <option value="original">Original</option>
      </select>
    </div>
    <div id="scannerStrip" class="scanner-strip"></div>
    <div class="field-group" style="margin-top:6px;">
      <label class="field-label">Output PDF Name</label>
      <input id="scanPdfName" class="text-input" value="Scan_${new Date().toISOString().slice(0, 10)}">
    </div>
  `, [
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Create HD PDF', cls: 'btn-gold', onClick: async (c) => {
        if (!captured.length) { showToast('Capture or add at least 1 page.'); return; }
        const title = $('scanPdfName').value.trim() || 'Scanned Document';
        showToast('Building HD PDF…');
        const buf = await buildPdfFromImageDataUrls(captured, title);
        const book = await saveGeneratedPdfToLibrary(buf, `${title}.pdf`);
        c();
        await refreshAllViews();
        openBookInReader(book.id);
      }
    }
  ]);

  const renderStrip = () => {
    $('scannerStrip').innerHTML = captured.map((url, i) => `
      <div class="scanner-thumb">
        <img src="${url}" alt="Page ${i + 1}">
        <button type="button" data-del-scan="${i}" style="position:absolute;top:2px;right:2px;width:18px;height:18px;border-radius:50%;background:#c83e37;color:#fff;font-size:11px;">×</button>
      </div>
    `).join('');
    $('scannerStrip').querySelectorAll('[data-del-scan]').forEach((b) => {
      b.addEventListener('click', () => { captured.splice(Number(b.dataset.delScan), 1); renderStrip(); });
    });
  };

  $('scanFilterSel').addEventListener('change', (e) => { filterMode = e.target.value; });
  $('scanUploadBtn').addEventListener('click', () => $('scanPhotoInput').click());
  const scannerSessionId = state.modalSessionId;

  $('scanPhotoInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    for (const f of files) {
      try {
        // Downscale to <=1800px BEFORE contrast filter to keep phone RAM low (Findings #11 & #22)
        const norm = await normalizeImageToDataUrl(f, { maxDim: 1800, preferPng: false });
        const enhanced = enhanceScanCanvas(norm.canvas, filterMode);
        captured.push(enhanced.toDataURL('image/jpeg', 0.85));
      } catch (err) {
        showToast(`Skipped unreadable image: ${err.message}`);
      }
    }
    renderStrip();
  });

  navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'environment' } }).then((stream) => {
    if (state.modalSessionId !== scannerSessionId) {
      // Modal was closed while camera permission was pending — stop immediately! (Finding #13)
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    state.scannerStream = stream;
    const vid = $('scannerVideo');
    if (vid) vid.srcObject = stream;
  }).catch(() => {
    if (state.modalSessionId === scannerSessionId) {
      showToast('Camera unavailable — tap Add Photos to scan from gallery.');
    }
  });

  $('scanSnapBtn').addEventListener('click', () => {
    const vid = $('scannerVideo');
    if (!vid || !vid.videoWidth) { showToast('Camera not ready — use Add Photos.'); return; }
    const c = document.createElement('canvas');
    c.width = vid.videoWidth; c.height = vid.videoHeight;
    c.getContext('2d').drawImage(vid, 0, 0);
    const enhanced = enhanceScanCanvas(c, filterMode);
    captured.push(enhanced.toDataURL('image/jpeg', 0.86));
    renderStrip();
    showToast(`Captured Page ${captured.length}.`);
  });
}

function openBlankPdfCreatorModal() {
  openModal('Create Blank Notebook PDF', `
    <div class="field-group">
      <label class="field-label">Notebook Title</label>
      <input id="blankPdfTitle" class="text-input" value="Notebook_${new Date().toISOString().slice(0, 10)}">
    </div>
    <div style="display:flex;gap:10px;">
      <div class="field-group" style="flex:1;">
        <label class="field-label">Pages</label>
        <input id="blankPdfPages" type="number" min="1" max="50" value="6" class="text-input">
      </div>
      <div class="field-group" style="flex:1;">
        <label class="field-label">Style</label>
        <select id="blankPdfStyle" class="select-input">
          <option value="lined">Lined</option>
          <option value="grid">Grid</option>
          <option value="blank">Plain Blank</option>
        </select>
      </div>
    </div>
  `, [
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Create & Open', cls: 'btn-primary', onClick: async (c) => {
        const title = $('blankPdfTitle').value.trim() || 'Notebook';
        const buf = await createBlankPdf({
          title,
          pageCount: Number($('blankPdfPages').value) || 6,
          template: $('blankPdfStyle').value
        });
        const book = await saveGeneratedPdfToLibrary(buf, `${title}.pdf`);
        c();
        await refreshAllViews();
        openBookInReader(book.id);
      }
    }
  ]);
}

function openTextToPdfModal() {
  openModal('Convert Text / Markdown / HTML → PDF', `
    <div class="field-group">
      <label class="field-label">Document Title</label>
      <input id="t2pTitle" class="text-input" value="Notes_${new Date().toISOString().slice(0, 10)}">
    </div>
    <div class="field-group">
      <label class="field-label">Paste Text, Markdown, or HTML (Bengali &amp; English supported)</label>
      <textarea id="t2pBody" rows="7" class="textarea-input" placeholder="এখানে বাংলা বা ইংরেজি লেখা পেস্ট করুন…"></textarea>
    </div>
  `, [
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Generate PDF', cls: 'btn-primary', onClick: async (c) => {
        const title = $('t2pTitle').value.trim() || 'Converted Notes';
        const body = $('t2pBody').value;
        if (!body.trim()) { showToast('Enter some text first.'); return; }
        showToast('Rendering Bengali/English PDF…');
        const buf = await convertTextToPdf(body, title);
        const book = await saveGeneratedPdfToLibrary(buf, `${title}.pdf`);
        c();
        await refreshAllViews();
        openBookInReader(book.id);
      }
    }
  ]);
}

async function openMergePdfsModal() {
  const books = (await db.getAll('books')).filter((b) => b.format === 'pdf' && !b.offloaded);
  openModal('Combine / Merge Multiple PDFs', `
    <p style="font-size:0.84rem;color:var(--text-secondary);margin-top:0;">Select 2 or more PDFs from your library to combine into a single PDF:</p>
    <div style="display:flex;flex-direction:column;gap:6px;max-height:220px;overflow-y:auto;margin-bottom:12px;">
      ${books.length ? books.map((b) => `
        <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;background:var(--bg-surface-2);font-size:0.84rem;cursor:pointer;">
          <input type="checkbox" class="merge-pdf-chk" value="${escapeHtml(String(b.id))}">
          <span>${escapeHtml(b.title)} (${b.totalPages}p)</span>
        </label>
      `).join('') : '<div class="empty-state">Import at least 2 PDFs into your library first.</div>'}
    </div>
    <div class="field-group">
      <label class="field-label">Merged PDF Title</label>
      <input id="mergePdfTitle" class="text-input" value="Merged_${new Date().toISOString().slice(0, 10)}">
    </div>
  `, [
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Merge & Open', cls: 'btn-primary', onClick: async (c) => {
        const ids = Array.from(document.querySelectorAll('.merge-pdf-chk:checked')).map((el) => el.value);
        if (ids.length < 2) { showToast('Select at least 2 PDFs to merge.'); return; }
        const bufs = [];
        for (const id of ids) {
          const f = await db.get('files', id);
          if (f?.binary) bufs.push(f.binary);
        }
        const title = $('mergePdfTitle').value.trim() || 'Merged PDF';
        showToast('Merging PDFs…');
        const out = await mergePdfBuffers(bufs, title);
        const book = await saveGeneratedPdfToLibrary(out, `${title}.pdf`);
        c();
        await refreshAllViews();
        openBookInReader(book.id);
      }
    }
  ]);
}

/**
 * PAGE ORGANIZER & ENHANCED PAGE EXTRACTION (Add blank, Rotate 90°, Delete, Reorder, Extract + Flatten + Auto-Open!)
 */
function openPageOrganizerModal() {
  if (!state.activeBook || state.activeBook.format !== 'pdf' || !state.activeFile?.binary) {
    showToast('Page Organizer is available for PDF documents.');
    return;
  }
  const total = state.activeBook.totalPages || 1;
  const plan = Array.from({ length: total }, (_, i) => ({ sourceIndex: i, label: `Page ${i + 1}`, extraRotate: 0, selected: false }));

  const renderPlanList = () => {
    const list = $('orgPageList');
    if (!list) return;
    list.innerHTML = plan.map((item, idx) => `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 9px;border-radius:8px;background:var(--bg-surface-2);font-size:0.8rem;">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
          <input type="checkbox" data-org-sel="${idx}" ${item.selected ? 'checked' : ''}>
          <span><strong>#${idx + 1}</strong> · ${escapeHtml(item.label)}${item.extraRotate ? ` (+${item.extraRotate}°)` : ''}</span>
        </label>
        <div style="display:flex;gap:4px;">
          <button class="btn btn-ghost btn-sm" data-org-rot="${idx}" type="button" title="Rotate 90°">↻</button>
          <button class="btn btn-ghost btn-sm" data-org-up="${idx}" type="button" title="Move Up">↑</button>
          <button class="btn btn-danger btn-sm" data-org-del="${idx}" type="button" title="Delete Page">×</button>
        </div>
      </div>
    `).join('');

    list.querySelectorAll('[data-org-sel]').forEach((el) => el.addEventListener('change', () => { plan[Number(el.dataset.orgSel)].selected = el.checked; }));
    list.querySelectorAll('[data-org-rot]').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.orgRot);
      plan[i].extraRotate = (plan[i].extraRotate + 90) % 360;
      renderPlanList();
    }));
    list.querySelectorAll('[data-org-up]').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.orgUp);
      if (i > 0) { [plan[i - 1], plan[i]] = [plan[i], plan[i - 1]]; renderPlanList(); }
    }));
    list.querySelectorAll('[data-org-del]').forEach((b) => b.addEventListener('click', () => {
      if (plan.length <= 1) { showToast('PDF must have at least 1 page.'); return; }
      plan.splice(Number(b.dataset.orgDel), 1);
      renderPlanList();
    }));
  };

  openModal('Reorganize & Extract PDF Pages', `
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">
      <button id="orgAddBlankBtn" class="btn btn-ghost btn-sm" type="button">+ Add Blank Page</button>
      <label style="font-size:0.78rem;display:flex;align-items:center;gap:5px;"><input id="extFlattenChk" type="checkbox" checked> Flatten annotations</label>
      <label style="font-size:0.78rem;display:flex;align-items:center;gap:5px;"><input id="extAutoOpenChk" type="checkbox" checked> Auto-open extracted PDF</label>
    </div>
    <div id="orgPageList" style="display:flex;flex-direction:column;gap:6px;max-height:42dvh;overflow-y:auto;"></div>
  `, [
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Extract Selected → New PDF', cls: 'btn-gold', onClick: async (c) => {
        const picked = plan.filter((p) => p.selected && p.sourceIndex >= 0).map((p) => p.sourceIndex + 1);
        if (!picked.length) { showToast('Check the pages you want to extract.'); return; }
        const flatten = $('extFlattenChk').checked;
        const autoOpen = $('extAutoOpenChk').checked;
        const title = `${state.activeBook.title}_extracted`;
        const { buffer } = await extractPagesToNewPdf(state.activeFile.binary, picked, {
          flattenAnnotations: flatten,
          annotations: state.activeAnnotations,
          title
        });
        const newBook = await saveGeneratedPdfToLibrary(buffer, `${title}.pdf`);
        c();
        await refreshAllViews();
        showToast(`Extracted ${picked.length} page(s) to "${newBook.title}".`);
        if (autoOpen) openBookInReader(newBook.id);
      }
    },
    {
      label: 'Apply Reorganized Pages', cls: 'btn-primary', onClick: async (c) => {
        showToast('Rebuilding PDF…');
        const newBuf = await rebuildPdfWithPagePlan(state.activeFile.binary, plan);
        state.activeFile.binary = newBuf;
        state.activeBook.totalPages = plan.length;
        state.activeBook.fileSize = newBuf.byteLength;
        if (!state.activeBook.ephemeral) {
          await db.put('files', state.activeFile);
          await db.put('books', state.activeBook);
        }
        c();
        await openBookInReader(state.activeBook.id, 1);
        showToast('PDF pages updated!');
      }
    }
  ]);

  $('orgAddBlankBtn').addEventListener('click', () => {
    plan.push({ sourceIndex: -1, label: 'Blank Page', extraRotate: 0, selected: false });
    renderPlanList();
  });
  renderPlanList();
}

/* =========================================================
   BOOKMARKS, MULTILINGUAL TTS & OCR
   ========================================================= */
async function toggleCurrentBookmark() {
  if (!state.activeBook) return;
  const existing = state.activeBookmarks.find((b) => Number(b.page) === Number(state.currentPage));
  if (existing) {
    await db.delete('bookmarks', existing.id);
    state.activeBookmarks = state.activeBookmarks.filter((b) => b.id !== existing.id);
    showToast(`Bookmark removed (Page ${state.currentPage}).`);
  } else {
    const bm = { id: uid('bm'), documentId: state.activeBook.id, page: state.currentPage, label: `Page ${state.currentPage}`, createdAt: Date.now() };
    await db.put('bookmarks', bm);
    state.activeBookmarks.push(bm);
    showToast(`Bookmarked Page ${state.currentPage}.`);
  }
  updateReaderHeaderCounters();
}

async function getActivePagePlainText(pageNum) {
  if (!state.activeBook) return '';
  if (state.activeBook.format === 'pdf') return await pdfCtrl.getPageText(pageNum);
  return (state.activeFile?.pages || [])[pageNum - 1] || '';
}

async function toggleTtsDock() {
  const dock = $('ttsDock');
  if (dock.classList.contains('hidden')) {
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
  if (state.activeBook && !state.activeBook.ephemeral) {
    state.activeBook.ttsResumePage = state.currentPage;
    state.activeBook.ttsResumeIdx = seg.index;
    db.put('books', state.activeBook).catch(() => {});
  }
  clearTtsHighlight();
  const reflowSpan = $('readerStage').querySelector(`.tts-sentence[data-sidx="${seg.index}"]`);
  if (reflowSpan) {
    reflowSpan.classList.add('active-sentence');
    reflowSpan.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  const pageEl = $('readerStage').querySelector(`.page-frame[data-page="${state.currentPage}"]`);
  const spans = pageEl?.querySelectorAll('.text-layer span');
  if (spans?.length) {
    const words = seg.text.toLowerCase().split(/\s+/).filter((w) => w.length > 3).slice(0, 6);
    if (words.length) {
      spans.forEach((sp) => {
        if (words.some((w) => (sp.textContent || '').toLowerCase().includes(w))) sp.classList.add('tts-spoken-span');
      });
    }
  }
}

function clearTtsHighlight() {
  $('readerStage').querySelectorAll('.active-sentence').forEach((el) => el.classList.remove('active-sentence'));
  $('readerStage').querySelectorAll('.tts-spoken-span').forEach((el) => el.classList.remove('tts-spoken-span'));
}

function updateTtsDockUi(ttsState) {
  $('ttsPlayPauseBtn').innerHTML = ttsState.isPlaying ? `${iconHtml('pause')} Pause` : `${iconHtml('play')} Play`;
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
  // Capture immutable target context BEFORE awaiting OCR (Finding #4)
  const targetBookId = state.activeBook.id;
  const targetPage = state.currentPage;
  const targetToken = state.openRequestToken;
  const frame = $('readerStage').querySelector(`.page-frame[data-page="${targetPage}"]`);
  const canvas = frame?.querySelector('canvas.pdf-canvas');
  if (!canvas) return;

  // Snapshot canvas bitmap so page changes during OCR never corrupt input
  const snap = document.createElement('canvas');
  snap.width = canvas.width;
  snap.height = canvas.height;
  snap.getContext('2d').drawImage(canvas, 0, 0);

  const btn = $('ocrPageFloatBtn');
  try {
    btn.disabled = true;
    const text = await searchEngine.runOcrOnCanvas(snap, (s) => {
      if (state.openRequestToken === targetToken && state.currentPage === targetPage) {
        btn.textContent = s;
      }
    });
    const stillSameBook = state.openRequestToken === targetToken && state.activeBook?.id === targetBookId;
    const stillSamePage = stillSameBook && state.currentPage === targetPage;
    if (stillSamePage) {
      btn.disabled = false;
      btn.innerHTML = `${iconHtml('scan')} OCR Done`;
    } else {
      btn.disabled = false;
      btn.innerHTML = `${iconHtml('scan')} OCR Page`;
    }

    if (!stillSameBook) {
      showToast(`OCR for previous book discarded (book changed).`);
      return;
    }
    if (text) {
      pdfCtrl.setOcrPageText(targetPage, text);
      await searchEngine.updatePageInIndex(targetBookId, targetPage, text);
      showToast(`OCR extracted ${text.length} chars on Page ${targetPage} — searchable & TTS ready!`);
    } else {
      showToast(`OCR completed on Page ${targetPage}, no text detected.`);
    }
  } catch (err) {
    btn.disabled = false;
    btn.innerHTML = `${iconHtml('scan')} OCR Page`;
    showToast(`OCR failed: ${err.message}`);
  }
}

/* =========================================================
   READER STUDIO SLIDE-OVER DRAWER (9 TABS: SETTINGS, SEARCH, PAGES, TOC, BOOKMARKS, QUOTES, AI, FORMS/EXPORT, TTS)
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

async function openAiKeySettingsModal() {
  const [curKey, curModel] = await Promise.all([
    db.getSetting('geminiApiKey', ''),
    db.getSetting('geminiModel', DEFAULT_GEMINI_MODEL)
  ]);
  const modelOpts = SUPPORTED_GEMINI_MODELS.map((m) =>
    `<option value="${escapeHtml(m.id)}" ${curModel === m.id ? 'selected' : ''}>${escapeHtml(m.label)}</option>`
  ).join('');

  openModal('AI Settings · Optional Gemini API', `
    <p style="font-size:0.84rem;color:var(--text-secondary);margin-top:0;line-height:1.5;">
      পড়াশোনা includes a built-in 100% offline extractive summarizer. To enable online generative AI summaries, translations, and document chat, add your personal Gemini API key (stored only in your browser's IndexedDB and sent via the <code>x-goog-api-key</code> header).
    </p>
    <div style="padding:9px 11px;border-radius:8px;background:rgba(217,155,38,0.12);border:1px solid rgba(217,155,38,0.35);font-size:0.78rem;color:var(--text-primary);margin-bottom:12px;line-height:1.45;">
      <strong>Privacy notice:</strong> When an API key is set and you run an AI action while online, the selected page or entire selected document's extracted text and your prompt are transmitted to Google's Gemini API. Whole-document summaries require a separate confirmation. Clear the key anytime to stay 100% offline.
    </div>
    <div class="field-group">
      <label class="field-label">Gemini Model</label>
      <select id="geminiModelSelect" class="select-input">${modelOpts}</select>
    </div>
    <div class="field-group">
      <label class="field-label">Gemini API Key (Optional)</label>
      <input id="geminiKeyInput" type="password" class="text-input" value="${escapeHtml(curKey)}" placeholder="AIza…">
    </div>
  `, [
    { label: 'Clear Key', cls: 'btn-danger', onClick: async (c) => { await db.setSetting('geminiApiKey', ''); c(); showToast('API key removed (Offline AI mode active).'); } },
    { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
    {
      label: 'Save Settings', cls: 'btn-primary', onClick: async (c) => {
        await db.setSetting('geminiApiKey', $('geminiKeyInput').value.trim());
        await db.setSetting('geminiModel', $('geminiModelSelect').value);
        c();
        showToast('AI settings saved locally.');
      }
    }
  ]);
}

async function renderDrawerTab(tab) {
  const body = $('drawerBody');

  if (tab === 'settings') {
    body.innerHTML = `
      <div class="field-group">
        <label class="field-label">Color Theme</label>
        <div class="chip-row">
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
        <label class="field-label"><span>Software Dimmer</span><span id="dimmerValLabel">${Math.round((1 - state.prefs.dimmer) * 100)}%</span></label>
        <input id="dimmerSlider" type="range" min="0" max="0.72" step="0.04" value="${state.prefs.dimmer}">
      </div>

      <div class="field-group">
        <label class="field-label"><span>Blue-Light Amber Eye-Care</span><span id="amberValLabel">${Math.round((state.prefs.amberFilter || 0) * 100)}%</span></label>
        <input id="amberSlider" type="range" min="0" max="0.45" step="0.03" value="${state.prefs.amberFilter || 0}">
      </div>

      ${state.activeBook?.format !== 'pdf' || state.reflowPdfMode ? `
        <div class="field-group">
          <label class="field-label"><span>Reflow Font Size</span><span>${state.prefs.fontSize}px</span></label>
          <input id="fontSizeSlider" type="range" min="14" max="30" step="1" value="${state.prefs.fontSize}">
        </div>
      ` : ''}

      <div class="setting-row">
        <div><div class="setting-title">Tap Zones Page Flip</div><div class="setting-desc">Tap right = Next, left = Prev, center = UI.</div></div>
        <label class="toggle"><input id="togTapZones" type="checkbox" ${state.prefs.tapZonesEnabled ? 'checked' : ''}><span class="toggle-slider"></span></label>
      </div>
      <div class="setting-row">
        <div><div class="setting-title">Smart Invert PDF (Night/Twilight)</div><div class="setting-desc">Reduces glare for dark-room reading.</div></div>
        <label class="toggle"><input id="togInvertPdf" type="checkbox" ${state.prefs.invertPdf ? 'checked' : ''}><span class="toggle-slider"></span></label>
      </div>
      <div class="setting-row">
        <div><div class="setting-title">Margin Auto-Crop (PDF)</div><div class="setting-desc">Trims white margins for larger text.</div></div>
        <label class="toggle"><input id="togMarginCrop" type="checkbox" ${state.prefs.marginCrop ? 'checked' : ''}><span class="toggle-slider"></span></label>
      </div>
      <div class="setting-row">
        <div><div class="setting-title">Keep Screen Awake (Wake Lock)</div><div class="setting-desc">Requests stay-awake while reading.</div></div>
        <label class="toggle"><input id="togWakeLock" type="checkbox" ${state.prefs.wakeLockEnabled ? 'checked' : ''}><span class="toggle-slider"></span></label>
      </div>
      <div class="setting-row">
        <div><div class="setting-title">Cache Search Index to Disk</div><div class="setting-desc">Off by default to keep local storage minimal.</div></div>
        <label class="toggle"><input id="togPersistIdx" type="checkbox" ${state.prefs.persistSearchIndex ? 'checked' : ''}><span class="toggle-slider"></span></label>
      </div>
      <div class="setting-row">
        <div><div class="setting-title">Focus Reading Ruler</div><div class="setting-desc">Draggable horizontal line guide for concentration.</div></div>
        <label class="toggle"><input id="togRuler" type="checkbox" ${state.prefs.readingRulerEnabled ? 'checked' : ''}><span class="toggle-slider"></span></label>
      </div>
      <div style="margin-top:12px;display:flex;flex-direction:column;gap:8px;">
        <button id="drawerShowTapZonesBtn" class="btn btn-ghost btn-sm" style="width:100%;" type="button">Preview Tap Zones (Prev / Menu / Next)</button>
        <button id="drawerCustToolsBtn" class="btn btn-ghost btn-sm" style="width:100%;" type="button">${iconHtml('wrench')} Customize Quick Toolbar</button>
      </div>
    `;

    body.querySelectorAll('[data-rtheme]').forEach((b) => b.addEventListener('click', () => { state.prefs.readerTheme = b.dataset.rtheme; savePrefs(); renderDrawerTab('settings'); }));
    $('drawerLayoutSel').addEventListener('change', (e) => { state.prefs.layoutMode = e.target.value; savePrefs(); renderActiveDocument(); });
    $('dimmerSlider').addEventListener('input', (e) => { state.prefs.dimmer = Number(e.target.value); $('dimmerValLabel').textContent = `${Math.round((1 - state.prefs.dimmer) * 100)}%`; savePrefs(); });
    $('amberSlider').addEventListener('input', (e) => { state.prefs.amberFilter = Number(e.target.value); $('amberValLabel').textContent = `${Math.round(state.prefs.amberFilter * 100)}%`; savePrefs(); });
    $('togRuler').addEventListener('change', (e) => { state.prefs.readingRulerEnabled = e.target.checked; savePrefs(); });
    $('drawerShowTapZonesBtn').addEventListener('click', () => { closeStudioDrawer(); showTapZoneGuidePreview(); });
    $('fontSizeSlider')?.addEventListener('input', (e) => { state.prefs.fontSize = Number(e.target.value); savePrefs(); });
    $('togTapZones').addEventListener('change', (e) => { state.prefs.tapZonesEnabled = e.target.checked; savePrefs(); });
    $('togInvertPdf').addEventListener('change', (e) => { state.prefs.invertPdf = e.target.checked; savePrefs(); renderActiveDocument(); });
    $('togMarginCrop').addEventListener('change', (e) => { state.prefs.marginCrop = e.target.checked; savePrefs(); renderActiveDocument(); });
    $('togWakeLock').addEventListener('change', (e) => { state.prefs.wakeLockEnabled = e.target.checked; savePrefs(); if (e.target.checked) requestWakeLock(); else releaseWakeLock(); });
    $('togPersistIdx').addEventListener('change', (e) => { state.prefs.persistSearchIndex = e.target.checked; savePrefs(); });
    $('drawerCustToolsBtn').addEventListener('click', () => { closeStudioDrawer(); openCustomizeToolsModal(); });
    return;
  }

  if (tab === 'search') {
    body.innerHTML = `
      <div class="field-group">
        <input id="docSearchInput" class="text-input" placeholder="Search text in this book…" value="${escapeHtml(state.activeSearchQuery)}">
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
      state.activeSearchOpts = { caseSensitive: $('srchCaseChk').checked, wholeWord: $('srchWordChk').checked };
      const statusEl = $('docSearchStatus');
      const resEl = $('docSearchResults');
      if (!q.trim()) { statusEl.textContent = ''; resEl.innerHTML = ''; state.activeSearchRegex = null; renderActiveDocument(); return; }

      statusEl.textContent = 'Searching index…';
      const out = await searchEngine.search(
        state.activeBook, q, state.activeSearchOpts,
        (p) => getActivePagePlainText(p),
        (done, tot) => { statusEl.textContent = `Indexing (${done}/${tot})…`; }
      );
      if (out.cancelled) return;
      state.activeSearchRegex = out.regex;
      if (!out.totalOccurrences) {
        statusEl.textContent = 'No occurrences found. (Scanned PDF? Use OCR Page.)';
        resEl.innerHTML = '';
        return;
      }

      statusEl.textContent = `${out.totalOccurrences} occurrence(s) across ${out.pageCount} page(s)`;
      let limit = 100;
      const paint = () => {
        const slice = out.matches.slice(0, limit);
        resEl.innerHTML = slice.map((m) => {
          const hl = escapeHtml(m.snippet).replace(out.regex, (s) => `<mark>${s}</mark>`);
          return `<div class="search-hit-card ${m.globalIndex === searchEngine.activeMatchIndex ? 'active' : ''}" data-match-idx="${m.globalIndex}">
            <div style="font-size:0.72rem;color:var(--accent-gold);margin-bottom:3px;">Page ${m.page} · Match #${m.globalIndex + 1}</div>
            <div style="font-size:0.82rem;line-height:1.45;">${hl}</div>
          </div>`;
        }).join('') + (limit < out.matches.length ? `<button id="srchLoadMoreBtn" class="btn btn-ghost btn-sm" style="width:100%;margin-top:6px;" type="button">Show more (${out.matches.length - limit} left)</button>` : '');
        resEl.querySelectorAll('[data-match-idx]').forEach((c) => c.addEventListener('click', () => jumpToSearchMatch(Number(c.dataset.matchIdx))));
        $('srchLoadMoreBtn')?.addEventListener('click', () => { limit += 100; paint(); });
      };
      paint();
    };

    const jumpToSearchMatch = async (idx) => {
      const matches = searchEngine.lastResults;
      if (!matches.length) return;
      const wrapped = (idx + matches.length) % matches.length;
      searchEngine.activeMatchIndex = wrapped;
      const m = matches[wrapped];
      await goToPage(m.page, { recordHistory: true });
      const frame = $('readerStage').querySelector(`.page-frame[data-page="${m.page}"]`);
      if (frame) searchEngine.highlightMatchesOnPdfPage(frame, state.activeSearchQuery, state.activeSearchOpts, m.pageOccurrence);
      $('docSearchResults')?.querySelectorAll('.search-hit-card').forEach((c) => c.classList.toggle('active', Number(c.dataset.matchIdx) === wrapped));
      $('docSearchStatus').textContent = `Match ${wrapped + 1} of ${matches.length} (Page ${m.page})`;
    };

    let debounce = null;
    $('docSearchInput').addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(runSearch, 220); });
    $('srchCaseChk').addEventListener('change', runSearch);
    $('srchWordChk').addEventListener('change', runSearch);
    $('srchPrevMatchBtn').addEventListener('click', () => jumpToSearchMatch(searchEngine.activeMatchIndex - 1));
    $('srchNextMatchBtn').addEventListener('click', () => jumpToSearchMatch(searchEngine.activeMatchIndex + 1));
    if (state.activeSearchQuery) runSearch();
    return;
  }

  if (tab === 'thumbs') {
    const total = state.activeBook?.totalPages || 1;
    body.innerHTML = `
      ${state.activeBook?.format === 'pdf' ? `<button id="drawerOrganizeBtn" class="btn btn-gold btn-sm" style="width:100%;margin-bottom:12px;" type="button">${iconHtml('pages')} Reorganize / Extract Pages</button>` : ''}
      <div id="thumbGrid" class="thumb-grid"></div>
    `;
    $('drawerOrganizeBtn')?.addEventListener('click', () => { closeStudioDrawer(); openPageOrganizerModal(); });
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
            const c = en.target; io.unobserve(c);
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
    if (state.activeBook.format === 'pdf') items = await pdfCtrl.getOutline();
    else (state.activeFile.pages || []).forEach((txt, i) => { const m = txt.match(/^#\s+(.+)$/m); if (m) items.push({ title: m[1], page: i + 1, depth: 0 }); });
    if (!items.length) { body.innerHTML = `<div class="empty-state">No embedded Table of Contents in this document.</div>`; return; }
    body.innerHTML = items.map((it) => `
      <button class="search-hit-card" style="width:100%;text-align:left;padding-left:${12 + it.depth * 14}px;" data-toc-page="${it.page || 1}" type="button">
        <div style="display:flex;justify-content:space-between;gap:8px;"><span>${escapeHtml(it.title)}</span><span style="color:var(--accent-gold);font-size:0.76rem;">p.${it.page || '?'}</span></div>
      </button>
    `).join('');
    body.querySelectorAll('[data-toc-page]').forEach((b) => b.addEventListener('click', () => { goToPage(Number(b.dataset.tocPage), { recordHistory: true }); closeStudioDrawer(); }));
    return;
  }

  if (tab === 'bookmarks') {
    if (!state.activeBookmarks.length) { body.innerHTML = `<div class="empty-state">No bookmarks yet. Tap the bookmark icon in the top bar.</div>`; return; }
    const sorted = [...state.activeBookmarks].sort((a, b) => a.page - b.page);
    body.innerHTML = sorted.map((bm) => `
      <div class="search-hit-card" style="display:flex;justify-content:space-between;align-items:center;" data-bm-page="${bm.page}">
        <div><div style="font-weight:600;">Page ${bm.page}</div><div style="font-size:0.74rem;color:var(--text-muted);">${new Date(bm.createdAt).toLocaleDateString()}</div></div>
        <button class="icon-btn" data-del-bm="${escapeHtml(String(bm.id))}" type="button">${iconHtml('trash')}</button>
      </div>
    `).join('');
    body.querySelectorAll('[data-bm-page]').forEach((card) => card.addEventListener('click', (e) => { if (!e.target.closest('[data-del-bm]')) { goToPage(Number(card.dataset.bmPage), { recordHistory: true }); closeStudioDrawer(); } }));
    body.querySelectorAll('[data-del-bm]').forEach((btn) => btn.addEventListener('click', async () => {
      await db.delete('bookmarks', btn.dataset.delBm);
      state.activeBookmarks = state.activeBookmarks.filter((x) => x.id !== btn.dataset.delBm);
      updateReaderHeaderCounters();
      renderDrawerTab('bookmarks');
    }));
    return;
  }

  if (tab === 'quotes') {
    if (!state.activeAnnotations.length) { body.innerHTML = `<div class="empty-state">Select any passage on the page to highlight or attach sticky notes.</div>`; return; }
    const sorted = [...state.activeAnnotations].sort((a, b) => a.page - b.page);
    const byId = new Map(sorted.map((a) => [a.id, a]));
    body.innerHTML = sorted.map((a) => `
      <div class="editorial-card quote-card-item" data-color="${escapeHtml(String(a.color || 'gold'))}" style="margin-bottom:10px;padding:12px;">
        <div class="quote-text" style="font-size:0.88rem;">“${escapeHtml(a.text)}”</div>
        ${a.note ? `<div class="quote-note">${escapeHtml(a.note)}</div>` : ''}
        <div class="quote-meta-row">
          <span>Page ${a.page} · ${escapeHtml(String(a.type || 'highlight'))}${(a.replies?.length) ? ` · ${a.replies.length} reply` : ''}</span>
        </div>
        <div class="card-actions" style="padding-top:6px;">
          <button class="btn btn-ghost btn-sm" data-jump-ann="${a.page}" type="button">Go</button>
          <button class="btn btn-ghost btn-sm" data-copy-ann="${escapeHtml(String(a.id))}" type="button">Copy</button>
          <button class="btn btn-gold btn-sm" data-share-ann="${escapeHtml(String(a.id))}" type="button">Share</button>
          <button class="btn btn-danger btn-sm" data-del-ann="${escapeHtml(String(a.id))}" type="button">Remove</button>
        </div>
      </div>
    `).join('');
    body.querySelectorAll('[data-jump-ann]').forEach((b) => b.addEventListener('click', () => { goToPage(Number(b.dataset.jumpAnn), { recordHistory: true }); closeStudioDrawer(); }));
    body.querySelectorAll('[data-copy-ann]').forEach((b) => b.addEventListener('click', () => {
      const a = byId.get(b.dataset.copyAnn);
      if (a) copyQuoteText(a.text, state.activeBook?.title, a.page, a.note);
    }));
    body.querySelectorAll('[data-share-ann]').forEach((b) => b.addEventListener('click', () => {
      const a = byId.get(b.dataset.shareAnn);
      if (a) shareQuoteText(a.text, state.activeBook?.title, a.page, a.note, state.activeBook?.author);
    }));
    body.querySelectorAll('[data-del-ann]').forEach((b) => b.addEventListener('click', async () => {
      const a = byId.get(b.dataset.delAnn);
      if (!a) return;
      await db.delete('annotations', a.id);
      state.activeAnnotations = state.activeAnnotations.filter((x) => x.id !== a.id);
      const pageEl = $('readerStage').querySelector(`[data-page="${a.page}"]`);
      if (pageEl) renderAnnotationsOnPage(pageEl, state.activeAnnotations, openAnnotationDetailModal);
      updateReaderHeaderCounters();
      renderDrawerTab('quotes');
      showToast('Highlight removed.');
    }));
    return;
  }

  if (tab === 'ai') {
    const history = await getAiChatHistory(state.activeBook.id);
    body.innerHTML = `
      <div class="editorial-card" style="margin-bottom:10px;padding:10px;">
        <div style="font-size:0.72rem;color:var(--accent-gold);font-weight:700;letter-spacing:.06em;text-transform:uppercase;">Selected file · Entire document</div>
        <div style="font-weight:700;font-size:0.9rem;margin:3px 0 7px;">${escapeHtml(state.activeBook.title || 'Selected document')}</div>
        <p style="font-size:0.76rem;color:var(--text-secondary);line-height:1.45;margin:0 0 8px;">Generate a complete study summary across all readable pages, not just the page currently open. Supports Bengali and English text.</p>
        <div style="display:flex;gap:6px;">
          <button id="aiFullDocumentSummaryBtn" class="btn btn-gold btn-sm" type="button" style="flex:1;">✦ Summarize Entire Selected File</button>
          <button id="aiFullSummaryCancelBtn" class="btn btn-danger btn-sm hidden" type="button">Cancel</button>
        </div>
        <div id="aiFullSummaryProgress" role="status" aria-live="polite" style="font-size:0.75rem;color:var(--text-secondary);margin-top:7px;"></div>
      </div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:10px;">
        <button class="btn btn-gold btn-sm" data-ai-task="summarize" type="button">Summarize This Page</button>
        <button class="btn btn-ghost btn-sm" data-ai-task="translate" type="button">Translate</button>
        <button class="btn btn-ghost btn-sm" data-ai-task="define" type="button">Key Terms</button>
        <button class="btn btn-ghost btn-sm" data-ai-task="grammar" type="button">Grammar</button>
        <button class="btn btn-ghost btn-sm" data-ai-task="podcast" type="button">🎙 Podcast</button>
        <button id="aiKeyDrawerBtn" class="btn btn-ghost btn-sm" type="button">⚙ Key</button>
      </div>
      <div id="aiChatLog" class="ai-chat-log">
        ${history.length ? history.map((m) => `<div class="ai-bubble ${m.role === 'user' ? 'user' : 'assistant'}">${escapeHtml(m.text)}</div>`).join('') : `<div class="ai-bubble assistant">Ask anything about Page ${state.currentPage}, or tap Summarize / Podcast above. Works offline with local extraction, or connect a Gemini API key via ⚙ Key.</div>`}
      </div>
      <div style="display:flex;gap:6px;">
        <input id="aiPromptInput" class="text-input" placeholder="Ask about this page…">
        <button id="aiSendBtn" class="btn btn-primary btn-sm" type="button">Ask</button>
      </div>
    `;

    const runAction = async (task, promptText = '') => {
      const targetBook = state.activeBook ? { id: state.activeBook.id, title: state.activeBook.title, ephemeral: Boolean(state.activeBook.ephemeral) } : null;
      const reqToken = state.openRequestToken;
      if (!targetBook) return;
      const pageAtStart = state.currentPage;
      const log = $('aiChatLog');
      const label = promptText || `${task.toUpperCase()} · Page ${pageAtStart}`;
      if (!targetBook.ephemeral) await appendAiChatMessage(targetBook.id, 'user', label);
      if (log) {
        log.insertAdjacentHTML('beforeend', `<div class="ai-bubble user">${escapeHtml(label)}</div><div class="ai-bubble assistant" id="aiPendingBubble">Thinking…</div>`);
        log.scrollTop = log.scrollHeight;
      }

      const pageText = await getActivePagePlainText(pageAtStart);
      if (state.openRequestToken !== reqToken || state.activeBook?.id !== targetBook.id) {
        $('aiPendingBubble')?.remove();
        return;
      }
      const res = await runAiTask({ task, pageText, userPrompt: promptText, bookTitle: targetBook.title, pageNum: pageAtStart });
      $('aiPendingBubble')?.remove();
      if (state.openRequestToken !== reqToken || state.activeBook?.id !== targetBook.id) return;
      if (!targetBook.ephemeral) await appendAiChatMessage(targetBook.id, 'assistant', res.text, res.mode);
      if (log) {
        log.insertAdjacentHTML('beforeend', `<div class="ai-bubble assistant">${escapeHtml(res.text)}</div>`);
        log.scrollTop = log.scrollHeight;
      }

      if (task === 'podcast') {
        ttsEngine.loadPageText(res.text, 0);
        $('ttsDock').classList.remove('hidden');
        ttsEngine.play();
      }
    };

    const runFullDocumentSummary = async () => {
      const bookSnapshot = state.activeBook ? { id: state.activeBook.id, title: state.activeBook.title, totalPages: Number(state.activeBook.totalPages) || 1, format: state.activeBook.format, ephemeral: Boolean(state.activeBook.ephemeral) } : null;
      const requestToken = state.openRequestToken;
      if (!bookSnapshot) return;
      const btn = $('aiFullDocumentSummaryBtn');
      const cancelBtn = $('aiFullSummaryCancelBtn');
      const progress = $('aiFullSummaryProgress');
      if (!btn || btn.disabled) return;
      if (state.aiSummaryAbortCtrl) { try { state.aiSummaryAbortCtrl.abort(); } catch {} }
      const abortCtrl = new AbortController();
      state.aiSummaryAbortCtrl = abortCtrl;
      const isStale = () => abortCtrl.signal.aborted || state.activeBook?.id !== bookSnapshot.id || state.openRequestToken !== requestToken;

      btn.disabled = true;
      if (cancelBtn) {
        cancelBtn.classList.remove('hidden');
        cancelBtn.onclick = () => abortCtrl.abort();
      }
      progress.textContent = 'Extracting text from the selected file…';
      try {
        const pages = [];
        let chars = 0;
        for (let page = 1; page <= bookSnapshot.totalPages; page++) {
          if (isStale()) throw Object.assign(new Error('Summary cancelled or selected file changed.'), { name: 'AbortError' });
          const text = await getActivePagePlainText(page);
          if (text && text.trim()) {
            chars += text.length;
            if (chars > 800000) throw new Error('This file exceeds the safe 800,000-character summary limit. Split it into smaller files.');
            pages.push({ page, text });
          }
          progress.textContent = `Extracting pages: ${page}/${bookSnapshot.totalPages} · ${chars.toLocaleString()} characters`;
        }
        if (isStale()) throw Object.assign(new Error('Summary cancelled or selected file changed.'), { name: 'AbortError' });
        if (!pages.length) throw new Error('No readable text found. For scanned PDFs, run OCR on the pages first.');
        const res = await runAiDocumentSummary({
          pages,
          bookTitle: bookSnapshot.title,
          shouldAbort: isStale,
          signal: abortCtrl.signal,
          onProgress: (p) => { if (progress && !isStale()) progress.textContent = p.message || 'Summarizing…'; }
        });
        if (isStale()) throw Object.assign(new Error('Summary cancelled or selected file changed.'), { name: 'AbortError' });
        const log = $('aiChatLog');
        if (!bookSnapshot.ephemeral) await appendAiChatMessage(bookSnapshot.id, 'assistant', res.text, res.mode);
        if (log) {
          const bubble = document.createElement('div');
          bubble.className = 'ai-bubble assistant';
          bubble.textContent = `WHOLE DOCUMENT SUMMARY · ${res.pagesProcessed} pages · ${res.mode}\n\n${res.text}`;
          log.appendChild(bubble);
          log.scrollTop = log.scrollHeight;
        }
        progress.textContent = `Completed · ${res.pagesProcessed} readable pages · ${res.chunks} section(s) · ${res.mode}`;
      } catch (err) {
        if (err?.name === 'AbortError') {
          if (progress) progress.textContent = 'Summary cancelled.';
        } else {
          if (progress) progress.textContent = `Summary not completed: ${err.message}`;
          showToast(`Document summary failed: ${err.message}`);
        }
      } finally {
        if (state.aiSummaryAbortCtrl === abortCtrl) state.aiSummaryAbortCtrl = null;
        if ($('aiFullDocumentSummaryBtn')) $('aiFullDocumentSummaryBtn').disabled = false;
        if ($('aiFullSummaryCancelBtn')) $('aiFullSummaryCancelBtn').classList.add('hidden');
      }
    };

    $('aiFullDocumentSummaryBtn').addEventListener('click', async () => {
      const apiKey = await db.getSetting('geminiApiKey', '');
      if (apiKey && navigator.onLine) {
        openModal('AI Summary · Privacy Confirmation', `
          <p style="font-size:0.86rem;line-height:1.55;">You are about to summarize <strong>${escapeHtml(state.activeBook?.title || 'the selected file')}</strong> across its readable pages.</p>
          <div style="padding:10px;border:1px solid var(--border-subtle);border-radius:9px;font-size:0.8rem;line-height:1.5;"><strong>Online AI privacy notice:</strong> The extracted text of this entire file will be sent to Google Gemini using your saved API key. Do not continue with confidential or sensitive documents unless you are comfortable sharing their text with Google. You can cancel and clear your AI key to use the offline extractive summary instead.</div>
        `, [
          { label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c() },
          { label: 'Send Text & Summarize', cls: 'btn-gold', onClick: (c) => { c(); runFullDocumentSummary(); } }
        ]);
      } else {
        runFullDocumentSummary();
      }
    });
    body.querySelectorAll('[data-ai-task]').forEach((b) => b.addEventListener('click', () => runAction(b.dataset.aiTask)));
    $('aiKeyDrawerBtn').addEventListener('click', openAiKeySettingsModal);
    $('aiSendBtn').addEventListener('click', () => {
      const q = $('aiPromptInput').value.trim();
      if (!q) return;
      $('aiPromptInput').value = '';
      runAction('chat', q);
    });
    $('aiPromptInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('aiSendBtn').click(); });
    return;
  }

  if (tab === 'forms') {
    body.innerHTML = `
      <div class="eyebrow" style="margin-bottom:8px;">Convert &amp; Export Document</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:16px;">
        <button id="convToTxtBtn" class="btn btn-ghost btn-sm" type="button">Export as .TXT</button>
        <button id="convToHtmlBtn" class="btn btn-ghost btn-sm" type="button">Export as .HTML</button>
      </div>
      <div class="eyebrow" style="margin-bottom:8px;">Interactive PDF Form Fields</div>
      <div id="pdfFormFieldsArea" style="font-size:0.84rem;color:var(--text-muted);">Scanning PDF form fields…</div>
    `;

    const exportConverted = async (fmt) => {
      showToast(`Extracting ${state.activeBook.totalPages} page(s)…`);
      const pagesText = [];
      for (let p = 1; p <= state.activeBook.totalPages; p++) {
        pagesText.push(await getActivePagePlainText(p));
      }
      downloadConvertedDocument(pagesText, state.activeBook.title, fmt);
      showToast(`Exported .${fmt.toUpperCase()} file!`);
    };
    $('convToTxtBtn').addEventListener('click', () => exportConverted('txt'));
    $('convToHtmlBtn').addEventListener('click', () => exportConverted('html'));

    if (state.activeBook.format === 'pdf' && state.activeFile?.binary && proV4Suite) {
      const proBox = document.createElement('div');
      proBox.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px;';
      const actions = [
        ['🔐 AES-256 Encrypt', () => proV4Suite.openEncryptPdfModal()],
        ['💧 Watermark / Bates', () => proV4Suite.openWatermarkModal()],
        ['✂️ Split / Crop', () => proV4Suite.openSplitPdfModal()],
        ['🏷️ Info Metadata', () => void proV4Suite.openMetadataScrubberModal()],
        ['🪟 Split-View Compare', () => void proV4Suite.openSplitViewCompareModal()]
      ];
      for (const [label, fn] of actions) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-ghost btn-sm';
        b.textContent = label;
        b.addEventListener('click', fn);
        proBox.appendChild(b);
      }
      const formTarget = $('pdfFormFieldsArea');
      if (formTarget && formTarget.parentNode) {
        formTarget.parentNode.insertBefore(proBox, formTarget);
      }
    }

    if (state.activeBook.format !== 'pdf' || !state.activeFile?.binary) {
      $('pdfFormFieldsArea').innerHTML = `<div class="empty-state">Form filling is available for interactive PDF forms.</div>`;
      return;
    }

    try {
      const fields = await inspectPdfFormFields(state.activeFile.binary);
      if (!fields.length) {
        $('pdfFormFieldsArea').innerHTML = `<div class="empty-state">No interactive AcroForm fields found in this PDF. You can still use <strong>Text</strong> &amp; <strong>eSign</strong> in the toolbar to fill any flat PDF!</div>`;
        return;
      }
      $('pdfFormFieldsArea').innerHTML = `
        <div id="formInputsWrap">
          ${fields.map((f, i) => `
            <div class="field-group">
              <label class="field-label">${escapeHtml(f.name)}</label>
              ${f.type === 'PDFCheckBox'
                ? `<label style="font-size:0.84rem;"><input type="checkbox" data-ff-name="${escapeHtml(f.name)}" data-ff-type="chk" ${f.value ? 'checked' : ''}> Checked</label>`
                : f.options?.length
                  ? `<select class="select-input" data-ff-name="${escapeHtml(f.name)}" data-ff-type="sel">${f.options.map((o) => `<option value="${escapeHtml(o)}" ${o === f.value ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select>`
                  : `<input class="text-input" data-ff-name="${escapeHtml(f.name)}" data-ff-type="txt" value="${escapeHtml(String(f.value || ''))}">`
              }
            </div>
          `).join('')}
        </div>
        <button id="saveFilledFormBtn" class="btn btn-primary" style="width:100%;" type="button">Save Filled PDF Form</button>
      `;

      $('saveFilledFormBtn').addEventListener('click', async () => {
        const vals = {};
        $('formInputsWrap').querySelectorAll('[data-ff-name]').forEach((el) => {
          vals[el.dataset.ffName] = el.dataset.ffType === 'chk' ? el.checked : el.value;
        });
        const filledBuf = await saveFilledPdfForm(state.activeFile.binary, vals, false);
        state.activeFile.binary = filledBuf;
        if (!state.activeBook.ephemeral) await db.put('files', state.activeFile);
        await openBookInReader(state.activeBook.id, state.currentPage);
        closeStudioDrawer();
        showToast('PDF form saved!');
      });
    } catch (err) {
      $('pdfFormFieldsArea').innerHTML = `<div class="empty-state">Could not read form fields: ${escapeHtml(err.message)}</div>`;
    }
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
        <div><div class="setting-title">Continuous Auto-Page Turn</div><div class="setting-desc">Advance automatically when page finishes.</div></div>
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
    container.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">No quotes saved yet. Select text while reading any book to capture geometric highlights and sticky notes.</div>`;
    return;
  }

  container.innerHTML = filtered.map((a) => {
    const book = bookMap.get(a.documentId);
    return `
      <div class="editorial-card quote-card-item" data-color="${escapeHtml(String(a.color || 'gold'))}">
        <div class="quote-text">“${escapeHtml(a.text)}”</div>
        ${a.note ? `<div class="quote-note">${escapeHtml(a.note)}</div>` : ''}
        ${(a.replies || []).map((r) => `<div class="quote-note" style="margin-top:2px;">↳ ${escapeHtml(r.text)}</div>`).join('')}
        <div class="quote-meta-row">
          <span><strong>${escapeHtml(book?.title || 'Document')}</strong> · Page ${a.page}</span>
          <span>${new Date(a.createdAt).toLocaleDateString()}</span>
        </div>
        <div class="card-actions">
          <button class="btn btn-ghost btn-sm" data-q-open="${escapeHtml(String(a.documentId))}" data-q-page="${a.page}" type="button">Open</button>
          <button class="btn btn-ghost btn-sm" data-q-copy="${escapeHtml(String(a.id))}" type="button">Copy</button>
          <button class="btn btn-ghost btn-sm" data-q-share="${escapeHtml(String(a.id))}" type="button">Share</button>
          <button class="btn btn-gold btn-sm" data-q-card="${escapeHtml(String(a.id))}" type="button">Quote Card</button>
          <button class="btn btn-danger btn-sm" data-q-del="${escapeHtml(String(a.id))}" type="button">Delete</button>
        </div>
      </div>
    `;
  }).join('');

  const byId = new Map(filtered.map((a) => [a.id, a]));
  container.querySelectorAll('[data-q-open]').forEach((b) => b.addEventListener('click', () => openBookInReader(b.dataset.qOpen, Number(b.dataset.qPage))));
  container.querySelectorAll('[data-q-copy]').forEach((b) => b.addEventListener('click', () => { const a = byId.get(b.dataset.qCopy); if (a) copyQuoteText(a.text, bookMap.get(a.documentId)?.title, a.page, a.note); }));
  container.querySelectorAll('[data-q-share]').forEach((b) => b.addEventListener('click', () => { const a = byId.get(b.dataset.qShare); const bk = a ? bookMap.get(a.documentId) : null; if (a) shareQuoteText(a.text, bk?.title, a.page, a.note, bk?.author); }));
  container.querySelectorAll('[data-q-card]').forEach((b) => b.addEventListener('click', () => { const a = byId.get(b.dataset.qCard); const bk = a ? bookMap.get(a.documentId) : null; if (a) openQuoteCardModal({ text: a.text, note: a.note, bookTitle: bk?.title || '', author: bk?.author || '', page: a.page, color: a.color }); }));
  container.querySelectorAll('[data-q-del]').forEach((b) => b.addEventListener('click', async () => { await db.delete('annotations', b.dataset.qDel); await refreshAllViews(); showToast('Quote removed.'); }));
}

async function openDictionaryModal(initialWord = '', selectionCtx = null) {
  const hasCrop = Boolean(selectionCtx?.cropCanvas && selectionCtx?.cropDataUrl);
  const showCorruptNotice = Boolean(selectionCtx?.corruptedHint);

  openModal('শব্দকোষ · Dictionary & Translator', `
    ${hasCrop ? `
      <div id="dictCropBox" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 10px;border-radius:10px;background:var(--bg-surface-2);border:1px solid var(--border-subtle);margin-bottom:10px;">
        <div style="display:flex;align-items:center;gap:10px;min-width:0;">
          <img id="dictCropPreviewImg" alt="Selected PDF word" style="max-height:38px;max-width:170px;border-radius:5px;border:1px solid rgba(255,255,255,0.16);background:#fff;">
          <div id="dictOcrStatus" style="font-size:0.75rem;color:${showCorruptNotice ? 'var(--accent-gold)' : 'var(--text-secondary)'};line-height:1.35;">
            ${showCorruptNotice ? 'Legacy Bengali PDF font detected — reading exact word from image…' : 'Exact PDF word preview (wrong letters? tap OCR)'}
          </div>
        </div>
        <button id="dictScanWordOcrBtn" class="btn btn-gold btn-sm" type="button">🔍 Read Exact Word (OCR)</button>
      </div>
    ` : ''}
    <div style="display:flex;gap:8px;margin-bottom:14px;">
      <input id="dictLookupInput" class="text-input" placeholder="Enter English or বাংলা word…" value="${escapeHtml(initialWord)}">
      <button id="dictRunBtn" class="btn btn-primary" type="button">Search</button>
    </div>
    <div id="dictResultArea" style="min-height:110px;"></div>
  `, [{ label: 'Close', cls: 'btn-ghost', onClick: (c) => c() }]);

  const dictSessionId = state.modalSessionId;
  if (hasCrop && $('dictCropPreviewImg')) {
    $('dictCropPreviewImg').src = selectionCtx.cropDataUrl;
  }

  const executeLookup = async (word) => {
    const area = $('dictResultArea');
    if (!word.trim()) { area.innerHTML = `<div style="font-size:0.85rem;color:var(--text-muted);">Type any English or Bengali word for instant meaning, IPA, synonyms, Bengali meaning, or Google lookup.</div>`; return; }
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
        ${res.definitions.length ? `<ul style="margin:4px 0;padding-left:18px;font-size:0.86rem;line-height:1.55;">${res.definitions.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>` : `<div style="font-size:0.84rem;color:var(--text-secondary);">No offline/API entry found — use Google Meaning or Translate below.</div>`}
        ${res.synonyms.length ? `<div style="font-size:0.78rem;color:var(--text-secondary);"><strong>Synonyms:</strong> ${escapeHtml(res.synonyms.join(', '))}</div>` : ''}
        ${res.antonyms.length ? `<div style="font-size:0.78rem;color:var(--text-secondary);"><strong>Antonyms:</strong> ${escapeHtml(res.antonyms.join(', '))}</div>` : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">
          <a class="btn btn-ghost btn-sm" href="${getGoogleMeaningUrl(res.word)}" target="_blank" rel="noopener">Google Meaning ↗</a>
          <a class="btn btn-ghost btn-sm" href="${getGoogleTranslateUrl(res.word)}" target="_blank" rel="noopener">Google Translate ↗</a>
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">Save to Personal Vocabulary</label>
        <input id="saveVocabBn" class="text-input" placeholder="Bengali meaning / বাংলা অর্থ" value="${escapeHtml(res.bnMeaning || '')}" style="margin-bottom:6px;">
        <input id="saveVocabDef" class="text-input" placeholder="English definition / note" value="${escapeHtml(res.definitions[0] || '')}">
      </div>
      <button id="saveVocabConfirmBtn" class="btn btn-gold" style="width:100%;" type="button">Save to Vocabulary &amp; Flashcards</button>
    `;
    $('playPronAudioBtn')?.addEventListener('click', () => new Audio(res.audioUrl).play().catch(() => {}));
    $('saveVocabConfirmBtn').addEventListener('click', async () => {
      await saveVocabEntry({ word: res.word, lang: res.lang, phonetic: res.phonetic, bnMeaning: $('saveVocabBn').value.trim(), meaning: $('saveVocabDef').value.trim(), bookTitle: state.activeBook?.title || '', example: res.examples[0] || '' });
      await refreshAllViews();
      showToast(`Saved “${res.word}” to vocabulary!`);
    });
  };
  const runSelectedWordOcr = async () => {
    if (!selectionCtx?.cropCanvas) return;
    const ocrBtn = $('dictScanWordOcrBtn');
    const st = $('dictOcrStatus');
    if (ocrBtn) ocrBtn.disabled = true;
    try {
      const detected = await searchEngine.runOcrOnWordCanvas(selectionCtx.cropCanvas, (msg) => {
        if (state.modalSessionId === dictSessionId && st) st.textContent = msg;
      });
      if (state.modalSessionId !== dictSessionId) return;
      const cleanedOcr = normalizeBengaliPdfText(detected).replace(/^[\s"'“”‘’.,;:!?()—।-]+|[\s"'“”‘’.,;:!?()—।-]+$/g, '');
      if (cleanedOcr) {
        if ($('dictLookupInput')) $('dictLookupInput').value = cleanedOcr;
        if (st) st.textContent = `Exact word detected: “${cleanedOcr}” ✓`;
        await executeLookup(cleanedOcr);
      } else if (st) {
        st.textContent = 'OCR could not read word — please type or edit it below.';
      }
    } catch (err) {
      if (state.modalSessionId === dictSessionId && st) {
        st.textContent = `OCR unavailable offline (${err.message}) — edit word below.`;
      }
    } finally {
      if (state.modalSessionId === dictSessionId && ocrBtn) ocrBtn.disabled = false;
    }
  };

  $('dictScanWordOcrBtn')?.addEventListener('click', runSelectedWordOcr);
  $('dictRunBtn').addEventListener('click', () => executeLookup($('dictLookupInput').value));
  $('dictLookupInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') executeLookup($('dictLookupInput').value); });
  if (initialWord) executeLookup(initialWord);
  if (hasCrop && showCorruptNotice && navigator.onLine) {
    void runSelectedWordOcr();
  }
}

async function renderVocabDirectory() {
  const vocab = await db.getAll('vocab');
  const now = Date.now();
  const filtered = vocab.filter((v) => {
    if (state.vocabLangFilter === 'en' && v.lang !== 'en') return false;
    if (state.vocabLangFilter === 'bn' && v.lang !== 'bn') return false;
    if (state.vocabLangFilter === 'due' && (v.nextReviewAt || 0) > now) return false;
    if (state.globalSearch && !`${v.word} ${v.meaning || ''} ${v.bnMeaning || ''}`.toLowerCase().includes(state.globalSearch)) return false;
    return true;
  }).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  const list = $('vocabList');
  if (!filtered.length) {
    list.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">Your personal dictionary is empty. Select any word while reading or tap <strong>Lookup Word</strong>.</div>`;
    return;
  }

  list.innerHTML = filtered.map((v) => `
    <div class="editorial-card">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
        <div>
          <div style="font-family:var(--font-serif);font-size:1.18rem;font-weight:700;color:var(--accent-gold);">${escapeHtml(v.word)}</div>
          <div style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(v.phonetic || '')} · ${v.lang === 'bn' ? 'বাংলা' : 'EN'} · Box ${v.box || 1}/5</div>
        </div>
        <button class="icon-btn" data-del-vocab="${escapeHtml(String(v.id))}" type="button">${iconHtml('trash')}</button>
      </div>
      ${v.bnMeaning ? `<div style="font-size:0.92rem;"><strong>বাংলা:</strong> ${escapeHtml(v.bnMeaning)}</div>` : ''}
      ${v.meaning ? `<div style="font-size:0.86rem;color:var(--text-secondary);">${escapeHtml(v.meaning)}</div>` : ''}
      <div class="card-actions">
        <a class="btn btn-ghost btn-sm" href="${getGoogleMeaningUrl(v.word)}" target="_blank" rel="noopener">Google ↗</a>
        <a class="btn btn-ghost btn-sm" href="${getGoogleTranslateUrl(v.word)}" target="_blank" rel="noopener">Translate ↗</a>
      </div>
    </div>
  `).join('');

  list.querySelectorAll('[data-del-vocab]').forEach((b) => b.addEventListener('click', async () => { await db.delete('vocab', b.dataset.delVocab); await refreshAllViews(); showToast('Word removed.'); }));
}

async function startFlashcardsSession() {
  const vocab = await db.getAll('vocab');
  if (!vocab.length) { showToast('Save a few words first to practice flashcards!'); return; }
  const now = Date.now();
  const due = vocab.filter((v) => (v.nextReviewAt || 0) <= now);
  const deck = due.length ? due : vocab;
  let idx = 0;
  let revealed = false;

  const renderCard = () => {
    if (idx >= deck.length) {
      openModal('Flashcards Complete!', `<div style="text-align:center;padding:24px 0;">You reviewed ${deck.length} vocabulary card(s).</div>`, [{ label: 'Done', cls: 'btn-primary', onClick: (c) => { c(); renderVocabDirectory(); } }]);
      return;
    }
    const card = deck[idx];
    openModal(`Flashcards (${idx + 1} / ${deck.length})`, `
      <div id="fcStage" class="flashcard-stage">
        <div class="eyebrow">${card.lang === 'bn' ? 'বাংলা → English' : 'English → বাংলা'} · Tap to Flip</div>
        <div class="fc-word">${escapeHtml(card.word)}</div>
        ${card.phonetic ? `<div style="font-size:0.85rem;color:var(--text-muted);">${escapeHtml(card.phonetic)}</div>` : ''}
        ${revealed ? `<div style="width:100%;height:1px;background:var(--border-subtle);margin:6px 0;"></div>${card.bnMeaning ? `<div class="fc-meaning"><strong>${escapeHtml(card.bnMeaning)}</strong></div>` : ''}${card.meaning ? `<div style="font-size:0.9rem;color:var(--text-secondary);">${escapeHtml(card.meaning)}</div>` : ''}` : `<div style="font-size:0.82rem;color:var(--text-muted);margin-top:8px;">Tap card to reveal meaning</div>`}
      </div>
    `, revealed ? [
      { label: 'Again', cls: 'btn-danger', onClick: async () => { await rateFlashcard(card, 'again'); idx++; revealed = false; renderCard(); } },
      { label: 'Good', cls: 'btn-gold', onClick: async () => { await rateFlashcard(card, 'good'); idx++; revealed = false; renderCard(); } },
      { label: 'Easy', cls: 'btn-primary', onClick: async () => { await rateFlashcard(card, 'easy'); idx++; revealed = false; renderCard(); } }
    ] : [{ label: 'Show Meaning', cls: 'btn-primary', onClick: () => { revealed = true; renderCard(); } }]);

    $('fcStage')?.addEventListener('click', () => { if (!revealed) { revealed = true; renderCard(); } });
  };
  renderCard();
}

async function renderStatsDashboard() {
  const data = await getReadingDashboardData();
  $('statsContainer').innerHTML = renderStatsViewHtml(data);
}

// Launch App
init();
