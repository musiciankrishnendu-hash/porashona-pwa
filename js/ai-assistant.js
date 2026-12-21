/**
 * AI Reading Assistant v4.0.5 for পড়াশোনা
 * - Uses currently supported Gemini models (gemini-3.5-flash-lite default, optional gemini-3.8-flash)
 * - Passes API key via x-goog-api-key HTTP header (never in URL query string)
 * - Supports instant-cancel AbortSignal whole-document study summaries with single-chunk fast path
 * - Surfaces non-2xx API errors clearly before falling back to local offline extractive summary
 */
import { db, uid } from './db.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const SUPPORTED_GEMINI_MODELS = [
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Fast & Light)' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Higher Reasoning)' }
];

function offlineSummarize(text, maxSentences = 4) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'No selectable text on this page. Run OCR first for scanned pages.';
  const sentences = (clean.match(/[^.!?।]+[.!?।]*/g) || [clean])
    .map((s) => s.trim())
    .filter((s) => s.length > 20);
  if (sentences.length <= maxSentences) return '• ' + sentences.join('\n• ');

  const freq = new Map();
  const words = clean.toLowerCase().split(/[\s.,;:!?।"'()—-]+/).filter((w) => w.length > 3);
  for (const w of words) freq.set(w, (freq.get(w) || 0) + 1);

  const scored = sentences.map((s, idx) => {
    const sw = s.toLowerCase().split(/[\s.,;:!?।"'()—-]+/).filter((w) => w.length > 3);
    const score = sw.reduce((sum, w) => sum + (freq.get(w) || 0), 0) / Math.max(1, sw.length) + (idx === 0 ? 2 : 0);
    return { s, idx, score };
  });

  const top = scored.sort((a, b) => b.score - a.score).slice(0, maxSentences).sort((a, b) => a.idx - b.idx);
  return '• ' + top.map((x) => x.s).join('\n• ');
}

const DOCUMENT_SUMMARY_CHUNK_CHARS = 16000;
const DOCUMENT_SUMMARY_MAX_CHARS = 800000;
const DOCUMENT_SUMMARY_MAX_CHUNKS = 60;

/** Split document text without silently dropping content; page labels stay attached to each chunk. */
export function splitDocumentTextIntoChunks(pages, maxChars = DOCUMENT_SUMMARY_CHUNK_CHARS) {
  const chunks = [];
  let current = '';
  for (const item of (Array.isArray(pages) ? pages : [])) {
    const pageNum = Number(item?.page) || 1;
    const text = String(item?.text || '').replace(/\r\n?/g, '\n').trim();
    if (!text) continue;
    let remaining = `\n[Page ${pageNum}]\n${text}\n`;
    while (remaining.length) {
      const room = Math.max(1, maxChars - current.length);
      if (remaining.length <= room) { current += remaining; remaining = ''; continue; }
      let cut = remaining.lastIndexOf(' ', room);
      if (cut < Math.floor(room * 0.55)) cut = room;
      current += remaining.slice(0, cut);
      remaining = remaining.slice(cut).trimStart();
      if (current.trim()) chunks.push(current.trim());
      current = '';
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

function createAbortError(msg = 'Document summary cancelled.') {
  const err = new Error(msg);
  err.name = 'AbortError';
  return err;
}

async function callGeminiText(apiKey, model, prompt, externalSignal = null) {
  if (externalSignal?.aborted) throw createAbortError();
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal) externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 90000);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 4096 }
        }),
        signal: controller.signal
      }
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
    const reply = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n').trim();
    if (!reply) throw new Error('The AI returned an empty response.');
    return reply;
  } catch (err) {
    if (externalSignal?.aborted) throw createAbortError();
    throw err;
  } finally {
    clearTimeout(timeout);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

function offlineDocumentSummary(pages) {
  const chunks = splitDocumentTextIntoChunks(pages, DOCUMENT_SUMMARY_CHUNK_CHARS);
  if (!chunks.length) return 'No extractable text was found in this file. If it is a scanned PDF, run OCR on its pages first.';
  const keyPoints = chunks.map((chunk) => offlineSummarize(chunk, 4));
  return `Offline document summary (extractive):\n${offlineSummarize(keyPoints.join('\n'), 10)}\n\nThis local summary is extractive, not a generative interpretation. For scanned pages, run OCR first.`;
}

/** Hierarchical whole-document summary with bounded input, abort safety, single-chunk fast path & progress callbacks. */
export async function runAiDocumentSummary({
  pages,
  bookTitle = 'Selected document',
  onProgress = () => {},
  shouldAbort = () => false,
  signal = null
}) {
  const checkAbort = () => {
    if (signal?.aborted || (typeof shouldAbort === 'function' && shouldAbort())) {
      throw createAbortError('The selected document changed or summary was cancelled.');
    }
  };
  checkAbort();

  const normalizedPages = (Array.isArray(pages) ? pages : [])
    .map((p, i) => ({ page: Number(p?.page) || i + 1, text: String(p?.text || '') }))
    .filter((p) => p.text.trim());
  const totalChars = normalizedPages.reduce((n, p) => n + p.text.length, 0);
  if (!normalizedPages.length) {
    return { text: 'No extractable text was found. If this is a scanned PDF, run OCR on the pages and try again.', mode: 'No text found', pagesProcessed: 0, chunks: 0 };
  }
  if (totalChars > DOCUMENT_SUMMARY_MAX_CHARS) {
    throw new Error(`This file contains ${totalChars.toLocaleString()} characters. The safe summary limit is ${DOCUMENT_SUMMARY_MAX_CHARS.toLocaleString()}; split the file into smaller parts and summarize each part.`);
  }

  const chunks = splitDocumentTextIntoChunks(normalizedPages);
  if (chunks.length > DOCUMENT_SUMMARY_MAX_CHUNKS) {
    throw new Error(`This file needs ${chunks.length} AI sections. The current safe limit is ${DOCUMENT_SUMMARY_MAX_CHUNKS}; split the file into smaller parts.`);
  }
  const [apiKey, savedModel] = await Promise.all([
    db.getSetting('geminiApiKey', ''),
    db.getSetting('geminiModel', DEFAULT_GEMINI_MODEL)
  ]);
  checkAbort();

  const model = SUPPORTED_GEMINI_MODELS.some((m) => m.id === savedModel) ? savedModel : DEFAULT_GEMINI_MODEL;
  if (!apiKey || !globalThis.navigator?.onLine) {
    onProgress({ phase: 'offline', current: chunks.length, total: chunks.length, message: 'Creating local extractive summary…' });
    return { text: offlineDocumentSummary(normalizedPages), mode: 'Offline Extractive · Entire Document', pagesProcessed: normalizedPages.length, chunks: chunks.length };
  }

  const finalStudyPrompt = (sourceBody) =>
    `Create a structured whole-document study summary for "${bookTitle}" from the content below. Include: (1) executive overview, (2) chapter/section-wise key points where identifiable, (3) important concepts/definitions, (4) key facts or formulas, (5) practical takeaways, and (6) 5 revision questions. Use the source language; if Bengali and English are mixed, explain bilingually. Do not invent missing details.\n\n${sourceBody}`;

  try {
    // Fast path for short/single-chunk documents: 1 direct Gemini call preserves full detail!
    if (chunks.length === 1) {
      checkAbort();
      onProgress({ phase: 'final', current: 1, total: 1, message: 'Summarizing document with Gemini…' });
      const finalText = await callGeminiText(apiKey, model, finalStudyPrompt(chunks[0]), signal);
      checkAbort();
      return { text: finalText, mode: `Gemini · Entire Document (${model})`, pagesProcessed: normalizedPages.length, chunks: 1 };
    }

    let summaries = [];
    for (let i = 0; i < chunks.length; i++) {
      checkAbort();
      onProgress({ phase: 'analyze', current: i + 1, total: chunks.length, message: `Analyzing section ${i + 1} of ${chunks.length}…` });
      summaries.push(await callGeminiText(
        apiKey,
        model,
        `You are summarizing part ${i + 1} of ${chunks.length} of the document "${bookTitle}". Write a faithful section summary in the same language as the source (preserve Bengali if present), with key facts, arguments, definitions, dates and examples. Do not invent facts. Keep it concise (about 120–160 words).\n\n${chunks[i]}`,
        signal
      ));
    }

    let level = 1;
    while (summaries.join('\n\n').length > DOCUMENT_SUMMARY_CHUNK_CHARS && level <= 3) {
      const reductionChunks = splitDocumentTextIntoChunks(summaries.map((text, i) => ({ page: i + 1, text })), DOCUMENT_SUMMARY_CHUNK_CHARS);
      const reduced = [];
      for (let i = 0; i < reductionChunks.length; i++) {
        checkAbort();
        onProgress({ phase: 'synthesize', current: i + 1, total: reductionChunks.length, message: `Combining summary level ${level} (${i + 1}/${reductionChunks.length})…` });
        reduced.push(await callGeminiText(
          apiKey,
          model,
          `Combine these section summaries into one coherent, non-repetitive higher-level summary of "${bookTitle}". Preserve important details and the source language. Do not add unsupported claims. Keep it concise.\n\n${reductionChunks[i]}`,
          signal
        ));
      }
      summaries = reduced;
      level++;
    }
    checkAbort();
    onProgress({ phase: 'final', current: 1, total: 1, message: 'Preparing final document summary…' });
    const finalText = await callGeminiText(apiKey, model, finalStudyPrompt(summaries.join('\n\n')), signal);
    checkAbort();
    return { text: finalText, mode: `Gemini · Entire Document (${model})`, pagesProcessed: normalizedPages.length, chunks: chunks.length };
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    onProgress({ phase: 'fallback', current: chunks.length, total: chunks.length, message: 'Online AI failed; preparing offline summary…' });
    return {
      text: `Online AI summary could not be completed (${err.message}).\n\n${offlineDocumentSummary(normalizedPages)}`,
      mode: 'Offline Fallback · Entire Document', pagesProcessed: normalizedPages.length, chunks: chunks.length
    };
  }
}

export async function runAiTask({ task, pageText, userPrompt = '', bookTitle = '', pageNum = 1 }) {
  const [apiKey, savedModel] = await Promise.all([
    db.getSetting('geminiApiKey', ''),
    db.getSetting('geminiModel', DEFAULT_GEMINI_MODEL)
  ]);
  const model = SUPPORTED_GEMINI_MODELS.some((m) => m.id === savedModel) ? savedModel : DEFAULT_GEMINI_MODEL;
  const contextSlice = String(pageText || '').slice(0, 7500);
  let apiErrorNote = '';

  if (apiKey && navigator.onLine) {
    const instructions = {
      summarize: `Provide a crisp, structured summary (in the same language as the text, or bilingual Bengali/English if mixed) of Page ${pageNum} of "${bookTitle}".`,
      translate: `Translate the following text accurately between Bengali and English (if Bengali -> English; if English -> Bengali). Keep literary nuance intact.`,
      define: `Identify and clearly explain the 5 most important or difficult terms/concepts on this page with Bengali & English meanings.`,
      grammar: `Review the text below for spelling, punctuation, or grammar improvements and list clear suggestions.`,
      podcast: `Write a friendly 4-6 sentence spoken audio overview (podcast-style narration) of this page so the reader can listen to it effortlessly.`,
      chat: userPrompt || 'Explain the main idea of this page.'
    };
    const prompt = `${instructions[task] || instructions.chat}\n\n---\nDocument: ${bookTitle} (Page ${pageNum})\nText:\n${contextSlice}`;

    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }]
          })
        }
      );
      if (res.ok) {
        const json = await res.json();
        const reply = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (reply) return { text: reply.trim(), mode: `Gemini (${model})` };
        apiErrorNote = `⚠️ Gemini (${model}) returned an empty response.`;
      } else {
        let errDetail = `HTTP ${res.status}`;
        try {
          const errJson = await res.json();
          if (errJson?.error?.message) errDetail += ` — ${errJson.error.message}`;
        } catch {}
        apiErrorNote = `⚠️ Gemini API error (${model}): ${errDetail}\nFalling back to offline assistant:\n\n`;
      }
    } catch (netErr) {
      apiErrorNote = `⚠️ Network error contacting Gemini API (${netErr.message}). Falling back to offline assistant:\n\n`;
    }
  }

  if (task === 'summarize' || task === 'podcast') {
    const sum = offlineSummarize(contextSlice, task === 'podcast' ? 3 : 5);
    return {
      text: `${apiErrorNote}${task === 'podcast' ? 'Audio Overview' : 'Offline Key Points'} (Page ${pageNum}):\n${sum}${!apiKey ? '\n\n(Add an optional Gemini API key in ⚙ Key for full generative AI.)' : ''}`,
      mode: 'Offline Extractive'
    };
  }
  if (task === 'translate') {
    return {
      text: `${apiErrorNote}Offline mode active. Select any phrase and tap "Translate" for Google Translate, or configure a Gemini API key in ⚙ Key for full-page translation.\n\nPreview from Page ${pageNum}:\n${contextSlice.slice(0, 260)}…`,
      mode: 'Offline Helper'
    };
  }
  if (task === 'define') {
    const words = [...new Set((contextSlice.match(/[A-Za-z\u0980-\u09FF]{6,}/g) || []))].slice(0, 8);
    return {
      text: `${apiErrorNote}Notable terms on Page ${pageNum}:\n• ${words.join('\n• ') || 'None detected'}\n\nSelect any word on the page and tap "Meaning" for the bilingual dictionary.`,
      mode: 'Offline Helper'
    };
  }
  const qWords = String(userPrompt || '').toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const sents = (contextSlice.match(/[^.!?।]+[.!?।]*/g) || []).map((s) => s.trim());
  const matched = sents.filter((s) => qWords.some((qw) => s.toLowerCase().includes(qw))).slice(0, 4);
  return {
    text: `${apiErrorNote}${matched.length
      ? `Relevant passages on Page ${pageNum}:\n• ${matched.join('\n• ')}`
      : `Offline extractive summary for Page ${pageNum}:\n${offlineSummarize(contextSlice, 3)}`}`,
    mode: 'Offline Extractive'
  };
}

export async function getAiChatHistory(documentId) {
  const rows = await db.getByIndex('aiChats', 'documentId', documentId);
  return rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

export async function appendAiChatMessage(documentId, role, text, mode = '') {
  const safeBody = String(text || '').slice(0, 55000);
  const item = { id: uid('ai'), documentId, role, text: safeBody, mode, createdAt: Date.now() };
  await db.put('aiChats', item);
  return item;
}
