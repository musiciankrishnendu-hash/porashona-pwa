/**
 * পড়াশোনা v4.0.0 — Zero-Trust Pro Security & Studio Suite Controller
 * 100% Safe DOM API construction (zero raw HTML string sinks / zero eval)
 */
import { db } from './db.js';
import { createZipArchive } from './zip-engine.js';
import { loadPdfJs } from './vendor-loader.js';
import {
  vaultSession,
  initializeVault,
  unlockVaultWithPassphrase,
  encryptBinaryBackupEnvelope,
  decryptBinaryBackupEnvelope,
  getRecentAuditEvents,
  logAuditEvent,
  MAX_ENCRYPTED_ENVELOPE_BYTES
} from './vault-engine.js';
import {
  parsePageRangeSpec,
  extractPagesToNewPdf,
  splitPdfEveryNPages,
  applyWatermarkAndBates,
  inspectPdfMetadata,
  updateOrScrubPdfMetadata,
  encryptPdfWithPassword,
  cropPdfMarginsAllPages,
  computeCalibratedDistance
} from './pdf-studio-tools.js';

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false || v === null) continue;
    if (k === 'className') node.className = String(v);
    else if (k === 'textContent') node.textContent = String(v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const ch of children) {
    if (ch === null || ch === undefined) continue;
    node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
  }
  return node;
}

