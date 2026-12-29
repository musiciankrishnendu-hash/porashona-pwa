/**
 * Intelligent Vocabulary & Flashcards Engine v4.0.6 for পড়াশোনা
 * - Safe Bengali PDF Unicode repair (NFC + stray space cleanup + word-boundary visual-order matra repair)
 *   Never corrupts already-valid logical Bengali like "স্টেশন" or "করেছিল".
 * - Detects legacy broken Bengali PDF /ToUnicode extractions (e.g. "েইস স্ট") for automatic OCR rescue
 * - Offline literary glossary + live Free Dictionary API (IPA, pronunciation, synonyms, antonyms, examples)
 * - Direct Google Meaning & Google Translate (En <-> Bn) integration
 * - Spaced-repetition flashcard review scheduler
 */
import { OFFLINE_GLOSSARY } from './demo-content.js';
import { db, uid } from './db.js';

// Bengali consonant cluster: C (optionally followed by hasanta + C, nukta, or ZWJ/ZWNJ)
const BN_CLUSTER = '[\u0995-\u09B9\u09DC\u09DD\u09DF](?:\u09BC)?(?:\u09CD[\u200C\u200D]?[\u0995-\u09B9\u09DC\u09DD\u09DF](?:\u09BC)?)*';
// Only match pre-base matras at a non-consonant boundary (start of string, whitespace, punctuation, independent vowel, or another matra)
const NON_CONS_PREFIX = '(^|[^\\u0995-\\u09B9\\u09DC\\u09DD\\u09DF\\u09BC\\u09CD])';
const RE_SPLIT_O = new RegExp(`${NON_CONS_PREFIX}\u09C7(${BN_CLUSTER})\u09BE`, 'g');
const RE_SPLIT_AU = new RegExp(`${NON_CONS_PREFIX}\u09C7(${BN_CLUSTER})\u09D7`, 'g');
const RE_PREBASE_MATRA = new RegExp(`${NON_CONS_PREFIX}([\u09BF\u09C7\u09C8])(${BN_CLUSTER})`, 'g');

export function detectWordLang(word) {
  return /[\u0980-\u09FF]/.test(word) ? 'bn' : 'en';
}

/**
 * Safely repairs visual-order Bengali PDF text-layer artifacts without ever corrupting valid Unicode Bengali:
 * - Unicode NFC (ড়, ঢ়, য়, ো, ৌ)
 * - Removes stray spaces immediately before dependent vowel signs (matras) or around hasanta (্)
 * - Reorders visual-order pre-base matras (ি, ে, ৈ) ONLY when not preceded by a consonant
 * - Combines split visual-order ে + C + া -> Cো and ে + C + ৗ -> Cৌ at non-consonant boundaries
 */
