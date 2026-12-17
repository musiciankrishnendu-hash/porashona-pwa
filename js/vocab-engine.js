/**
 * Intelligent Vocabulary & Flashcards Engine for পড়াশোনা
 * - Automatic Bengali/English detection
 * - Offline literary glossary + live Free Dictionary API (IPA, pronunciation, synonyms, antonyms, examples)
 * - Direct Google Meaning & Google Translate (En <-> Bn) integration
 * - Spaced-repetition flashcard review scheduler
 */
import { OFFLINE_GLOSSARY } from './demo-content.js';
import { db, uid } from './db.js';

export function detectWordLang(word) {
  return /[\u0980-\u09FF]/.test(word) ? 'bn' : 'en';
}

export function getGoogleMeaningUrl(word) {
  const clean = word.trim();
  const lang = detectWordLang(clean);
  const q = lang === 'bn'
    ? `${clean} meaning in English`
    : `${clean} meaning in Bengali and English`;
  return `https://www.google.com/search?q=${encodeURIComponent(q)}`;
}

export function getGoogleTranslateUrl(text) {
  const clean = text.trim();
  const lang = detectWordLang(clean);
  const sl = lang === 'bn' ? 'bn' : 'en';
  const tl = lang === 'bn' ? 'en' : 'bn';
  return `https://translate.google.com/?sl=${sl}&tl=${tl}&text=${encodeURIComponent(clean)}&op=translate`;
}

export async function lookupWord(rawWord) {
  const word = String(rawWord || '').trim().replace(/^[\s"'“”‘’.,;:!?()—-]+|[\s"'“”‘’.,;:!?()—-]+$/g, '');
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
  if (lang === 'en' && navigator.onLine && !word.includes(' ')) {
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
  const clean = word.trim();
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
  // Simple Leitner spaced-repetition intervals in hours: Again(0.1h), Good(24h * box), Easy(72h * box)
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