function downloadArrayBuffer(buf, filename, mime = 'application/pdf') {
  const blob = new Blob([buf], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.replace(/[\/:*?"<>|]+/g, '_').slice(0, 140);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function openSafeDialog(title, buildBody, wide = false) {
  const backdrop = el('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title,
    style: 'z-index:2600;'
  });
  const card = el('div', {
    className: 'modal-card',
    style: wide ? 'width:min(980px,96vw);max-width:96vw;' : ''
  });
  const close = () => backdrop.remove();
  const closeBtn = el('button', { className: 'icon-btn', type: 'button', 'aria-label': 'Close' }, ['✕']);
  closeBtn.addEventListener('click', close);

  const head = el('div', { className: 'modal-head' }, [
    el('h2', { className: 'modal-title', textContent: title }),
    closeBtn
  ]);
  const body = el('div', { className: 'modal-body', style: 'display:flex;flex-direction:column;gap:12px;' });
  buildBody(body, close);
  card.append(head, body);
  backdrop.appendChild(card);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  return { close };
}

export function initProV4Suite(host) {
  const {
    showToast,
    getActiveBook,
    getActiveFile,
    persistActivePdfBuffer,
    refreshLibrary,
    exportPlainZipBlob,
    restorePlainZipFile,
    onBeforeVaultMove
  } = host;

  const ensureActivePdf = () => {
    const book = getActiveBook();
    const file = getActiveFile();
    if (!book || book.format !== 'pdf' || !file?.binary) {
      showToast('প্রথমে লাইব্রেরি থেকে একটি PDF খুলুন (Open a PDF first).');
      return null;
    }
    return { book, file };
  };

  function openVaultAuthDialog(onUnlocked) {
    void (async () => {
      const configured = await vaultSession.isConfigured();
      openSafeDialog(configured ? '🔒 ভল্ট আনলক করুন · Unlock Secure Vault' : '🔒 নিরাপদ ভল্ট তৈরি করুন · Setup Vault', (body, close) => {
        body.appendChild(
          el('p', {
            style: 'margin:0;font-size:0.84rem;color:var(--text-secondary);line-height:1.5;',
            textContent:
              'PBKDF2-HMAC-SHA256 (600,000 iterations) + AES-256-GCM (unique 96-bit IV + AAD) with best-effort local rate limiting. পাসফ্রেজ কোথাও সংরক্ষণ করা হয় না—ভুলে গেলে ভল্ট ফাইল রিকভার করা যাবে না।'
          })
        );
        const pw1 = el('input', {
          type: 'password',
          className: 'text-input',
          placeholder: 'Passphrase (min 6 characters)',
          autocomplete: 'new-password'
        });
        const pw2 = !configured
          ? el('input', {
              type: 'password',
              className: 'text-input',
              placeholder: 'Confirm Passphrase',
              autocomplete: 'new-password'
            })
          : null;
        const err = el('div', { style: 'color:#ef4444;font-size:0.84rem;font-weight:600;' });
        const submit = el('button', { className: 'btn btn-primary', type: 'button' }, [
          configured ? 'Unlock Vault' : 'Create AES-256-GCM Vault'
        ]);

        submit.addEventListener('click', async () => {
          err.textContent = '';
          submit.disabled = true;
          try {
            if (!configured) {
              if (pw1.value.length < 6) {
                err.textContent = 'কমপক্ষে ৬ অক্ষরের পাসফ্রেজ দিন।';
                return;
              }
              if (pw2 && pw1.value !== pw2.value) {
                err.textContent = 'দুটি পাসফ্রেজ মেলেনি।';
                return;
              }
              const { key } = await initializeVault(pw1.value);
              vaultSession.setKey(key);
              showToast('নিরাপদ ভল্ট তৈরি ও আনলক হয়েছে!');
              close();
              onUnlocked?.();
            } else {
              const res = await unlockVaultWithPassphrase(pw1.value);
              if (res.ok && res.key) {
                vaultSession.setKey(res.key);
                showToast('ভল্ট আনলক হয়েছে।');
                close();
                onUnlocked?.();
              } else if (res.retryAfterMs) {
                err.textContent = `ভুল চেষ্টার কারণে সাময়িকভাবে লক: ${Math.ceil(res.retryAfterMs / 1000)} সেকেন্ড অপেক্ষা করুন।`;
              } else {
                err.textContent = 'ভুল পাসফ্রেজ। আবার চেষ্টা করুন।';
              }
            }
          } finally {
            submit.disabled = false;
          }
        });

        const onEnter = (ev) => { if (ev.key === 'Enter') submit.click(); };
        pw1.addEventListener('keydown', onEnter);
        if (pw2) pw2.addEventListener('keydown', onEnter);
        body.append(pw1, pw2, err, submit);
      });
    })();
  }

  async function openVaultManagerModal() {
    if (!vaultSession.isUnlocked()) {
      openVaultAuthDialog(() => void openVaultManagerModal());
      return;
    }
    const books = (await db.getAll('books')).filter((b) => b.format === 'pdf');
    openSafeDialog('🔒 নিরাপদ ডকুমেন্ট ভল্ট · AES-256-GCM Vault', (body, close) => {
      const topRow = el('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;' }, [
        el('span', { style: 'font-size:0.84rem;color:var(--text-secondary);', textContent: 'ভল্টে সরানো PDF ফাইলগুলো IndexedDB-তে AES-256-GCM এনক্রিপ্টেড অবস্থায় থাকে।' }),
        (() => {
          const lockBtn = el('button', { className: 'btn btn-danger btn-sm', type: 'button' }, ['Lock Vault Now']);
          lockBtn.addEventListener('click', () => {
            vaultSession.lock('manual');
            showToast('ভল্ট লক করা হয়েছে।');
            close();
          });
          return lockBtn;
        })()
      ]);
      body.appendChild(topRow);

      if (!books.length) {
        body.appendChild(el('div', { className: 'empty-state', textContent: 'লাইব্রেরিতে কোনো PDF নেই।' }));
        return;
      }

      for (const b of books) {
        const row = el('div', {
          style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px;border:1px solid var(--border-subtle);border-radius:10px;'
        });
        row.appendChild(
          el('div', {}, [
            el('div', { style: 'font-weight:700;font-size:0.9rem;', textContent: `${b.inVault ? '🔒 ' : '📄 '}${b.title}` }),
            el('div', { style: 'font-size:0.78rem;color:var(--text-muted);', textContent: b.inVault ? 'AES-256-GCM Encrypted in Vault' : 'Standard Local Storage' })
          ])
        );
        const btn = el('button', { className: `btn btn-sm ${b.inVault ? 'btn-ghost' : 'btn-gold'}`, type: 'button' }, [
          b.inVault ? 'Move Out' : 'Encrypt to Vault'
        ]);
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            if (b.inVault) {
              await vaultSession.moveBookOutOfVault(b);
              showToast(`"${b.title}" ভল্ট থেকে সাধারণ লাইব্রেরিতে সরানো হয়েছে।`);
            } else {
              const fileRec = await db.get('files', b.id);
              if (!fileRec?.binary) {
                showToast('এই PDF অফলোডেড—আগে ফাইল রিলিংক করুন।');
                return;
              }
              if (typeof onBeforeVaultMove === 'function') {
                await onBeforeVaultMove(b.id);
              }
              await vaultSession.encryptBookIntoVault(b, fileRec);
              showToast(`"${b.title}" AES-256-GCM ভল্টে নিরাপদ করা হয়েছে।`);
            }
            await refreshLibrary();
            close();
            void openVaultManagerModal();
          } catch (err) {
            showToast(err.message || 'Vault operation failed');
          } finally {
            btn.disabled = false;
          }
        });
        row.appendChild(btn);
        body.appendChild(row);
      }
    }, true);
  }

  function openEncryptPdfModal() {
    const active = ensureActivePdf();
    if (!active) return;
    openSafeDialog(`🔐 AES-256 PDF এনক্রিপ্ট · ${active.book.title}`, (body, close) => {
      const uPw = el('input', { type: 'password', className: 'text-input', placeholder: 'User Password (খোলার পাসওয়ার্ড)', autocomplete: 'new-password' });
      const oPw = el('input', { type: 'password', className: 'text-input', placeholder: 'Owner Password (পারমিশন পাসওয়ার্ড)', autocomplete: 'new-password' });
      const mkCheck = (label, checked) => {
        const inp = el('input', { type: 'checkbox', checked });
        return { wrap: el('label', { style: 'display:flex;gap:8px;align-items:center;font-size:0.86rem;' }, [inp, label]), inp };
      };
      const cPrint = mkCheck('Allow High-Res Printing', true);
      const cCopy = mkCheck('Allow Text Copying', false);
      const cAnn = mkCheck('Allow Annotations & Form Filling', true);
      const cMod = mkCheck('Allow Document Modification', false);

      const goBtn = el('button', { className: 'btn btn-primary', type: 'button' }, ['Encrypt & Download Protected PDF']);
      goBtn.addEventListener('click', async () => {
        goBtn.disabled = true;
        try {
          const out = await encryptPdfWithPassword(active.file.binary, {
            userPassword: uPw.value,
            ownerPassword: oPw.value,
            allowPrint: cPrint.inp.checked,
            allowCopy: cCopy.inp.checked,
            allowAnnotate: cAnn.inp.checked,
            allowModify: cMod.inp.checked
          });
          downloadArrayBuffer(out, `${active.book.title}-AES256.pdf`);
          await logAuditEvent('security', 'pdf_aes256_export', `Exported AES-256 protected PDF: ${active.book.title}`);
          showToast('AES-256 পাসওয়ার্ড প্রোটেক্টেড PDF ডাউনলোড হয়েছে!');
          close();
        } catch (err) {
          showToast(err.message || 'Encryption failed');
        } finally {
          goBtn.disabled = false;
        }
      });

      body.append(uPw, oPw, cPrint.wrap, cCopy.wrap, cAnn.wrap, cMod.wrap, goBtn);
    });
  }

  function openWatermarkModal() {
    const active = ensureActivePdf();
    if (!active) return;
    openSafeDialog(`💧 ওয়াটারমার্ক ও Bates নম্বর · ${active.book.title}`, (body, close) => {
      const textIn = el('input', { type: 'text', className: 'text-input', value: 'CONFIDENTIAL', placeholder: 'Watermark / Header Text (ASCII)' });
      const posSel = el('select', { className: 'select-input' }, [
        el('option', { value: 'diagonal' }, ['Diagonal Center']),
        el('option', { value: 'header' }, ['Top Header']),
        el('option', { value: 'footer' }, ['Bottom Footer'])
      ]);
      const opIn = el('input', { type: 'number', className: 'text-input', value: '0.25', min: '0.05', max: '1', step: '0.05' });
      const sizeIn = el('input', { type: 'number', className: 'text-input', value: '40', min: '10', max: '96' });
      const colorIn = el('input', { type: 'color', value: '#dc2626', style: 'height:40px;width:64px;' });
      const pNumChk = el('input', { type: 'checkbox', checked: true });
      const batesIn = el('input', { type: 'text', className: 'text-input', placeholder: 'Optional Bates Prefix (e.g. EXH)' });

      const saveBtn = el('button', { className: 'btn btn-primary', type: 'button' }, ['Apply & Save to Current PDF']);
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        try {
          const out = await applyWatermarkAndBates(active.file.binary, {
            text: textIn.value,
            position: posSel.value,
            opacity: Number(opIn.value) || 0.25,
            fontSize: Number(sizeIn.value) || 40,
            colorHex: colorIn.value,
            includePageNumbers: pNumChk.checked,
            batesPrefix: batesIn.value
          });
          await persistActivePdfBuffer(out, 'ওয়াটারমার্ক ও নম্বর যুক্ত হয়েছে!');
          close();
        } catch (err) {
          showToast(err.message || 'Watermark failed');
        } finally {
          saveBtn.disabled = false;
        }
      });

      const dlBtn = el('button', { className: 'btn btn-ghost', type: 'button' }, ['Apply & Download Copy']);
      dlBtn.addEventListener('click', async () => {
        try {
          const out = await applyWatermarkAndBates(active.file.binary, {
            text: textIn.value,
            position: posSel.value,
            opacity: Number(opIn.value) || 0.25,
            fontSize: Number(sizeIn.value) || 40,
            colorHex: colorIn.value,
            includePageNumbers: pNumChk.checked,
            batesPrefix: batesIn.value
          });
          downloadArrayBuffer(out, `${active.book.title}-watermarked.pdf`);
          showToast('Watermarked copy downloaded!');
          close();
        } catch (err) {
          showToast(err.message || 'Watermark failed');
        }
      });

      body.append(
        el('label', { className: 'field-label', textContent: 'Watermark Text (English/ASCII)' }), textIn,
        el('label', { className: 'field-label', textContent: 'Position' }), posSel,
        el('label', { className: 'field-label', textContent: 'Opacity (0.05 – 1.0) & Font Size' }),
        el('div', { style: 'display:flex;gap:8px;' }, [opIn, sizeIn, colorIn]),
        el('label', { style: 'display:flex;gap:8px;align-items:center;font-size:0.86rem;' }, [pNumChk, 'Add Page Numbers (Page X / Y)']),
        el('label', { className: 'field-label', textContent: 'Bates Prefix (Optional)' }), batesIn,
        el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' }, [saveBtn, dlBtn])
      );
    });
  }

  function openSplitPdfModal() {
    const active = ensureActivePdf();
    if (!active) return;
    const total = active.book.totalPages || 1;
    openSafeDialog(`✂️ PDF স্প্লিট ও ক্রপ · ${active.book.title} (${total} p)`, (body, close) => {
      const rangeIn = el('input', { type: 'text', className: 'text-input', value: `1-${Math.min(2, total)}`, placeholder: 'e.g. 1-3, 5, 8-10' });
      const rangeBtn = el('button', { className: 'btn btn-primary', type: 'button' }, ['Extract Page Range as New PDF']);
      rangeBtn.addEventListener('click', async () => {
        try {
          const pages = parsePageRangeSpec(rangeIn.value, total);
          const { buffer } = await extractPagesToNewPdf(active.file.binary, pages, { flattenAnnotations: false, annotations: [], title: `${active.book.title}-pages` });
          downloadArrayBuffer(buffer, `${active.book.title}-pages.pdf`);
          showToast(`${pages.length} পাতা আলাদা PDF হিসেবে ডাউনলোড হয়েছে!`);
          close();
        } catch (err) {
          showToast(err.message || 'Invalid page range');
        }
      });

      const chunkIn = el('input', { type: 'number', className: 'text-input', value: '2', min: '1', max: String(total) });
      const chunkBtn = el('button', { className: 'btn btn-ghost', type: 'button' }, ['Split Every N Pages']);
      chunkBtn.addEventListener('click', async () => {
        try {
          const parts = await splitPdfEveryNPages(active.file.binary, Number(chunkIn.value) || 2);
          if (parts.length > 2) {
            const zipBlob = await createZipArchive(parts.map((p, i) => ({
              name: `${active.book.title.replace(/[\/:*?"<>|]+/g, '_')}-part${i + 1}-p${p.startPage}-${p.endPage}.pdf`,
              data: new Uint8Array(p.buffer)
            })));
            downloadArrayBuffer(await zipBlob.arrayBuffer(), `${active.book.title}-split-${parts.length}parts.zip`, 'application/zip');
            showToast(`${parts.length}টি অংশ একসাথে ZIP হিসেবে ডাউনলোড হয়েছে!`);
          } else {
            parts.forEach((p, i) => downloadArrayBuffer(p.buffer, `${active.book.title}-part${i + 1}-p${p.startPage}-${p.endPage}.pdf`));
            showToast(`${parts.length}টি অংশ ডাউনলোড হয়েছে!`);
          }
          close();
        } catch (err) {
          showToast(err.message || 'Split failed');
        }
      });

      const cropIn = el('input', { type: 'number', className: 'text-input', value: '24', min: '0', max: '180' });
      const cropBtn = el('button', { className: 'btn btn-gold', type: 'button' }, ['Adjust Visible CropBox (pt)']);
      cropBtn.addEventListener('click', async () => {
        try {
          const cropped = await cropPdfMarginsAllPages(active.file.binary, Number(cropIn.value) || 24);
          await persistActivePdfBuffer(cropped, 'সব পাতার CropBox আপডেট হয়েছে (ভিজ্যুয়াল ক্রপ)।');
          close();
        } catch (err) {
          showToast(err.message || 'Crop failed');
        }
      });

      body.append(
        el('label', { className: 'field-label', textContent: 'Page Range (e.g. 1-3, 5)' }), rangeIn, rangeBtn,
        el('hr'),
        el('label', { className: 'field-label', textContent: 'Or Split Every N Pages' }), chunkIn, chunkBtn,
        el('hr'),
        el('label', { className: 'field-label', textContent: 'Visible CropBox Margin (1–180 pt · hides edges visually; cropped content may remain recoverable in PDF)' }), cropIn, cropBtn
      );
    });
  }

  async function openMetadataScrubberModal() {
    const active = ensureActivePdf();
    if (!active) return;
    try {
      const meta = await inspectPdfMetadata(active.file.binary);
      openSafeDialog(`🏷️ PDF Info মেটাডেটা এডিটর · ${active.book.title}`, (body, close) => {
        const notice = el('p', {
          style: 'margin:0;font-size:0.8rem;color:var(--text-secondary);line-height:1.45;padding:8px 10px;border-radius:8px;background:var(--bg-surface-2);',
          textContent: 'Note: Clears or edits the 6 standard PDF Info dictionary fields only. It does not remove XMP streams, embedded files, annotations, thumbnails, or document scripts.'
        });
        const mk = (label, val) => {
          const inp = el('input', { type: 'text', className: 'text-input', value: val });
          return { lbl: el('label', { className: 'field-label', textContent: label }), inp };
        };
        const fTitle = mk('Title', meta.title);
        const fAuthor = mk('Author', meta.author);
        const fSubject = mk('Subject', meta.subject);
        const fKeywords = mk('Keywords', meta.keywords);
        const fCreator = mk('Creator', meta.creator);
        const fProducer = mk('Producer', meta.producer);

        const saveBtn = el('button', { className: 'btn btn-primary', type: 'button' }, ['Save Info Fields']);
        saveBtn.addEventListener('click', async () => {
          saveBtn.disabled = true;
          try {
            const out = await updateOrScrubPdfMetadata(active.file.binary, {
              title: fTitle.inp.value,
              author: fAuthor.inp.value,
              subject: fSubject.inp.value,
              keywords: fKeywords.inp.value,
              creator: fCreator.inp.value,
              producer: fProducer.inp.value
            }, false);
            await persistActivePdfBuffer(out, 'PDF Info ফিল্ড আপডেট হয়েছে!');
            close();
          } catch (err) {
            showToast(err.message || 'Metadata save failed');
          } finally {
            saveBtn.disabled = false;
          }
        });

        const scrubBtn = el('button', { className: 'btn btn-danger', type: 'button' }, ['🧹 Clear Standard Info Fields']);
        scrubBtn.addEventListener('click', async () => {
          scrubBtn.disabled = true;
          try {
            const out = await updateOrScrubPdfMetadata(active.file.binary, {}, true);
            await logAuditEvent('security', 'info_metadata_cleared', `Cleared standard Info fields for "${active.book.title}"`);
            await persistActivePdfBuffer(out, 'স্ট্যান্ডার্ড PDF Info ফিল্ড মুছে ফেলা হয়েছে।');
            close();
          } catch (err) {
            showToast(err.message || 'Clear Info fields failed');
          } finally {
            scrubBtn.disabled = false;
          }
        });

        body.append(
          notice,
          fTitle.lbl, fTitle.inp,
          fAuthor.lbl, fAuthor.inp,
          fSubject.lbl, fSubject.inp,
          fKeywords.lbl, fKeywords.inp,
          fCreator.lbl, fCreator.inp,
          fProducer.lbl, fProducer.inp,
          el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' }, [saveBtn, scrubBtn])
        );
      });
    } catch (err) {
      showToast(err.message || 'Metadata read failed');
    }
  }

  async function openSplitViewCompareModal() {
    const books = (await db.getAll('books')).filter((b) => b.format === 'pdf' && !b.inVault);
    if (books.length < 1) {
      showToast('Split View তুলনার জন্য লাইব্রেরিতে অন্তত ১টি সাধারণ PDF থাকা দরকার।');
      return;
    }
    const activeBook = getActiveBook();
    openSafeDialog('🪟 Split-View PDF Compare & Calibrated Measurement Ruler', (body) => {
      const mkPane = (defaultBookId, label) => {
        const sel = el('select', { className: 'select-input' }, books.map((b) =>
          el('option', { value: b.id, selected: b.id === defaultBookId }, [`${b.title} (${b.totalPages || '?'} p)`])
        ));
        const pageIn = el('input', { type: 'number', className: 'text-input', value: '1', min: '1', style: 'width:76px;' });
        const unitSel = el('select', { className: 'select-input', style: 'width:76px;' }, [
          el('option', { value: 'mm' }, ['mm']),
          el('option', { value: 'cm' }, ['cm']),
          el('option', { value: 'in' }, ['in']),
          el('option', { value: 'pt' }, ['pt'])
        ]);
        const measureOut = el('span', { style: 'font-size:0.8rem;font-weight:700;color:var(--accent-gold);' }, ['Drag on page to measure']);
        const canvas = el('canvas', { style: 'width:100%;background:#fff;border-radius:8px;cursor:crosshair;touch-action:none;' });

        let pagePt = { w: 595.28, h: 841.89 };
        let startPt = null;
        canvas.addEventListener('pointerdown', (e) => {
          const r = canvas.getBoundingClientRect();
          startPt = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
        });
        canvas.addEventListener('pointerup', (e) => {
          if (!startPt) return;
          const r = canvas.getBoundingClientRect();
          const endPt = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
          measureOut.textContent = `📏 ${computeCalibratedDistance(startPt, endPt, pagePt.w, pagePt.h, unitSel.value)}`;
          startPt = null;
        });

        const renderPane = async () => {
          const fileRec = await db.get('files', sel.value);
          if (!fileRec?.binary) return;
          const pdfjs = await loadPdfJs();
          const doc = await pdfjs.getDocument({
            data: new Uint8Array(fileRec.binary).slice(),
            enableScripting: false,
            isEvalSupported: false
          }).promise;
          try {
            const pNum = Math.max(1, Math.min(doc.numPages, Number(pageIn.value) || 1));
            pageIn.max = String(doc.numPages);
            const page = await doc.getPage(pNum);
            const unscaled = page.getViewport({ scale: 1 });
            pagePt = { w: unscaled.width, h: unscaled.height };
            const vp = page.getViewport({ scale: 1.15 });
            canvas.width = Math.floor(vp.width);
            canvas.height = Math.floor(vp.height);
            await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
          } finally {
            await doc.destroy();
          }
        };

        sel.addEventListener('change', () => void renderPane());
        pageIn.addEventListener('change', () => void renderPane());
        void renderPane();

        return el('div', { style: 'flex:1;min-width:280px;display:flex;flex-direction:column;gap:8px;' }, [
          el('strong', { textContent: label }),
          el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;' }, [sel, pageIn, unitSel]),
          measureOut,
          canvas
        ]);
      };

      const leftId = books.some((b) => b.id === activeBook?.id) ? activeBook.id : books[0].id;
      const rightId = (books.find((b) => b.id !== leftId) || books[0]).id;
      const splitWrap = el('div', { style: 'display:flex;gap:14px;flex-wrap:wrap;' }, [
        mkPane(leftId, 'Document A'),
        mkPane(rightId, 'Document B')
      ]);
      body.appendChild(splitWrap);
    }, true);
  }

  function openEncryptedBackupModal() {
    openSafeDialog('🔐 এনক্রিপ্টেড ZIP ব্যাকআপ ও রিস্টোর (.porashona.enc)', (body, close) => {
      const expPw = el('input', { type: 'password', className: 'text-input', placeholder: 'Backup Passphrase (min 6 chars)', autocomplete: 'new-password' });
      const expBtn = el('button', { className: 'btn btn-primary', type: 'button' }, ['Export AES-256-GCM Encrypted ZIP Backup']);
      expBtn.addEventListener('click', async () => {
        if (expPw.value.length < 6) {
          showToast('কমপক্ষে ৬ অক্ষরের পাসফ্রেজ দিন।');
          return;
        }
        expBtn.disabled = true;
        try {
          const zipBlob = await exportPlainZipBlob();
          const buf = new Uint8Array(await zipBlob.arrayBuffer());
          const env = await encryptBinaryBackupEnvelope(buf, expPw.value);
          const stamp = new Date().toISOString().slice(0, 10);
          downloadArrayBuffer(new TextEncoder().encode(env), `porashona-v4-encrypted-${stamp}.porashona.enc`, 'application/json');
          await logAuditEvent('backup', 'export_encrypted_zip', 'Exported AES-256-GCM encrypted full ZIP backup');
          showToast('এনক্রিপ্টেড ব্যাকআপ (.porashona.enc) সেভ হয়েছে!');
          close();
        } catch (err) {
          showToast(err.message || 'Encrypted backup failed');
        } finally {
          expBtn.disabled = false;
        }
      });

      const fileIn = el('input', { type: 'file', accept: '.enc,application/json', className: 'text-input' });
      const decPw = el('input', { type: 'password', className: 'text-input', placeholder: 'Passphrase to decrypt .porashona.enc', autocomplete: 'off' });
      const decBtn = el('button', { className: 'btn btn-gold', type: 'button' }, ['Decrypt & Inspect ZIP Restore']);
      decBtn.addEventListener('click', async () => {
        const f = fileIn.files?.[0];
        if (!f || !decPw.value) {
          showToast('এনক্রিপ্টেড ফাইল এবং পাসফ্রেজ দিন।');
          return;
        }
        if (f.size > MAX_ENCRYPTED_ENVELOPE_BYTES) {
          showToast('Encrypted backup exceeds the safe 360 MB limit.');
          return;
        }
        decBtn.disabled = true;
        try {
          const rawBytes = await decryptBinaryBackupEnvelope(await f.text(), decPw.value);
          const zipFile = new File([rawBytes], f.name.replace(/\.enc$/i, '.zip'), { type: 'application/zip' });
          await logAuditEvent('backup', 'decrypt_encrypted_zip', 'Decrypted .porashona.enc backup for restore inspection');
          close();
          await restorePlainZipFile(zipFile);
        } catch (err) {
          showToast(err.message || 'Decryption failed (wrong passphrase or corrupted file).');
        } finally {
          decBtn.disabled = false;
        }
      });

      body.append(
        el('strong', { textContent: 'Export Encrypted Backup (PBKDF2 600k + AES-256-GCM)' }),
        expPw, expBtn,
        el('hr'),
        el('strong', { textContent: 'Decrypt & Restore .porashona.enc Backup' }),
        fileIn, decPw, decBtn
      );
    });
  }

  async function openAuditLogModal() {
    const events = await getRecentAuditEvents(80);
    openSafeDialog('🛡️ সিকিউরিটি ও অ্যাক্টিভিটি লগ · Redacted Audit Log', (body) => {
      if (!events.length) {
        body.appendChild(el('div', { className: 'empty-state', textContent: 'এখনো কোনো সিকিউরিটি ইভেন্ট রেকর্ড হয়নি।' }));
        return;
      }
      for (const e of events) {
        body.appendChild(
          el('div', {
            style: 'padding:8px 10px;border:1px solid var(--border-subtle);border-radius:8px;font-size:0.82rem;'
          }, [
            el('div', { style: 'font-weight:700;', textContent: `[${e.category.toUpperCase()}] ${e.action} · ${new Date(e.timestamp).toLocaleString()}` }),
            el('div', { style: 'color:var(--text-secondary);', textContent: e.detail })
          ])
        );
      }
    }, true);
  }

  document.getElementById('openVaultManagerBtn')?.addEventListener('click', () => void openVaultManagerModal());
  document.getElementById('openEncryptPdfBtn')?.addEventListener('click', openEncryptPdfModal);
  document.getElementById('openWatermarkPdfBtn')?.addEventListener('click', openWatermarkModal);
  document.getElementById('openSplitPdfBtn')?.addEventListener('click', openSplitPdfModal);
  document.getElementById('openMetadataScrubBtn')?.addEventListener('click', () => void openMetadataScrubberModal());
  document.getElementById('openSplitViewCompareBtn')?.addEventListener('click', () => void openSplitViewCompareModal());
  document.getElementById('openEncryptedBackupBtn')?.addEventListener('click', openEncryptedBackupModal);
  document.getElementById('openSecurityAuditLogBtn')?.addEventListener('click', () => void openAuditLogModal());

  return {
    openVaultAuthDialog,
    openVaultManagerModal,
    openEncryptPdfModal,
    openWatermarkModal,
    openSplitPdfModal,
    openMetadataScrubberModal,
    openSplitViewCompareModal,
    openEncryptedBackupModal,
    openAuditLogModal
  };
}
