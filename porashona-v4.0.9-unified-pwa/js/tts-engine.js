/**
 * Bilingual Multilingual Text-to-Speech Engine for পড়াশোনা
 * - Preserves paragraph boundaries
 * - Protects common abbreviations (Mr., Mrs., Dr., Prof., e.g., i.e., A.S.)
 * - Detects Bengali Unicode (\u0980-\u09FF) vs English per sentence/clause
 * - Auto-selects preferred English and Bengali voices
 * - Live sentence highlight callback, resume from last position, sleep timer, auto page turn
 */
const ABBR_REGEX = /\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|A\.S)\./gi;
const BENGALI_CHAR_REGEX = /[\u0980-\u09FF]/g;

export function detectSegmentLanguage(text) {
  const bnMatches = text.match(BENGALI_CHAR_REGEX);
  const bnCount = bnMatches ? bnMatches.length : 0;
  const letters = (text.match(/[A-Za-z\u0980-\u09FF]/g) || []).length || 1;
  return (bnCount / letters) >= 0.22 ? 'bn' : 'en';
}

export function segmentTextIntoSentences(rawText) {
  const paragraphs = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .split(/\n{1,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const segments = [];
  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    // Protect abbreviations with a placeholder dot
    const protectedText = paragraphs[pIdx]
      .replace(/^#+\s+/, '')
      .replace(/^>\s+/, '')
      .replace(/^[-*]\s+/, '')
      .replace(/\*\*/g, '')
      .replace(ABBR_REGEX, (m) => m.replace(/\./g, '§'));

    const rawSentences = protectedText.match(/[^.!?।]+[.!?।]*/g) || [protectedText];
    for (const s of rawSentences) {
      const restored = s.replace(/§/g, '.').trim();
      if (!restored) continue;
      segments.push({
        index: segments.length,
        paragraph: pIdx,
        text: restored,
        lang: detectSegmentLanguage(restored)
      });
    }
  }
  return segments;
}

export class BilingualTtsEngine {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.segments = [];
    this.currentIndex = 0;
    this.isPlaying = false;
    this.isPaused = false;
    this.rate = 1.0;
    this.enVoiceUri = '';
    this.bnVoiceUri = '';
    this.continuousPages = true;
    this.sleepEndTime = 0;
    this.sleepInterval = null;
    this.voices = [];
    this.loadVoices();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = () => this.loadVoices();
    }
  }

  loadVoices() {
    if (!('speechSynthesis' in window)) return [];
    this.voices = window.speechSynthesis.getVoices() || [];
    if (typeof this.callbacks.onVoicesLoaded === 'function') {
      this.callbacks.onVoicesLoaded(this.voices);
    }
    return this.voices;
  }

  getVoicesByLang() {
    const all = this.voices.length ? this.voices : this.loadVoices();
    return {
      en: all.filter((v) => v.lang.toLowerCase().startsWith('en')),
      bn: all.filter((v) => v.lang.toLowerCase().startsWith('bn')),
      all
    };
  }

  pickVoice(langCode) {
    const all = this.voices.length ? this.voices : this.loadVoices();
    const preferredUri = langCode === 'bn' ? this.bnVoiceUri : this.enVoiceUri;
    if (preferredUri) {
      const exact = all.find((v) => v.voiceURI === preferredUri);
      if (exact) return exact;
    }
    if (langCode === 'bn') {
      return all.find((v) => v.lang.toLowerCase().startsWith('bn-in'))
        || all.find((v) => v.lang.toLowerCase().startsWith('bn'))
        || null;
    }
    return all.find((v) => v.lang.toLowerCase().startsWith('en-in'))
      || all.find((v) => v.lang.toLowerCase().startsWith('en-gb'))
      || all.find((v) => v.lang.toLowerCase().startsWith('en'))
      || null;
  }

  loadPageText(text, resumeIndex = 0) {
    this.stop(false);
    this.segments = segmentTextIntoSentences(text);
    this.currentIndex = Math.max(0, Math.min(resumeIndex, Math.max(0, this.segments.length - 1)));
    return this.segments;
  }

  play() {
    if (!('speechSynthesis' in window)) {
      if (this.callbacks.onError) this.callbacks.onError('Speech synthesis is not supported in this browser.');
      return;
    }
    if (!this.segments.length) return;
    this.isPlaying = true;
    this.isPaused = false;
    this.speakCurrent();
  }

  pause() {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    this.isPlaying = false;
    this.isPaused = true;
    if (this.callbacks.onStateChange) this.callbacks.onStateChange(this.getState());
  }

  stop(resetIndex = true) {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    this.isPlaying = false;
    this.isPaused = false;
    if (resetIndex) this.currentIndex = 0;
    if (this.callbacks.onStateChange) this.callbacks.onStateChange(this.getState());
  }

  next() {
    if (this.currentIndex < this.segments.length - 1) {
      this.currentIndex++;
      if (this.isPlaying) this.speakCurrent();
      else if (this.callbacks.onSegmentChange) this.callbacks.onSegmentChange(this.segments[this.currentIndex]);
    }
  }

  prev() {
    if (this.currentIndex > 0) {
      this.currentIndex--;
      if (this.isPlaying) this.speakCurrent();
      else if (this.callbacks.onSegmentChange) this.callbacks.onSegmentChange(this.segments[this.currentIndex]);
    }
  }

  setRate(rate) {
    this.rate = Number(rate) || 1.0;
    if (this.isPlaying) this.speakCurrent();
  }

  setSleepTimer(minutes) {
    if (this.sleepInterval) {
      clearInterval(this.sleepInterval);
      this.sleepInterval = null;
    }
    const mins = Number(minutes) || 0;
    if (mins <= 0) {
      this.sleepEndTime = 0;
      if (this.callbacks.onSleepTick) this.callbacks.onSleepTick('');
      return;
    }
    this.sleepEndTime = Date.now() + mins * 60 * 1000;
    const tick = () => {
      const rem = this.sleepEndTime - Date.now();
      if (rem <= 0) {
        this.setSleepTimer(0);
        this.pause();
        if (this.callbacks.onSleepComplete) this.callbacks.onSleepComplete();
      } else if (this.callbacks.onSleepTick) {
        const m = Math.floor(rem / 60000);
        const s = Math.floor((rem % 60000) / 1000);
        this.callbacks.onSleepTick(`${m}:${String(s).padStart(2, '0')} left`);
      }
    };
    tick();
    this.sleepInterval = setInterval(tick, 1000);
  }

  speakCurrent() {
    if (!this.isPlaying) return;
    if (this.currentIndex >= this.segments.length) {
      this.isPlaying = false;
      if (this.callbacks.onStateChange) {
        this.callbacks.onStateChange(this.getState());
      }
      if (this.continuousPages && typeof this.callbacks.onPageComplete === 'function') {
        this.callbacks.onPageComplete();
      }
      return;
    }

    window.speechSynthesis.cancel();
    const seg = this.segments[this.currentIndex];
    const utt = new SpeechSynthesisUtterance(seg.text);
    const voice = this.pickVoice(seg.lang);
    if (voice) utt.voice = voice;
    utt.lang = voice ? voice.lang : (seg.lang === 'bn' ? 'bn-IN' : 'en-US');
    utt.rate = this.rate;

    if (this.callbacks.onSegmentChange) this.callbacks.onSegmentChange(seg);
    if (this.callbacks.onStateChange) this.callbacks.onStateChange(this.getState());

    utt.onend = () => {
      if (!this.isPlaying) return;
      this.currentIndex++;
      this.speakCurrent();
    };

    utt.onerror = (ev) => {
      if (ev.error === 'interrupted' || ev.error === 'canceled') return;
      this.currentIndex++;
      if (this.isPlaying) this.speakCurrent();
    };

    window.speechSynthesis.speak(utt);
  }

  getState() {
    return {
      isPlaying: this.isPlaying,
      isPaused: this.isPaused,
      currentIndex: this.currentIndex,
      total: this.segments.length,
      segment: this.segments[this.currentIndex] || null
    };
  }
}