export function normalizeBengaliPdfText(raw) {
  if (raw == null) return '';
  let s = String(raw).normalize('NFC').replace(/[\u200B\uFEFF]/g, '');
  if (!/[\u0980-\u09FF]/.test(s)) {
    return s.replace(/\s+/g, ' ').trim();
  }
  // Remove stray spaces between a consonant/hasanta and a dependent matra or following conjunct
  s = s.replace(/\s+([\u09BE-\u09CC\u09D7\u0981-\u0983\u09CD])/g, '$1');
  s = s.replace(/(\u09CD)\s+([\u0995-\u09B9\u09DC\u09DD\u09DF])/g, '$1$2');
  // Combine split two-part visual-order vowels only when ে is not already owned by a preceding consonant
  s = s.replace(RE_SPLIT_O, '$1$2\u09CB');
  s = s.replace(RE_SPLIT_AU, '$1$2\u09CC');
  // Reorder pre-base visual matras (ি, ে, ৈ) only when not already owned by a preceding consonant
  s = s.replace(RE_PREBASE_MATRA, '$1$3$2');
  // Compose adjacent ে+া / ে+ৗ
  s = s.replace(/\u09C7\u09BE/g, '\u09CB').replace(/\u09C7\u09D7/g, '\u09CC');
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Detects whether a raw Bengali PDF selection came from a broken/legacy /ToUnicode font table
 * (e.g., "েইস স্ট" instead of "স্টেশন") so the Dictionary modal can rescue the exact word via visual OCR.
 */
export function looksLikeCorruptedBengali(raw) {
  const s = String(raw || '').trim();
  if (!s || !/[\u0980-\u09FF]/.test(s)) return false;
  // Leading dependent vowel sign or hasanta at start of any word (e.g. "েইস স্ট" or "েস্টশন")
  if (/(?:^|[\s"'“”‘’(\[.,;:!?।-])[\u09BE-\u09CC\u09CD\u09D7]/.test(s)) return true;
  // Pre-base matra attached to an independent vowel (impossible in valid Bengali: েই, েঅ, িআ)
  if (/[\u09BF\u09C7\u09C8][\u0985-\u0994]/.test(s)) return true;
  if (/[\u0985-\u0994][\u09BE-\u09CC\u09CD]/.test(s)) return true;
  // Orphaned hasanta at end of word, double hasanta, or stray space before matra/hasanta
  if (/\u09CD(?:\s|$)/.test(s) || /\u09CD\u09CD/.test(s) || /\s[\u09BE-\u09CC\u09CD\u09D7]/.test(s)) return true;
  // Private Use Area / replacement characters / legacy Bijoy non-Unicode leakage
  if (/[\uE000-\uF8FF\uFFFD]/.test(s)) return true;
  return false;
}

export function getGoogleMeaningUrl(word) {
  const clean = normalizeBengaliPdfText(word);
  const lang = detectWordLang(clean);
  const q = lang === 'bn'
    ? `${clean} meaning in English`
    : `${clean} meaning in Bengali and English`;
  return `https://www.google.com/search?q=${encodeURIComponent(q)}`;
}

export function getGoogleTranslateUrl(text) {
  const clean = normalizeBengaliPdfText(text);
  const lang = detectWordLang(clean);
  const sl = lang === 'bn' ? 'bn' : 'en';
  const tl = lang === 'bn' ? 'en' : 'bn';
  return `https://translate.google.com/?sl=${sl}&tl=${tl}&text=${encodeURIComponent(clean)}&op=translate`;
}

export async function lookupWord(rawWord) {
  const normalized = normalizeBengaliPdfText(rawWord);
  const word = normalized
    .replace(/^[\s"'“”‘’.,;:!?()—।-]+|[\s"'“”‘’.,;:!?()—।-]+$/g, '')
    .replace(/^[\u09BE-\u09CC\u09CD\u09D7]+/, '');
  const lang = detectWordLang(word);
  const lower = word.toLowerCase();

  const result = {
    word,
    lang,
    phonetic: '',
    audioUrl: '',
    bnMeaning: '',
    definitions: [],
    synonyms: [],
    antonyms: [],
    examples: [],
    source: 'Offline / Google'
  };

  // 1. Check built-in offline glossary first
  const local = OFFLINE_GLOSSARY[lower] || OFFLINE_GLOSSARY[word];
  if (local) {
    result.phonetic = local.phonetic || '';
    result.bnMeaning = local.bn || '';
    result.definitions.push(local.meaning);
    result.synonyms = local.synonyms || [];
    result.antonyms = local.antonyms || [];
    result.source = 'Offline Glossary';
  }

  // 2. Check user's personal saved dictionary
  const allSaved = await db.getAll('vocab');
  const existing = allSaved.find((v) => v.word.toLowerCase() === lower);
  if (existing) {
    if (!result.bnMeaning && existing.bnMeaning) result.bnMeaning = existing.bnMeaning;
    if (existing.meaning && !result.definitions.includes(existing.meaning)) {
      result.definitions.unshift(existing.meaning);
    }
    if (existing.phonetic && !result.phonetic) result.phonetic = existing.phonetic;
    result.savedEntry = existing;
  }

  // 3. Online English enrichment via Free Dictionary API (gracefully skipped offline)
  if (lang === 'en' && globalThis.navigator?.onLine && !word.includes(' ')) {
    try {
      const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(lower)}`);
      if (res.ok) {
        const json = await res.json();
        const entry = json[0];
        if (entry) {
          result.phonetic = result.phonetic || entry.phonetic || (entry.phonetics?.find((p) => p.text)?.text || '');
          result.audioUrl = entry.phonetics?.find((p) => p.audio)?.audio || '';
          for (const m of (entry.meanings || [])) {
            for (const d of (m.definitions || []).slice(0, 2)) {
              const defText = `(${m.partOfSpeech}) ${d.definition}`;
              if (!result.definitions.includes(defText)) result.definitions.push(defText);
              if (d.example) result.examples.push(d.example);
            }
            if (m.synonyms) result.synonyms.push(...m.synonyms.slice(0, 5));
            if (m.antonyms) result.antonyms.push(...m.antonyms.slice(0, 5));
          }
          result.synonyms = [...new Set(result.synonyms)].slice(0, 6);
          result.antonyms = [...new Set(result.antonyms)].slice(0, 6);
          result.source = local ? 'Offline Glossary + Dictionary API' : 'Dictionary API';
        }
      }
    } catch {
      // Remain smoothly offline
    }
  }

  return result;
}

export async function saveVocabEntry({ word, lang, phonetic = '', meaning = '', bnMeaning = '', bookTitle = '', example = '' }) {
  const clean = normalizeBengaliPdfText(word);
  if (!clean) return null;
  const all = await db.getAll('vocab');
  const existing = all.find((v) => v.word.toLowerCase() === clean.toLowerCase());
  const now = Date.now();

  const item = existing ? {
    ...existing,
    phonetic: phonetic || existing.phonetic,
    meaning: meaning || existing.meaning,
    bnMeaning: bnMeaning || existing.bnMeaning,
    example: example || existing.example,
    updatedAt: now
  } : {
    id: uid('voc'),
    word: clean,
    lang: lang || detectWordLang(clean),
    phonetic,
    meaning,
    bnMeaning,
    bookTitle,
    example,
    box: 1,
    nextReviewAt: now,
    reviews: 0,
    createdAt: now,
    updatedAt: now
  };

  await db.put('vocab', item);
  return item;
}

export async function rateFlashcard(vocabItem, quality) {
  let nextBox = vocabItem.box || 1;
  let hours = 12;
  if (quality === 'again') {
    nextBox = 1;
    hours = 0.2;
  } else if (quality === 'good') {
    nextBox = Math.min(5, nextBox + 1);
    hours = 24 * nextBox;
  } else if (quality === 'easy') {
    nextBox = Math.min(5, nextBox + 2);
    hours = 72 * nextBox;
  }

  const updated = {
    ...vocabItem,
    box: nextBox,
    reviews: (vocabItem.reviews || 0) + 1,
    nextReviewAt: Date.now() + hours * 3600 * 1000,
    updatedAt: Date.now()
  };
  await db.put('vocab', updated);
  return updated;
}
