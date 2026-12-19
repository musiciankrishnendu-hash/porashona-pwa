/**
 * AI Reading Assistant v3.0 for পড়াশোনা
 * - Summarize Page / Document, Translate (Bn <-> En), Explain/Define, Fix Grammar, Chat with Document
 * - Persistent per-document AI Chat History in IndexedDB
 * - Works 100% offline via local extractive summarization & key-sentence analysis
 * - Optional BYOK Gemini API Key (stored locally in IndexedDB) unlocks full generative AI
 */
import { db, uid } from './db.js';

function offlineSummarize(text, maxSentences = 4) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'No selectable text on this page. Run OCR first for scanned pages.';
  const sentences = (clean.match(/[^.!?।]+[.!?।]*/g) || [clean])
    .map((s) => s.trim())
    .filter((s) => s.length > 20);
  if (sentences.length <= maxSentences) return sentences.join('\n• ');

  // Score sentences by word frequency & position (lightweight TextRank-style offline summarizer)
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

export async function runAiTask({ task, pageText, userPrompt = '', bookTitle = '', pageNum = 1 }) {
  const apiKey = await db.getSetting('geminiApiKey', '');
  const contextSlice = String(pageText || '').slice(0, 7500);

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
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }]
          })
        }
      );
      if (res.ok) {
        const json = await res.json();
        const reply = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (reply) return { text: reply.trim(), mode: 'Gemini AI' };
      }
    } catch {
      // Fall back gracefully to offline assistant
    }
  }

  // 100% Offline Built-in Assistant Fallback
  if (task === 'summarize' || task === 'podcast') {
    const sum = offlineSummarize(contextSlice, task === 'podcast' ? 3 : 5);
    return {
      text: `${task === 'podcast' ? 'Audio Overview' : 'Offline Key Points'} (Page ${pageNum}):\n${sum}\n\n(Add an optional Gemini API key in AI settings for generative answers.)`,
      mode: 'Offline Extractive'
    };
  }
  if (task === 'translate') {
    return {
      text: `Offline mode active. Tap "Translate" on any selected phrase for Google Translate, or add a Gemini API key in AI Settings for full-page in-app translation.\n\nPreview from Page ${pageNum}:\n${contextSlice.slice(0, 260)}…`,
      mode: 'Offline Helper'
    };
  }
  if (task === 'define') {
    const words = [...new Set((contextSlice.match(/[A-Za-z\u0980-\u09FF]{6,}/g) || []))].slice(0, 8);
    return {
      text: `Notable terms on Page ${pageNum}:\n• ${words.join('\n• ') || 'None detected'}\n\nSelect any word on the page and tap "Meaning" to look it up in the bilingual dictionary.`,
      mode: 'Offline Helper'
    };
  }
  // Chat / Q&A offline keyword retrieval
  const qWords = String(userPrompt || '').toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const sents = (contextSlice.match(/[^.!?।]+[.!?।]*/g) || []).map((s) => s.trim());
  const matched = sents.filter((s) => qWords.some((qw) => s.toLowerCase().includes(qw))).slice(0, 4);
  return {
    text: matched.length
      ? `Relevant passages on Page ${pageNum}:\n• ${matched.join('\n• ')}`
      : `Offline extractive summary for Page ${pageNum}:\n${offlineSummarize(contextSlice, 3)}\n\n(Connect a Gemini API key in AI Settings for full conversational Q&A.)`,
    mode: 'Offline Extractive'
  };
}

export async function getAiChatHistory(documentId) {
  const rows = await db.getByIndex('aiChats', 'documentId', documentId);
  return rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

export async function appendAiChatMessage(documentId, role, text, mode = '') {
  const item = { id: uid('ai'), documentId, role, text, mode, createdAt: Date.now() };
  await db.put('aiChats', item);
  return item;
}
